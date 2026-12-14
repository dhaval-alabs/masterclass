// Zoom attendance sync for one session: pulls participants from the Zoom
// Reports API, marks matching registration rows as `attended` (and the rest as
// no-shows), fires a Meta CAPI WebinarAttended event (idempotent — only for
// rows that haven't fired yet), and flips a flag in LeadSquared so sales can
// prioritise actual attendees.
//
// One implementation for both callers: the admin "Sync Attendance from Zoom"
// button (api/admin/zoom/sync-attendance) and the automatic run 90 minutes
// after a session ends (api/cron/sync-attendance, attendance-schedule.ts).
// Safely re-runnable: every external side effect is gated by a flag on the row.
//
// IMPORTANT — required Zoom OAuth scope:
//   report:read:admin (or report_participants:read:admin)
// If your S2S app doesn't have it, the Reports API returns "4711 missing
// scopes". Add it in Zoom Marketplace → Scopes, then re-publish.

import { fetchWebinarAttendees } from '@/lib/zoom';
import { sendMetaCapiEvent } from '@/lib/meta';
import {
  getVerifiedRegistrationsForAttendanceSync,
  updateRegistrationAttendance,
  recordAttendanceSyncRun,
  getSettingsZoomWebinarId,
  scheduleWhatsAppForRecipient,
  type WebinarSession,
} from '@/lib/db';
import { reportProblem } from '@/lib/attendance-schedule';
import { syncAttendanceBulk } from '@/lib/mindbird-sync';
import { eachLimited } from '@/lib/pool';

const META_EVENT_NAME_BASE = process.env.META_ATTENDED_EVENT_NAME || 'WebinarAttended';
const LSQ_ATTENDED_FIELD = process.env.LSQ_ATTENDED_FIELD || 'mx_Attended_Webinar';
/** Registrations processed at once. Database, Meta and LeadSquared calls each wait on the network. */
const ROW_CONCURRENCY = 8;

type SyncRegistration = Awaited<ReturnType<typeof getVerifiedRegistrationsForAttendanceSync>>[number];

export interface AttendanceSyncResult {
  /** HTTP status the admin button answers with. */
  status: number;
  body: { success: boolean; error?: string; attendeesTotal?: number; newlyMarked?: number; metaFired?: number; lsqUpdated?: number; errors?: string[] };
  /** Whose attendance this run changed (already sent to Mindbird, or queued to be). */
  changed: SyncRegistration[];
}

async function lsqMarkAttended(phone: string, durationMin: number): Promise<boolean> {
  const access = process.env.LSQ_ACCESS;
  const secret = process.env.LSQ_SECRET;
  if (!access || !secret) return false;
  try {
    const searchRes = await fetch(
      `https://api-in21.leadsquared.com/v2/LeadManagement.svc/RetrieveLeadByPhoneNumber?accessKey=${access}&secretKey=${secret}&phone=${encodeURIComponent(phone)}`,
    );
    const searchData = await searchRes.json();
    if (!searchRes.ok || !searchData?.length) return false;
    const prospectId = searchData[0].ProspectID;
    const updateRes = await fetch(
      `https://api-in21.leadsquared.com/v2/LeadManagement.svc/Lead.Update?accessKey=${access}&secretKey=${secret}&leadId=${prospectId}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify([
          { Attribute: LSQ_ATTENDED_FIELD, Value: 'Yes' },
          { Attribute: 'mx_Attendance_Duration_Min', Value: String(durationMin) },
        ]),
      },
    );
    return updateRes.ok;
  } catch (err) {
    console.error('[Attendance LSQ] error:', err);
    return false;
  }
}

/**
 * Sync one session's attendance.
 *
 * `explicit`: the session was picked on purpose (a past cohort), so its own
 * Zoom id is trusted first. Otherwise (the active session) the portal's
 * Webinar-tab value is: the per-session row can hold a stale snapshot (it is
 * only re-synced from the Webinar tab when a session is active at edit time),
 * so reading it first silently used an OLD id even after the admin updated the
 * portal. Each past cohort ran on its own webinar, so for those the row wins.
 *
 * `force`: re-fire Meta CAPI even for rows already flagged as fired. Needed to
 * recover attendees whose event Meta accepted (200 → flag set) but then held
 * for review / blocked, so it never counted. Safe — deduped by event_id.
 */
export async function runAttendanceSync(o: {
  session: WebinarSession; explicit: boolean; ranBy: string; force?: boolean;
  /** Run the Mindbird send after the response (the button passes next/server's `after`); omitted, it is awaited. */
  later?: (task: () => Promise<unknown>) => void;
}): Promise<AttendanceSyncResult> {
  const { session, explicit, ranBy } = o;
  const force = o.force === true;
  const startedAt = new Date().toISOString();
  let attendeesTotal = 0;
  let newlyMarked = 0;
  let metaFired = 0;
  let lsqUpdated = 0;
  const errors: string[] = [];
  const changed: SyncRegistration[] = [];
  const record = (webinarId: string | null, errorSummary: string | null) => recordAttendanceSyncRun({
    ranAt: startedAt, ranBy, sessionId: session.id, webinarId,
    attendeesTotal, newlyMarked, metaFired, lsqUpdated, errorSummary,
  });

  try {
    const sessionZoomId = session.zoomWebinarId?.trim() || null;
    const settingsZoomId = await getSettingsZoomWebinarId();
    const webinarOverride = explicit ? (sessionZoomId || settingsZoomId) : (settingsZoomId || sessionZoomId);

    // 1. Fetch attendees from Zoom.
    const result = await fetchWebinarAttendees(webinarOverride);
    if (!result.ok) {
      await record(webinarOverride, result.error);
      return { status: 502, body: { success: false, error: result.error }, changed };
    }
    // Nobody in the report = not ready yet, not "everyone missed it". Stop
    // before a single row is touched (it would mark every registrant a no-show
    // and queue the no-show WhatsApp to all of them).
    const empty = reportProblem(result.attendees.length);
    if (empty) {
      await record(result.webinarId, empty);
      return { status: 409, body: { success: false, error: empty }, changed };
    }
    attendeesTotal = result.attendees.length;
    const attendeesByEmail = new Map(result.attendees.map((a) => [a.email, a]));

    // 2. Pull verified registrations for THIS session only.
    const registrations = await getVerifiedRegistrationsForAttendanceSync(session.id);

    // 3. Meta event name. DEFAULT: a single base event (e.g. WebinarAttended)
    // for ALL cohorts, so attendance accumulates under one event — it stays
    // "Active" in Events Manager, grows large enough to seed a lookalike, and is
    // usable for conversion optimization. Per-session naming (WebinarAttended_W008)
    // split volume across a new event every webinar: each got one small burst
    // (~30-50) then went Inactive, and was too small to seed anything.
    // The session is ALWAYS carried in custom_data (webinar_session_code/title)
    // below, so per-cohort segmentation still works.
    //
    // There is deliberately NO env switch back to per-session names. Meta holds
    // every NEW custom event name for manual confirmation and does not count the
    // events received while it is pending — and confirming later is not
    // retroactive. A per-session name is new by construction, so each webinar's
    // events were being accepted (HTTP 200) and then discarded, which is exactly
    // how attendance data went missing while our audit log read "meta_fired".
    // Keeping one stable, already-confirmed event name is what makes this work.
    const metaEventName = META_EVENT_NAME_BASE;

    // 4. Process each registration, ROW_CONCURRENCY at a time. One at a time,
    // W014's 457 rows took 283 of the 300 seconds and the function was stopped
    // before Mindbird got a single attended event (attendance-speed.test.ts).
    // Each row's step catches its own errors, so one bad row never stops the rest.
    await eachLimited(registrations, ROW_CONCURRENCY, async (reg) => {
      const matched = attendeesByEmail.get(reg.email.toLowerCase());

      if (!matched) {
        // No-show. Mark attended=false if we haven't already.
        if (reg.attended !== false) {
          try {
            await updateRegistrationAttendance({ id: reg.id, attended: false });
            changed.push({ ...reg, attended: false });
            // First time marking this person a no-show → queue the follow-up WA.
            scheduleWhatsAppForRecipient({ trigger: 'noshow', registrationId: reg.id, phone: reg.phone, recipientName: reg.fullName })
              .catch((e: unknown) => console.error('[wa auto-send] noshow queue failed:', e));
          } catch (err) {
            errors.push(`[no-show update ${reg.email}] ${err instanceof Error ? err.message : err}`);
          }
        }
        return;
      }

      // Attended. Flip the row.
      const wasNewlyMarked = reg.attended !== true;
      try {
        await updateRegistrationAttendance({
          id: reg.id,
          attended: true,
          attendedAt: matched.joinTime,
          attendanceDurationMin: matched.durationMin,
        });
        if (wasNewlyMarked) { newlyMarked++; changed.push({ ...reg, attended: true, attendedAt: matched.joinTime, attendanceDurationMin: matched.durationMin }); }
      } catch (err) {
        errors.push(`[attended update ${reg.email}] ${err instanceof Error ? err.message : err}`);
        return;
      }

      // 4a. Fire Meta CAPI — once per registration (idempotent), UNLESS `force`
      // is set, which re-fires even already-flagged rows. Deterministic event_id
      // (`attended_<id>`) means Meta dedups anything that genuinely landed.
      if (force || !reg.metaAttendedEventFired) {
        const nameParts = (reg.fullName || '').split(' ').filter(Boolean);
        // Deterministic event_id so re-running this sync won't double-count
        // even if the DB flag failed to write last time.
        const eventId = `attended_${reg.id}`;
        const capiRes = await sendMetaCapiEvent({
          eventName: metaEventName,
          eventId,
          eventTime: Math.floor(new Date(matched.joinTime).getTime() / 1000),
          actionSource: 'system_generated',
          userData: {
            email: reg.email,
            phone: reg.phone,
            firstName: nameParts[0],
            lastName: nameParts.slice(1).join(' '),
            city: reg.city,
            country: 'in',
            externalId: reg.id,
            // Meta click identifiers captured at registration (migration 0025) —
            // raise this server-side event's match quality from "solid" to "high".
            fbc: reg.fbc ?? undefined,
            fbp: reg.fbp ?? undefined,
          },
          customData: {
            content_name: 'ExcelToAI_Masterclass',
            duration_min: matched.durationMin,
            webinar_id: result.webinarId,
            // Session tagging — admins can filter Meta custom audiences by
            // this — the event name itself is intentionally not per-session.
            webinar_session_code: session.code,
            webinar_session_title: session.title,
          },
        });
        if (capiRes.ok) {
          metaFired++;
          try {
            await updateRegistrationAttendance({ id: reg.id, attended: true, metaAttendedEventFired: true });
          } catch {
            // Best-effort. If this update fails, the next sync will retry the
            // CAPI call — Meta dedups on `event_id` so it's safe.
          }
        } else {
          errors.push(`[meta capi ${reg.email}] ${capiRes.error}`);
        }
      }

      // 4b. Mark LSQ. Not idempotent on our side, but LSQ is — overwriting
      // the same attribute is harmless.
      const lsqOk = await lsqMarkAttended(reg.phone, matched.durationMin);
      if (lsqOk) lsqUpdated++;
    });

    // 5. Audit log.
    await record(result.webinarId, errors.length ? errors.slice(0, 10).join(' | ') : null);

    // 6. Mindbird: the changed rows' attendance, plus attended / no-show events
    // for a session in the last 7 days. Off unless enabled. Here, not in the
    // callers, so no way of running the sync can skip it.
    if (changed.length) {
      const task = () => syncAttendanceBulk(changed, session);
      if (o.later) o.later(task);
      else await task().catch((e: unknown) => console.error('[sync-attendance] mindbird:', e));
    }

    return {
      status: 200,
      body: { success: true, attendeesTotal, newlyMarked, metaFired, lsqUpdated, errors: errors.slice(0, 10) },
      changed,
    };
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[sync-attendance] fatal:', err);
    // A run that stopped part-way is not a finished fetch: recorded with no
    // attendees, so the automatic run (attendanceFetchedSince) tries again.
    attendeesTotal = 0;
    await record(null, msg);
    return { status: 500, body: { success: false, error: msg }, changed };
  }
}
