// The Zoom attendance sync must finish inside its 300 seconds, Mindbird included.
//
// W014 (13 Dec 2026): 457 verified registrations, updated one at a time, took
// 283 of the 300 seconds. The contacts reached Mindbird, then the function was
// stopped before a single attended event was sent, so Mindbird's thank-you rule
// never ran. It had never run: the button had the same ending.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { eachLimited } from "./pool.ts";
import { attendanceEvents, buildContactRow, type McLead, type McSession } from "./mindbird.ts";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const tick = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("never more than the limit at once, and every item exactly once", async () => {
  let running = 0, most = 0;
  const seen: number[] = [];
  await eachLimited(Array.from({ length: 40 }, (_, i) => i), 8, async (n) => {
    running++; most = Math.max(most, running);
    await tick(n % 3);
    seen.push(n);
    running--;
  });
  assert.equal(most, 8);
  assert.deepEqual([...seen].sort((a, b) => a - b), Array.from({ length: 40 }, (_, i) => i));
});

test("starts items in the order given (attended people go first)", async () => {
  const started: string[] = [];
  await eachLimited(["a", "b", "c", "d", "e"], 2, async (x) => { started.push(x); await tick(1); });
  assert.deepEqual(started, ["a", "b", "c", "d", "e"]);
});

test("one item failing never stops the rest; the failure still surfaces", async () => {
  const done: number[] = [];
  await assert.rejects(
    eachLimited([1, 2, 3, 4, 5], 2, async (n) => { if (n === 2) throw new Error("boom"); await tick(1); done.push(n); }),
    /boom/,
  );
  assert.deepEqual(done.sort(), [1, 3, 4, 5]);
});

test("457 rows at W014's pace now fit well inside 300 seconds", async () => {
  // 283 s / 457 rows ≈ 0.62 s a row, one at a time. Scaled 1 s → 1 ms.
  const started = Date.now();
  await eachLimited(Array.from({ length: 457 }), 8, () => tick(0.62 * 1));
  const scaledSeconds = Date.now() - started;
  assert.ok(scaledSeconds < 150, `took ${scaledSeconds} scaled seconds`);
});

const session: McSession = { id: "w014-id", code: "W014", title: "AI & Data", dateLabel: "13 Dec", datetimeUtc: "2026-12-13T14:30:00Z" };
const lead = (phone: string, attended: boolean | null): McLead => ({
  phone, fullName: "A", email: `${phone}@x.in`, verified: true, attended, registeredAt: "2026-12-10T10:00:00Z",
});

test("attended events go before no-shows; rows without attendance send nothing", () => {
  const rows = [lead("9000000001", false), lead("9000000002", true), lead("9000000003", null), lead("9000000004", true), lead("9000000005", false)]
    .map((l) => buildContactRow(l, session));
  const evs = attendanceEvents(rows);
  assert.deepEqual(evs.map((e) => [e.event, e.row.phone.slice(-1)]), [
    ["mc_attended", "2"], ["mc_attended", "4"], ["mc_no_show", "1"], ["mc_no_show", "5"],
  ]);
});

test("the sync processes registrations in parallel, not one at a time", () => {
  const src = read("src/lib/attendance-sync.ts");
  assert.match(src, /eachLimited\(registrations, ROW_CONCURRENCY,/);
  assert.doesNotMatch(src, /for \(const reg of registrations\)/);
});

test("Mindbird gets the attended events first, several at a time", () => {
  const src = read("src/lib/mindbird-sync.ts");
  const bulk = src.slice(src.indexOf("export async function syncAttendanceBulk"), src.indexOf("export async function syncSessionMoved"));
  assert.match(bulk, /attendanceEvents\(rows\)/);
  assert.match(bulk, /eachLimited\(/);
  assert.doesNotMatch(bulk, /for \(const row of rows\)/);
});

test("an attendee reaches Mindbird with their minutes, not just yes", () => {
  const src = read("src/lib/attendance-sync.ts");
  assert.match(src, /changed\.push\(\{ \.\.\.reg, attended: true, attendedAt: matched\.joinTime, attendanceDurationMin: matched\.durationMin \}\)/);
});
