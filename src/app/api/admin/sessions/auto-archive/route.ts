// GET  /api/admin/sessions/auto-archive          → { on }
// PUT  /api/admin/sessions/auto-archive { on }   → switch the daily move on or off
import { NextResponse } from 'next/server';
import { cookies } from 'next/headers';
import { verifyAdminSession } from '@/lib/auth';
import { assertSameOrigin } from '@/lib/security';
import { getAutoArchive, setAutoArchive } from '@/lib/db';

export const dynamic = 'force-dynamic';

const admin = async () => verifyAdminSession((await cookies()).get('admin_session')?.value);

export async function GET() {
  if (!(await admin())) return new NextResponse('Unauthorized', { status: 401 });
  return NextResponse.json({ on: await getAutoArchive() });
}

export async function PUT(request: Request) {
  if (!(await admin())) return new NextResponse('Unauthorized', { status: 401 });
  if (!assertSameOrigin(request).ok) return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
  let body: { on?: unknown };
  try { body = await request.json(); } catch { return NextResponse.json({ error: 'Invalid JSON' }, { status: 400 }); }
  if (typeof body.on !== 'boolean') return NextResponse.json({ error: 'on must be true or false' }, { status: 400 });
  try {
    await setAutoArchive(body.on);
    return NextResponse.json({ on: body.on });
  } catch {
    return NextResponse.json({ error: 'Could not save. Has migration 0043 been applied?' }, { status: 500 });
  }
}
