import { test } from "node:test";
import assert from "node:assert/strict";
import { archiveSession, archiveVerdict, recordHash, stableJson, summarise, clickIdRow, recordFor, type ArchiveDeps, type RegRow } from "./archive.ts";

const DAY = 864e5;
const START = Date.parse("2026-11-22T14:30:00Z");
const session = { id: "s13", code: "W013", title: "Excel to AI", status: "completed", datetimeUtc: new Date(START).toISOString(), archivedAt: null, savedSummary: null };
const row = (id: string, over: Partial<RegRow> = {}): RegRow => ({
  id, full_name: "Asha Rao", email: `${id}@x.test`, phone: "9876543210", status: "Verified", city: "Pune",
  created_at: "2026-11-10T10:00:00Z", session_id: "s13", attended: true, lead_score: "hot", fbc: null, fbp: null, fbclid: null, ...over,
});

// A fake Mindbird + database. `stored` is what Mindbird holds; `local` is the site's table.
function setup(rows: RegRow[], over: Partial<ArchiveDeps> = {}) {
  const local = new Map(rows.map(r => [r.id, r]));
  const stored = new Map<string, unknown>();
  const calls = { claim: 0, release: [] as unknown[], deleted: [] as string[], pushed: [] as string[], clickIds: [] as unknown[], summaries: [] as unknown[], order: [] as string[] };
  const contacts = new Set(rows.filter(r => !String(r.id).startsWith("new")).map(r => r.id));
  const deps: ArchiveDeps = {
    claim: async () => { calls.claim++; return true; },
    release: async (_s, outcome) => { calls.release.push(outcome); },
    readRows: async () => [...local.values()].map(r => ({ ...r })),
    putRecords: async (b) => {
      for (const r of b.records) stored.set(r.externalId, JSON.parse(JSON.stringify(r.data)));
      return { ok: true, records: b.records.map(r => ({ externalId: r.externalId, sha256: recordHash(stored.get(r.externalId)), contactFound: contacts.has(r.externalId.split(":")[1]) })) };
    },
    remoteCount: async () => ({ ok: true, count: stored.size }),
    pushContacts: async (rs) => { for (const r of rs) { calls.pushed.push(r.id); contacts.add(r.id); } return { ok: true }; },
    saveClickIds: async (rs) => { calls.clickIds.push(...rs); },
    saveSummary: async (_s, sum) => { calls.summaries.push(sum); calls.order.push("summary"); },
    deleteRows: async (_s, ids) => { calls.order.push("delete"); for (const id of ids) { local.delete(id); calls.deleted.push(id); } return ids.length; },
    localCount: async () => local.size,
    ...over,
  };
  return { deps, calls, local, stored };
}
const NOW = START + 20 * DAY;

test("the same hash as Mindbird's (pinned value in its contactrecords.test.ts)", () => {
  assert.equal(stableJson({ b: 1, a: { d: [1, { y: 2, x: 1 }], c: null } }), '{"a":{"c":null,"d":[1,{"x":1,"y":2}]},"b":1}');
  assert.equal(recordHash({ id: "r1", full_name: "Asha", attended: true, minutes: 54, chat: [{ role: "user", text: "hi" }], fbc: null }),
    "0e52d66e36b07f4cfd9477d4944c494d866a50251a3a976c26b39e8a27ca637b");
});

test("only a finished masterclass, 14 days on, with attendance synced (or 30 days on)", () => {
  assert.equal(archiveVerdict(session, { now: NOW, attendanceSynced: true }).eligible, true);
  assert.match(archiveVerdict({ ...session, status: "active" }, { now: NOW, attendanceSynced: true }).reason ?? "", /finished/);
  assert.match(archiveVerdict(session, { now: START + 10 * DAY, attendanceSynced: true }).reason ?? "", /from /);
  assert.match(archiveVerdict(session, { now: NOW, attendanceSynced: false }).reason ?? "", /attendance/i);
  assert.equal(archiveVerdict(session, { now: START + 31 * DAY, attendanceSynced: false }).eligible, true);
  assert.match(archiveVerdict({ ...session, archivedAt: "2026-12-10T00:00:00Z" }, { now: NOW, attendanceSynced: true }).reason ?? "", /already/i);
});

test("a record carries the whole row, the round, and the phone Mindbird uses", () => {
  const r = recordFor(row("r1"), session);
  // The session id in front: a registration id freed by a delete can never replace an older record.
  assert.deepEqual([r.externalId, r.phone, r.occurredAt], ["s13:r1", "919876543210", "2026-11-10T10:00:00Z"]);
  assert.equal(r.data.session_code, "W013");
  assert.equal(r.data.full_name, "Asha Rao");
});

test("the summary the Sessions list keeps", () => {
  const s = summarise([row("a"), row("b", { status: "Unverified", attended: null, lead_score: null, email: "A@x.test" }), row("c", { lead_score: "junk", attended: false })]);
  assert.deepEqual(s, { total: 3, verified: 2, unverified: 1, attended: 1, hot: 1, warm: 0, cold: 0, junk: 1, uniqueEmails: 2, consented: 0 });   // A@x.test and a@x.test are one person
});

test("Meta click ids are kept 90 days from registration, nothing else", () => {
  const recent = row("a", { fbc: "fb.1.1.x", created_at: new Date(NOW - 10 * DAY).toISOString() });
  assert.deepEqual(clickIdRow(recent, NOW), { email: "a@x.test", phone: "9876543210", fbc: "fb.1.1.x", fbp: null, fbclid: null, created_at: recent.created_at });
  assert.equal(clickIdRow(row("b", { fbclid: "IwAR", created_at: new Date(NOW - 91 * DAY).toISOString() }), NOW), null);
  assert.equal(clickIdRow(row("c"), NOW), null);
});

test("a dry run reads and checks, and writes nothing anywhere", async () => {
  const { deps, calls, stored, local } = setup([row("a"), row("b")]);
  const r = await archiveSession(deps, session, { dryRun: true, now: NOW, attendanceSynced: true });
  assert.equal(r.ok, true);
  assert.equal(r.rows, 2);
  assert.deepEqual([calls.claim, stored.size, local.size, calls.deleted.length, calls.clickIds.length], [0, 0, 2, 0, 0]);
});

test("a full move: stored, confirmed record by record, counted, click ids kept, then deleted", async () => {
  const fresh = row("b", { fbc: "fb.1.1.x", created_at: new Date(NOW - 5 * DAY).toISOString() });
  const { deps, calls, local, stored } = setup([row("a"), fresh]);
  const r = await archiveSession(deps, session, { now: NOW, attendanceSynced: true });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual([stored.size, local.size, r.deleted], [2, 0, 2]);
  assert.equal(calls.clickIds.length, 1);
  assert.deepEqual(calls.release, [{ ok: true, count: 2, summary: r.summary }]);
});

test("people Mindbird has no contact for are added (no automations), then their records sent again", async () => {
  const { deps, calls } = setup([row("a"), row("new1")]);
  const r = await archiveSession(deps, session, { now: NOW, attendanceSynced: true });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls.pushed, ["new1"]);
  assert.equal(r.missingContacts, 0);
});

test("one record stored differently stops everything before a single delete", async () => {
  const { deps, calls, local } = setup([row("a"), row("b")], {
    putRecords: async (b) => ({ ok: true, records: b.records.map(r => ({ externalId: r.externalId, sha256: r.externalId.endsWith(":b") ? "0".repeat(64) : recordHash(r.data), contactFound: true })) }),
  });
  const r = await archiveSession(deps, session, { now: NOW, attendanceSynced: true });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /did not match/);
  assert.deepEqual([calls.deleted.length, local.size], [0, 2]);
  assert.equal((calls.release[0] as { ok: boolean }).ok, false);
});

test("a record Mindbird did not answer for, an error, or a short count also stop it", async () => {
  for (const over of [
    { putRecords: async () => ({ ok: true as const, records: [] }) },
    { putRecords: async () => ({ ok: false as const, error: "HTTP 500" }) },
    { remoteCount: async () => ({ ok: true as const, count: 1 }) },
    { remoteCount: async () => ({ ok: false as const, error: "HTTP 401" }) },
  ]) {
    const { deps, calls, local } = setup([row("a"), row("b")], over);
    const r = await archiveSession(deps, session, { now: NOW, attendanceSynced: true });
    assert.equal(r.ok, false);
    assert.deepEqual([calls.deleted.length, local.size], [0, 2]);
  }
});

test("a row that changed while it was being moved is not deleted", async () => {
  let reads = 0;
  const { deps, calls } = setup([row("a"), row("b")]);
  const base = deps.readRows;
  deps.readRows = async (s) => { const rs = await base(s); reads++; return reads > 1 ? rs.map(r => (r.id === "b" ? { ...r, attended: false } : r)) : rs; };
  const r = await archiveSession(deps, session, { now: NOW, attendanceSynced: true });
  assert.equal(r.ok, false);
  assert.match(r.error ?? "", /changed/);
  assert.deepEqual(calls.deleted, []);
});

test("not when another move of it is running, and not before it is due", async () => {
  const busy = setup([row("a")], { claim: async () => false });
  assert.match((await archiveSession(busy.deps, session, { now: NOW, attendanceSynced: true })).error ?? "", /already being moved/i);
  const early = setup([row("a")]);
  const r = await archiveSession(early.deps, session, { now: START + 2 * DAY, attendanceSynced: true });
  assert.equal(r.ok, false);
  assert.deepEqual([early.calls.claim, early.calls.deleted.length], [0, 0]);
});

test("review fix: the session's numbers are saved once, before any delete, and a rerun never shrinks them", async () => {
  const { deps, calls } = setup([row("a"), row("b")]);
  const r = await archiveSession(deps, session, { now: NOW, attendanceSynced: true });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls.order, ["summary", "delete"]);
  // A rerun after a partial delete: one row left, the full numbers already saved.
  const saved = calls.summaries[0] as { total: number };
  const again = setup([row("c")]);
  const r2 = await archiveSession(again.deps, { ...session, savedSummary: saved as never }, { now: NOW, attendanceSynced: true });
  assert.equal(r2.ok, true, r2.error);
  assert.deepEqual(again.calls.summaries, []);
  assert.deepEqual(again.calls.release, [{ ok: true, count: 2, summary: saved }]);
});

test("review fix: a rerun with nothing left still finishes with the numbers it had", async () => {
  const saved = { total: 1300, verified: 900, unverified: 400, attended: 140, hot: 1, warm: 2, cold: 3, junk: 4, uniqueEmails: 1200, consented: 10 };
  const { deps, calls } = setup([]);
  const r = await archiveSession(deps, { ...session, savedSummary: saved }, { now: NOW, attendanceSynced: true });
  assert.equal(r.ok, true, r.error);
  assert.deepEqual(calls.release, [{ ok: true, count: 1300, summary: saved }]);
});

test("review fix: records go in small batches (a long AI chat must not hit the request size limit)", async () => {
  const sizes: number[] = [];
  const { deps } = setup(Array.from({ length: 120 }, (_, i) => row(`r${i}`)));
  const put = deps.putRecords;
  deps.putRecords = async (b) => { sizes.push(b.records.length); return put(b); };
  assert.equal((await archiveSession(deps, session, { now: NOW, attendanceSynced: true })).ok, true);
  assert.deepEqual(sizes, [50, 50, 20]);
});
