// Zoom attendance, fetched automatically 90 minutes after a masterclass ends.
//
// Until now attendance arrived only when an admin pressed "Sync Attendance
// from Zoom", anywhere from 50 minutes to 3 days after the session. The
// session's End button is no guide to when it finished (W013 ran on 22 Nov
// and was ended on 25 Nov), so the end is the start time plus its duration.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import {
  durationMinutes, sessionEndsAt, attendanceDueAt, autoSyncVerdict, reportProblem,
  AUTO_SYNC_DELAY_MIN, AUTO_SYNC_WINDOW_HOURS, AUTO_RAN_BY,
} from "./attendance-schedule.ts";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");
const MIN = 60_000;
// W014, today: Sun 13 Dec 2026, 8:00 PM IST, "90 Min".
const W014 = { id: "w014", status: "active" as const, datetimeUtc: "2026-12-13T14:30:00+00:00", durationLabel: "90 Min", archivedAt: null, archiveState: null };
const at = (iso: string) => Date.parse(iso);

test("reads the duration the way sessions write it", () => {
  assert.equal(durationMinutes("90 Min"), 90);
  assert.equal(durationMinutes("45 minutes"), 45);
  assert.equal(durationMinutes("2 hours"), 120);
  assert.equal(durationMinutes("1.5 hr"), 90);
  assert.equal(durationMinutes("1 hr 30 min"), 90);
  // Unreadable or missing: every masterclass so far has been 90 minutes.
  assert.equal(durationMinutes(null), 90);
  assert.equal(durationMinutes("Live"), 90);
});

test("today's masterclass ends 9:30 PM IST and is fetched from 11:00 PM IST", () => {
  assert.equal(AUTO_SYNC_DELAY_MIN, 90);
  assert.equal(sessionEndsAt(W014), at("2026-12-13T16:00:00Z"));
  assert.equal(attendanceDueAt(W014), at("2026-12-13T17:30:00Z"));
});

test("not before it is due, yes once it is, and not forever after", () => {
  const v = (iso: string, fetchedSinceEnd = false) => autoSyncVerdict(W014, { now: at(iso), fetchedSinceEnd }).due;
  assert.equal(v("2026-12-13T17:29:00Z"), false);
  assert.equal(v("2026-12-13T17:30:00Z"), true);
  assert.equal(v("2026-12-13T23:00:00Z"), true);    // Zoom's report late: keep trying
  const last = at("2026-12-13T17:30:00Z") + AUTO_SYNC_WINDOW_HOURS * 60 * MIN;
  assert.equal(autoSyncVerdict(W014, { now: last - MIN, fetchedSinceEnd: false }).due, true);
  assert.equal(autoSyncVerdict(W014, { now: last, fetchedSinceEnd: false }).due, false);
});

test("once attendance has been fetched since the end (automatically or by the button), it stops", () => {
  assert.equal(autoSyncVerdict(W014, { now: at("2026-12-13T18:00:00Z"), fetchedSinceEnd: true }).due, false);
});

test("an ended (completed) session still counts; upcoming, moved or undated ones never do", () => {
  const now = at("2026-12-13T18:00:00Z");
  assert.equal(autoSyncVerdict({ ...W014, status: "completed" }, { now, fetchedSinceEnd: false }).due, true);
  assert.equal(autoSyncVerdict({ ...W014, status: "upcoming" }, { now, fetchedSinceEnd: false }).due, false);
  assert.equal(autoSyncVerdict({ ...W014, archivedAt: "2026-12-14T00:00:00Z" }, { now, fetchedSinceEnd: false }).due, false);
  assert.equal(autoSyncVerdict({ ...W014, archiveState: "running" }, { now, fetchedSinceEnd: false }).due, false);
  assert.equal(autoSyncVerdict({ ...W014, datetimeUtc: null }, { now, fetchedSinceEnd: false }).due, false);
});

test("an empty Zoom report changes nothing: it would mark every registrant a no-show", () => {
  assert.match(reportProblem(0) ?? "", /no attendees yet/);
  assert.equal(reportProblem(1), null);
});

// ── Wiring ──────────────────────────────────────────────────────────────────

test("the job runs every 15 minutes and fails closed without its secret", () => {
  const crons = JSON.parse(read("vercel.json")).crons.map((c: { path: string; schedule: string }) => `${c.path} ${c.schedule}`);
  assert.ok(crons.includes("/api/cron/sync-attendance */15 * * * *"));
  const cron = read("src/app/api/cron/sync-attendance/route.ts");
  assert.match(cron, /if \(!secret \|\| req\.headers\.get\('authorization'\) !== `Bearer \$\{secret\}`\)/);
  assert.match(cron, /autoSyncVerdict\(/);
  assert.match(cron, /attendanceFetchedSince\(/);
  assert.match(cron, /runAttendanceSync\(\{[^}]*ranBy: AUTO_RAN_BY/);
  assert.match(AUTO_RAN_BY, /automatic/);
});

test("the button and the job run the same sync, and an empty report is stopped before anyone is marked", () => {
  const button = read("src/app/api/admin/zoom/sync-attendance/route.ts");
  assert.match(button, /runAttendanceSync\(/);
  assert.doesNotMatch(button, /updateRegistrationAttendance/);   // no second copy of the sync
  const sync = read("src/lib/attendance-sync.ts");
  const guard = sync.indexOf("reportProblem(result.attendees.length)");
  assert.ok(guard > 0, "empty-report guard missing");
  assert.ok(guard < sync.indexOf("updateRegistrationAttendance({ id: reg.id, attended: false })"), "guard must come before no-shows are marked");
});

test("every run records its session, so the job can tell a session is done", () => {
  const db = read("src/lib/db.ts");
  assert.match(db, /session_id: run\.sessionId \?\? null/);
  assert.match(db, /\.eq\('session_id', sessionId\)\.gt\('attendees_total', 0\)\.gte\('ran_at', sinceIso\)/);
  assert.match(read("src/lib/attendance-sync.ts"), /sessionId: session\.id/);
});
