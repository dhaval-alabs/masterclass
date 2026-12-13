// Manual attendance sync — pulls participants from Zoom Reports API, marks
// matching registration rows as `attended`, fires a Meta CAPI WebinarAttended
// event (idempotent — only for rows that haven't fired yet), and flips a flag
// in LeadSquared so sales can prioritise actual attendees.
//
// Triggered by the admin "Sync Attendance" button. The sync itself lives in
// src/lib/attendance-sync.ts, shared with the automatic run 90 minutes after a
// session ends (api/cron/sync-attendance). Safely re-runnable: every external
// side effect is gated by a flag on the row. Zoom scope needed: see there.

import { NextResponse, after } from 'next/server';
import { cookies } from 'next/headers';
import {
  recordAttendanceSyncRun,
  getLatestAttendanceSyncRun,
  getActiveWebinarSession,
  getWebinarSessionById,
} from '@/lib/db';
import { verifyAdminSession } from '@/lib/auth';
import { assertSameOrigin } from '@/lib/security';
import { runAttendanceSync } from '@/lib/attendance-sync';

export const maxDuration = 300;

export async function POST(request: Request) {
  const origin = assertSameOrigin(request);
  if (!origin.ok) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const token = (await cookies()).get('admin_session')?.value;
  const session = await verifyAdminSession(token);
  if (!session) return new NextResponse('Unauthorized', { status: 401 });

  // Resolve which session we're syncing. Admin UI passes `sessionId` to
  // sync a specific (possibly past) cohort; default is the active session.
  let targetSessionId: string | null = null;
  let force = false;
  try {
    const body = await request.json().catch(() => ({}));
    if (typeof body?.sessionId === 'string') targetSessionId = body.sessionId;
    // force: re-fire Meta CAPI even for rows already flagged as fired.
    if (body?.force === true) force = true;
  } catch { /* no body — use active */ }

  let targetSession;
  try {
    targetSession = targetSessionId ? await getWebinarSessionById(targetSessionId) : await getActiveWebinarSession();
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    console.error('[sync-attendance] fatal:', err);
    return NextResponse.json({ success: false, error: msg }, { status: 500 });
  }

  if (!targetSession) {
    // Every session ends as 'completed', so there is usually NO active session
    // and "activate one" is the wrong advice — say what actually works.
    const err = 'No webinar session to sync. Select a single cohort in the Cohort dropdown (a Zoom report belongs to one webinar), or activate a session. To push attendance for every cohort to Meta, use the "Backfill Meta attendance" button, which reads our database instead of Zoom.';
    await recordAttendanceSyncRun({
      ranAt: new Date().toISOString(),
      ranBy: session.sub,
      sessionId: null,
      webinarId: null,
      attendeesTotal: 0,
      newlyMarked: 0,
      metaFired: 0,
      lsqUpdated: 0,
      errorSummary: err,
    });
    return NextResponse.json({ success: false, error: err }, { status: 400 });
  }

  // The same sync the automatic run uses 90 minutes after a session ends
  // (src/lib/attendance-sync.ts, api/cron/sync-attendance).
  // Mindbird is told after the response (`later`), so the button stays quick.
  const r = await runAttendanceSync({ session: targetSession, explicit: !!targetSessionId, ranBy: session.sub, force, later: (task) => after(task) });

  return NextResponse.json(r.body, { status: r.status });
}

// Convenience for the admin UI: GET returns the latest sync summary.
export async function GET() {
  const token = (await cookies()).get('admin_session')?.value;
  const session = await verifyAdminSession(token);
  if (!session) return new NextResponse('Unauthorized', { status: 401 });
  const latest = await getLatestAttendanceSyncRun();
  return NextResponse.json({ latest });
}
