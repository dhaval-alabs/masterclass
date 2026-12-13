// GET|POST /api/cron/sync-attendance  (every 15 minutes)
//
// Fetches a masterclass's Zoom attendance automatically, 90 minutes after it
// ends (start time + duration; see attendance-schedule.ts), so nobody has to
// remember the "Sync Attendance from Zoom" button. Runs the very same sync as
// the button (attendance-sync.ts): attended / no-show on each registration,
// Meta WebinarAttended, LeadSquared, the no-show WhatsApp, and Mindbird.
//
// Retries every 15 minutes while Zoom's report is not ready (an empty report
// changes nothing), and stops once any run has fetched attendees for the
// session since it ended, or 12 hours after it was due.
import { NextRequest, NextResponse } from 'next/server';
import { listWebinarSessions, attendanceFetchedSince } from '@/lib/db';
import { runAttendanceSync } from '@/lib/attendance-sync';
import { autoSyncVerdict, sessionEndsAt, AUTO_RAN_BY } from '@/lib/attendance-schedule';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function handle(req: NextRequest) {
  // Fail closed: with no secret configured nobody may run it.
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const now = Date.now();
  const ran: { code: string; status: number; result: unknown }[] = [];
  const skipped: { code: string; reason: string }[] = [];

  for (const session of await listWebinarSessions()) {
    const end = sessionEndsAt(session);
    // Cheap check first: only look up the log for a session inside its window.
    const window = autoSyncVerdict(session, { now, fetchedSinceEnd: false });
    if (!window.due || end === null) continue;

    let fetched: boolean;
    try {
      fetched = await attendanceFetchedSince(session.id, new Date(end).toISOString());
    } catch (err) {
      // Can't tell whether it was done: don't run it twice on a guess.
      skipped.push({ code: session.code, reason: `could not read the sync log: ${err instanceof Error ? err.message : err}` });
      continue;
    }
    const verdict = autoSyncVerdict(session, { now, fetchedSinceEnd: fetched });
    if (!verdict.due) { skipped.push({ code: session.code, reason: verdict.reason }); continue; }

    // The active session reads the portal's current Zoom id first, exactly as
    // the button does; an ended one its own.
    // Mindbird is told inside the sync, awaited here (no `later`).
    const r = await runAttendanceSync({ session, explicit: session.status !== 'active', ranBy: AUTO_RAN_BY });
    ran.push({ code: session.code, status: r.status, result: r.body });
  }

  return NextResponse.json({ ran, skipped });
}

export const GET = handle;
export const POST = handle;
