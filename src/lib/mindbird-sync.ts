// A registration row → Mindbird (see mindbird.ts). Loads the row's session so
// every caller sends the same complete picture: the routes only say which
// registration changed and, when it matters, which event Mindbird should act on.
import { getActiveWebinarSession, getAllRegistrationsForSession, getRegistrationById, getWebinarSessionById, type Registration, type WebinarSession } from './db';
import { attendanceEventAllowed, attendanceEvents, buildContactRow, mindbirdEnabled, pushMasterclassLeads, retimeSessionMessages, sendMindbirdEvent, syncLead, type McEvent, type McLead } from './mindbird';
import { eachLimited } from './pool';

const EVENT_CONCURRENCY = 4;

/** The admin table's other columns (lead score, verified at, Zoom, duration, WhatsApp). */
function adminColumns(reg: Registration): Pick<McLead, 'leadScore' | 'verifiedAt' | 'zoomRegistered' | 'attendMinutes' | 'waStatus'> {
  return { leadScore: reg.leadScore ?? null, verifiedAt: reg.verifiedAt ?? null, zoomRegistered: reg.zoomRegistered ?? null, attendMinutes: reg.attendanceDurationMin ?? null, // 'pending' only means the OTP has not gone yet; sent as is, a slow first
    // push could land after the real state and overwrite it.
    waStatus: reg.whatsappStatus === 'pending' ? null : reg.whatsappStatus ?? null };
}

/** The registration as Mindbird's contact sees it. */
function leadFrom(reg: Registration, opts: { utm?: McLead['utm']; joinUrl?: string | null } = {}): McLead {
  return {
    phone: reg.phone,
    fullName: reg.fullName,
    email: reg.email,
    city: reg.city,
    currentStatus: reg.currentStatus ?? null,
    verified: reg.status === 'Verified',
    attended: reg.attended ?? null,
    registeredAt: reg.createdAt,
    joinUrl: opts.joinUrl || reg.zoomJoinUrl || null,
    utm: opts.utm,
    consent: reg.waConsent && reg.waConsentText ? { at: reg.waConsentAt ?? reg.createdAt, text: reg.waConsentText } : null,
    ...adminColumns(reg),
  };
}

/**
 * People of a finished session that Mindbird has no contact for (archive.ts):
 * added as an import, so no automation fires. Never used for people Mindbird
 * already has, whose details may be from a newer session.
 */
export async function addMissingContacts(regs: Registration[], session: WebinarSession): Promise<{ ok: boolean; error?: string }> {
  const mc = { id: session.id, code: session.code, title: session.title, dateLabel: session.dateLabel, datetimeUtc: session.datetimeUtc };
  // A finished session's join link is dead: never sent.
  const rows = regs.map(r => buildContactRow({ ...leadFrom(r), joinUrl: null }, mc)).filter(r => r.phone.length >= 10);
  for (let i = 0; i < rows.length; i += 1000) {
    // Mindbird may still know the person under another spelling of the number:
    // then these old details only fill gaps, never replace newer ones.
    const res = await pushMasterclassLeads(rows.slice(i, i + 1000), { skipAutomations: true, overwriteAttributes: false, timeoutMs: 30_000 });
    if (!res.ok) return { ok: false, error: res.error ?? `HTTP ${res.status}` };
  }
  return { ok: true };
}

export async function syncRegistration(
  reg: Registration,
  opts: { event?: McEvent; utm?: McLead['utm']; joinUrl?: string | null; session?: WebinarSession | null } = {},
): Promise<void> {
  if (!mindbirdEnabled()) return;
  try {
    const session = opts.session
      ?? (reg.sessionId ? await getWebinarSessionById(reg.sessionId) : null)
      ?? await getActiveWebinarSession();
    if (!session) { console.warn('[mindbird] no session for registration', reg.id); return; }
    const mc = { id: session.id, code: session.code, title: session.title, dateLabel: session.dateLabel, datetimeUtc: session.datetimeUtc };
    let event = opts.event;
    if ((event === 'mc_attended' || event === 'mc_no_show') && !attendanceEventAllowed(mc)) event = undefined;
    await syncLead(leadFrom(reg, opts), mc, event);
  } catch (err) {
    console.error('[mindbird] syncRegistration failed:', err);
  }
}

/**
 * A registration changed after it was first sent (lead score, Zoom, WhatsApp
 * status, attendance): read the row as it is NOW and send it again, details
 * only, no event. Every writer of a field Mindbird shows calls this, so
 * Mindbird keeps the admin table's picture (mindbird-coverage.test.ts).
 * Never throws: Mindbird being down must not break the caller.
 */
export async function resyncRegistration(id: string | null | undefined): Promise<void> {
  if (!id || !mindbirdEnabled()) return;
  try {
    const reg = await getRegistrationById(id);
    if (reg) await syncRegistration(reg);
  } catch (err) {
    console.error('[mindbird] resyncRegistration failed:', err);
  }
}

/**
 * Many registrations of one session at once — the Zoom attendance sync marks a
 * whole cohort. One contacts call per 1,000 (Mindbird's cap; its per-key limit
 * is 600 calls a minute, so per-row pushes would trip it), then one event per
 * person, in order, so a cohort of 500 stays inside that limit.
 */
export async function syncAttendanceBulk(regs: Registration[], session: WebinarSession): Promise<void> {
  if (!mindbirdEnabled() || !regs.length) return;
  try {
    const mc = { id: session.id, code: session.code, title: session.title, dateLabel: session.dateLabel, datetimeUtc: session.datetimeUtc };
    const rows = regs.map(reg => buildContactRow({
      phone: reg.phone, fullName: reg.fullName, email: reg.email, city: reg.city,
      currentStatus: reg.currentStatus ?? null, verified: reg.status === 'Verified',
      attended: reg.attended ?? null, registeredAt: reg.createdAt, joinUrl: reg.zoomJoinUrl ?? null,
      ...adminColumns(reg),
    }, mc)).filter(r => r.phone.length >= 10);
    for (let i = 0; i < rows.length; i += 1000) {
      const r = await pushMasterclassLeads(rows.slice(i, i + 1000), { timeoutMs: 20_000 });
      if (!r.ok) console.error(`[mindbird] attendance push failed (${r.status ?? 'no response'}): ${r.error ?? ''}`);
    }
    if (!attendanceEventAllowed(mc)) return;
    // Several at a time, attended people first: one by one, W014's 457 events
    // could not fit in what was left of the function's 300 seconds and none
    // was sent (attendance-speed.test.ts). 4 at once stays well under
    // Mindbird's 600 calls a minute per key.
    let failed = 0;
    await eachLimited(attendanceEvents(rows), EVENT_CONCURRENCY, async ({ event, row }) => {
      const r = await sendMindbirdEvent(event, row);
      if (!r.ok) { failed++; console.error(`[mindbird] ${event} failed (${r.status ?? 'no response'}): ${r.error ?? ''}`); }
    });
    if (failed) console.error(`[mindbird] ${failed} attendance event(s) not accepted for session ${session.code}`);
  } catch (err) {
    console.error('[mindbird] syncAttendanceBulk failed:', err);
  }
}

/**
 * An admin moved a session (its time, date or title changed). Without this the
 * reminders already queued in Mindbird went at the OLD times with the OLD date.
 * Every registrant's details are sent again (no event: nobody is messaged for
 * the resend itself), then Mindbird re-times what is queued for the session.
 * Never throws.
 */
export async function syncSessionMoved(session: WebinarSession): Promise<void> {
  if (!mindbirdEnabled()) return;
  try {
    const mc = { id: session.id, code: session.code, title: session.title, dateLabel: session.dateLabel, datetimeUtc: session.datetimeUtc };
    const regs = await getAllRegistrationsForSession(session.id);
    const rows = regs.map(reg => buildContactRow({
      phone: reg.phone, fullName: reg.fullName, email: reg.email, city: reg.city,
      currentStatus: reg.currentStatus ?? null, verified: reg.status === 'Verified',
      attended: reg.attended ?? null, registeredAt: reg.createdAt, joinUrl: reg.zoomJoinUrl ?? null,
      ...adminColumns(reg),
    }, mc)).filter(r => r.phone.length >= 10);
    for (let i = 0; i < rows.length; i += 1000) {
      const r = await pushMasterclassLeads(rows.slice(i, i + 1000), { skipAutomations: true, timeoutMs: 20_000 });
      if (!r.ok) console.error(`[mindbird] session-move push failed (${r.status ?? 'no response'}): ${r.error ?? ''}`);
    }
    const r = await retimeSessionMessages(mc);
    if (!r.ok) console.error(`[mindbird] retime failed for session ${session.code}: ${'error' in r ? r.error ?? '' : ''}`);
  } catch (err) {
    console.error('[mindbird] syncSessionMoved failed:', err);
  }
}
