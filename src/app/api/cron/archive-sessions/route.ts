// GET|POST /api/cron/archive-sessions  (daily, 02:30 IST)
// Moves every finished session that is due to Mindbird (src/lib/archive.ts),
// only when an admin has switched the automatic move on, and purges Meta click
// ids older than 90 days.
import { NextRequest, NextResponse } from 'next/server';
import { getAutoArchive } from '@/lib/db';
import { runDueArchives } from '@/lib/archive-run';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

async function handle(req: NextRequest) {
  // Fail closed: with no secret configured nobody may run it.
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get('authorization') !== `Bearer ${secret}`) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  if (!(await getAutoArchive())) return NextResponse.json({ skipped: 'The automatic move is off (Admin → Sessions).' });
  return NextResponse.json(await runDueArchives('automatic (daily)'));
}

export const GET = handle;
export const POST = handle;
