// How the move to Mindbird is wired in (the move itself is archive.test.ts).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

test("only an admin, from the site itself, can move a session", () => {
  const route = read("src/app/api/admin/sessions/[id]/archive/route.ts");
  assert.match(route, /verifyAdminSession\(/);
  assert.match(route, /assertSameOrigin\(request\)/);
  assert.match(route, /dryRun: body\.dryRun === true/);   // only an explicit true is a dry run
});

test("the daily job fails closed without its secret, and only runs when switched on", () => {
  const cron = read("src/app/api/cron/archive-sessions/route.ts");
  assert.match(cron, /if \(!secret \|\| req\.headers\.get\('authorization'\) !== `Bearer \$\{secret\}`\)/);
  assert.match(cron, /if \(!\(await getAutoArchive\(\)\)\)/);
  const crons = JSON.parse(read("vercel.json")).crons.map((c: { path: string; schedule: string }) => `${c.path} ${c.schedule}`);
  assert.ok(crons.includes("/api/cron/archive-sessions 0 21 * * *"));   // 02:30 IST
  assert.match(read("supabase/migrations/0043_session_archive.sql"), /auto_archive_sessions boolean not null default false/);
});

test("a moved session cannot be re-activated or deleted", () => {
  const route = read("src/app/api/admin/sessions/[id]/route.ts");
  assert.match(route, /if \(action === 'activate' && \(before\?\.archivedAt/);
  assert.match(route, /if \(session\.archivedAt/);
});

test("deletion is by confirmed id, inside the session, never the whole table", () => {
  const db = read("src/lib/db.ts");
  assert.match(db, /from\('registrations'\)\.delete\(\)\.eq\('session_id', sessionId\)\.in\('id', ids\)/);
});

test("later conversions still find a moved person's Meta click id", () => {
  assert.match(read("src/lib/db.ts"), /if \(!row\) row = await latestArchivedClickId\(normEmail, normPhone, orFilter\);/);
});

test("attendance counts as synced from the registrations themselves (the sync log has no session on any of its 25 runs)", () => {
  const db = read("src/lib/db.ts");
  assert.match(db, /from\('registrations'\)\.select\('id', \{ count: 'exact', head: true \}\)\.eq\('session_id', sessionId\)\.not\('attendance_synced_at', 'is', null\)/);
  assert.match(read("src/lib/archive-run.ts"), /attendanceSyncedForSession\(session\.id\)/);
});

test("review fix: adding a missing contact fills gaps only, never overwrites newer details", () => {
  assert.match(read("src/lib/mindbird-sync.ts"), /pushMasterclassLeads\(rows\.slice\(i, i \+ 1000\), \{ skipAutomations: true, overwriteAttributes: false, timeoutMs: 30_000 \}\)/);
  assert.match(read("src/lib/mindbird.ts"), /overwriteAttributes: opts\.overwriteAttributes \?\? true/);
});

test("review fix: a half-moved session cannot be deleted or re-activated either", () => {
  const route = read("src/app/api/admin/sessions/[id]/route.ts");
  assert.match(route, /if \(action === 'activate' && \(before\?\.archivedAt \|\| before\?\.archiveState\)\)/);
  assert.match(route, /if \(session\.archivedAt \|\| session\.archiveState\)/);
});

test("review fix: the nightly job stops starting new sessions after its time budget", () => {
  assert.match(read("src/lib/archive-run.ts"), /if \(Date\.now\(\) - started > BUDGET_MS\)/);
});
