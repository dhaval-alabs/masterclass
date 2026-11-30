// POST /api/admin/sessions/[id]/archive  { dryRun?: boolean }
// Move a finished session's registrations to Mindbird, then off this site
// (src/lib/archive.ts). dryRun reads and checks only: how many rows, what they
// hold, whether Mindbird answers; nothing is written anywhere.

import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyAdminSession } from '@/lib/auth';
import { assertSameOrigin } from '@/lib/security';
import { runArchive } from '@/lib/archive-run';

export const dynamic = 'force-dynamic';
// About 1,300 rows: 7 calls to Mindbird, each well under the limit.
export const maxDuration = 300;

export async function POST(request: Request, { params }: { params: Promise<{ id: string }> }) {
  const admin = await verifyAdminSession((await cookies()).get('admin_session')?.value);
  if (!admin) return new NextResponse('Unauthorized', { status: 401 });
  if (!assertSameOrigin(request).ok) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  const { id } = await params;
  let body: { dryRun?: unknown } = {};
  try { body = await request.json(); } catch { /* empty body = a real move */ }
  const result = await runArchive(id, { dryRun: body.dryRun === true, by: admin.sub });
  if (!result) return NextResponse.json({ error: 'Session not found' }, { status: 404 });
  return NextResponse.json(result, { status: result.ok ? 200 : 409 });
}
