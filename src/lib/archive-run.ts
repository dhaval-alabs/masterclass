// The real steps archive.ts runs with: this site's database and Mindbird.
// Used by the admin button (POST /api/admin/sessions/[id]/archive) and the
// daily job (/api/cron/archive-sessions).

import { archiveSession, ARCHIVE_SOURCE, CLICK_ID_DAYS, type ArchiveDeps, type ArchiveResult } from './archive';
import {
  claimSessionArchive, countRegistrationsForSession, deleteRegistrationsByIds, getRegistrationRowsForSession,
  attendanceSyncedForSession, listWebinarSessions, saveArchiveSummary, mapRegistration, purgeOldClickIds, releaseSessionArchive, saveContactClickIds,
  getWebinarSessionById, logSessionAudit, type WebinarSession,
} from './db';
import { countContactRecords, putContactRecords } from './mindbird';
import { addMissingContacts } from './mindbird-sync';

function depsFor(session: WebinarSession): ArchiveDeps {
  return {
    claim: claimSessionArchive,
    release: releaseSessionArchive,
    readRows: getRegistrationRowsForSession,
    putRecords: putContactRecords,
    remoteCount: round => countContactRecords(ARCHIVE_SOURCE, round),
    pushContacts: rows => addMissingContacts(rows.map(r => mapRegistration(r as unknown as Parameters<typeof mapRegistration>[0])), session),
    saveClickIds: saveContactClickIds,
    saveSummary: saveArchiveSummary,
    deleteRows: deleteRegistrationsByIds,
    localCount: countRegistrationsForSession,
  };
}

const asArchiveSession = (s: WebinarSession) => ({ id: s.id, code: s.code, title: s.title, status: s.status, datetimeUtc: s.datetimeUtc, archivedAt: s.archivedAt, savedSummary: s.archiveSummary });

/** The nightly job starts no new session after this, so it ends well inside its 300 s. */
const BUDGET_MS = 150_000;

/** One session, by id. `by` is who asked, for the session's audit log. */
export async function runArchive(sessionId: string, opts: { dryRun?: boolean; by: string }): Promise<ArchiveResult | null> {
  const session = await getWebinarSessionById(sessionId);
  if (!session) return null;
  const attendanceSynced = await attendanceSyncedForSession(session.id).catch(() => false);
  const result = await archiveSession(depsFor(session), asArchiveSession(session), { dryRun: opts.dryRun, attendanceSynced });
  if (!opts.dryRun && result.ok) {
    await logSessionAudit({
      sessionId: session.id, adminEmail: opts.by, action: 'update',
      before: { archivedAt: null, registrationsOnSite: result.rows },
      after: { archivedAt: new Date().toISOString(), movedToMindbird: result.deleted, registrationsOnSite: 0 },
    });
  }
  return result;
}

/** The daily job: every finished session that is due, one after another, then old click ids. */
export async function runDueArchives(by: string): Promise<{ moved: ArchiveResult[]; skipped: { code: string; reason: string }[]; clickIdsPurged: number }> {
  const moved: ArchiveResult[] = [];
  const skipped: { code: string; reason: string }[] = [];
  const started = Date.now();
  for (const s of await listWebinarSessions()) {
    if (s.status !== 'completed' || s.archivedAt) continue;
    if (Date.now() - started > BUDGET_MS) { skipped.push({ code: s.code, reason: 'Left for the next night (time budget).' }); continue; }
    const r = await runArchive(s.id, { by });
    if (!r) continue;
    if (r.ok) moved.push(r); else skipped.push({ code: s.code, reason: r.error ?? 'unknown' });
  }
  const clickIdsPurged = await purgeOldClickIds(CLICK_ID_DAYS).catch(() => 0);
  return { moved, skipped, clickIdsPurged };
}
