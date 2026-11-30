// Moving a finished masterclass's registrations to Mindbird, then off this site.
//
// Why: the site's database and functions should only carry the live round.
// Mindbird keeps every registration as a full record with the person
// (Mindbird's wa_contact_records, PUT /api/records), so nothing is lost.
// Design: docs/superpowers/specs/2026-11-30-masterclass-archive-to-mindbird-design.md
//
// Nothing is deleted until every row is confirmed:
//   1. each record is sent, and Mindbird answers with the SHA-256 of what it
//      stored, read back from its database; every one must equal ours;
//   2. people Mindbird has no contact for are added (no automations) and their
//      records sent again so they link;
//   3. Mindbird's count for the round must cover ours;
//   4. the rows are read again: one that changed while moving stops the run;
//   5. Meta click ids under 90 days old are kept on the site (later
//      conversions still match), then the confirmed rows are deleted.
// Any failure before step 5 deletes nothing, and a rerun is safe (Mindbird
// replaces by registration id). One run per session at a time (claim).
//
// No "@/" imports so `node --test` can load it; the routes pass the real steps in.

import { createHash } from "node:crypto";

export const ARCHIVE_SOURCE = "masterclass";
const DAY = 864e5;
/** Days after the session before it may move: attendance and follow-ups are done. */
export const WAIT_DAYS = 14;
/** If Zoom attendance was never synced, it may still move after this many days. */
export const FALLBACK_DAYS = 30;
/** Meta click ids older than this are no longer useful for matching. */
export const CLICK_ID_DAYS = 90;
/** Records per call to Mindbird: a long AI chat per row must stay under the request size limit. */
const SEND_CHUNK = 50;
const DELETE_CHUNK = 200;

export type RegRow = Record<string, unknown> & { id: string };
export interface ArchiveSession {
  id: string; code: string; title: string; status: string; datetimeUtc: string | null; archivedAt: string | null;
  /** What the session held, saved by an earlier run before it deleted anything (never replaced). */
  savedSummary: ArchiveSummary | null;
}
export interface ArchiveSummary { total: number; verified: number; unverified: number; attended: number; hot: number; warm: number; cold: number; junk: number; uniqueEmails: number; consented: number }
export interface RecordOut { externalId: string; phone: string; occurredAt: string | null; data: Record<string, unknown> }
export interface RecordBatch { source: string; round: string; roundLabel: string; records: RecordOut[] }
export interface ClickIdRow { email: string; phone: string; fbc: string | null; fbp: string | null; fbclid: string | null; created_at: string }

export interface ArchiveDeps {
  /** Atomically mark the session as being moved; false when a move of it is already running. */
  claim: (sessionId: string) => Promise<boolean>;
  release: (sessionId: string, outcome: { ok: true; count: number; summary: ArchiveSummary } | { ok: false; error: string }) => Promise<void>;
  readRows: (sessionId: string) => Promise<RegRow[]>;
  putRecords: (batch: RecordBatch) => Promise<{ ok: true; records: { externalId: string; sha256: string; contactFound: boolean }[] } | { ok: false; error: string }>;
  remoteCount: (round: string) => Promise<{ ok: true; count: number } | { ok: false; error: string }>;
  /** Add these people to Mindbird as contacts, without automations. */
  pushContacts: (rows: RegRow[]) => Promise<{ ok: boolean; error?: string }>;
  saveClickIds: (rows: ClickIdRow[]) => Promise<void>;
  /** Keep what the session held on its row, before the first delete. */
  saveSummary: (sessionId: string, summary: ArchiveSummary) => Promise<void>;
  /** Delete exactly these ids of this session; returns how many went. */
  deleteRows: (sessionId: string, ids: string[]) => Promise<number>;
  localCount: (sessionId: string) => Promise<number>;
}

export interface ArchiveResult {
  ok: boolean;
  dryRun: boolean;
  sessionCode: string;
  rows: number;
  summary: ArchiveSummary | null;
  /** People whose record is stored but who have no Mindbird contact (no usable phone). */
  missingContacts: number;
  clickIdsKept: number;
  deleted: number;
  /** Records Mindbird already holds for this round (dry run: before the move). */
  mindbirdHolds: number | null;
  error?: string;
}

// ── The hash Mindbird computes too (its contactrecords.ts; pinned in both test files) ──

export function stableJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(stableJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o).sort().filter(k => o[k] !== undefined).map(k => `${JSON.stringify(k)}:${stableJson(o[k])}`).join(",")}}`;
}

export function recordHash(data: unknown): string {
  return createHash("sha256").update(stableJson(data), "utf8").digest("hex");
}

// ── Pure parts ───────────────────────────────────────────────────────────────

/** The phone as Mindbird keys contacts (mindbird.ts toMindbirdPhone). */
function mindbirdPhone(raw: unknown): string {
  const d = String(raw ?? "").replace(/\D/g, "");
  if (d.length === 10) return `91${d}`;
  if (d.length === 11 && d.startsWith("0")) return `91${d.slice(1)}`;
  return d;
}

const fmtDate = (t: number) => new Date(t).toLocaleDateString("en-IN", { timeZone: "Asia/Kolkata", day: "numeric", month: "short", year: "numeric" });

export function archiveVerdict(s: ArchiveSession, o: { now: number; attendanceSynced: boolean }): { eligible: boolean; reason?: string } {
  if (s.archivedAt) return { eligible: false, reason: "Already moved to Mindbird." };
  if (s.status !== "completed") return { eligible: false, reason: "Only a finished masterclass can be moved." };
  const start = s.datetimeUtc ? Date.parse(s.datetimeUtc) : NaN;
  if (!Number.isFinite(start)) return { eligible: false, reason: "This masterclass has no date." };
  if (o.now < start + WAIT_DAYS * DAY) return { eligible: false, reason: `Can be moved from ${fmtDate(start + WAIT_DAYS * DAY)}, ${WAIT_DAYS} days after it ran.` };
  if (!o.attendanceSynced && o.now < start + FALLBACK_DAYS * DAY) {
    return { eligible: false, reason: `Zoom attendance hasn't been synced yet. Sync it, or it can be moved from ${fmtDate(start + FALLBACK_DAYS * DAY)}.` };
  }
  return { eligible: true };
}

export function recordFor(row: RegRow, s: Pick<ArchiveSession, "id" | "code" | "title">): RecordOut {
  const created = typeof row.created_at === "string" && Number.isFinite(Date.parse(row.created_at)) ? row.created_at : null;
  // The session id in front: a registration id freed by a delete and reused
  // later can never replace an older session's record in Mindbird.
  return { externalId: `${s.id}:${row.id}`, phone: mindbirdPhone(row.phone), occurredAt: created, data: { ...row, session_code: s.code, session_title: s.title } };
}

export function summarise(rows: RegRow[]): ArchiveSummary {
  const n = (f: (r: RegRow) => boolean) => rows.filter(f).length;
  return {
    total: rows.length,
    verified: n(r => r.status === "Verified"),
    unverified: n(r => r.status === "Unverified"),
    attended: n(r => r.attended === true),
    hot: n(r => r.lead_score === "hot"), warm: n(r => r.lead_score === "warm"), cold: n(r => r.lead_score === "cold"), junk: n(r => r.lead_score === "junk"),
    uniqueEmails: new Set(rows.map(r => String(r.email ?? "").trim().toLowerCase()).filter(Boolean)).size,
    consented: n(r => r.wa_consent === true),
  };
}

const textOrNull = (v: unknown) => (typeof v === "string" && v.trim() ? v : null);

export function clickIdRow(row: RegRow, now: number): ClickIdRow | null {
  const fbc = textOrNull(row.fbc), fbclid = textOrNull(row.fbclid);
  if (!fbc && !fbclid) return null;
  const at = typeof row.created_at === "string" ? Date.parse(row.created_at) : NaN;
  if (!Number.isFinite(at) || now - at > CLICK_ID_DAYS * DAY) return null;
  return {
    email: String(row.email ?? "").trim().toLowerCase(),
    phone: String(row.phone ?? "").replace(/\D/g, ""),
    fbc, fbp: textOrNull(row.fbp), fbclid, created_at: row.created_at as string,
  };
}

// ── The run ──────────────────────────────────────────────────────────────────

/** Send records in chunks and check each answer; returns the ids with no Mindbird contact. */
async function sendAndConfirm(deps: ArchiveDeps, s: ArchiveSession, rows: RegRow[]): Promise<{ ok: true; noContact: string[] } | { ok: false; error: string }> {
  const noContact: string[] = [];
  for (let i = 0; i < rows.length; i += SEND_CHUNK) {
    const chunk = rows.slice(i, i + SEND_CHUNK);
    const records = chunk.map(r => recordFor(r, s));
    const res = await deps.putRecords({ source: ARCHIVE_SOURCE, round: s.id, roundLabel: s.code, records });
    if (!res.ok) return { ok: false, error: `Mindbird refused the records: ${res.error}` };
    const answer = new Map(res.records.map(r => [r.externalId, r]));
    for (const [j, rec] of records.entries()) {
      const got = answer.get(rec.externalId);
      if (!got) return { ok: false, error: `Mindbird did not confirm registration ${chunk[j].id}.` };
      if (got.sha256 !== recordHash(rec.data)) return { ok: false, error: `Registration ${chunk[j].id} as stored in Mindbird did not match the site's copy.` };
      if (!got.contactFound) noContact.push(chunk[j].id);
    }
  }
  return { ok: true, noContact };
}

export async function archiveSession(
  deps: ArchiveDeps,
  s: ArchiveSession,
  o: { dryRun?: boolean; now?: number; attendanceSynced: boolean },
): Promise<ArchiveResult> {
  const now = o.now ?? Date.now();
  const dryRun = !!o.dryRun;
  const base: ArchiveResult = { ok: false, dryRun, sessionCode: s.code, rows: 0, summary: null, missingContacts: 0, clickIdsKept: 0, deleted: 0, mindbirdHolds: null };
  const verdict = archiveVerdict(s, { now, attendanceSynced: o.attendanceSynced });
  if (!verdict.eligible) return { ...base, error: verdict.reason };

  if (dryRun) {
    const rows = await deps.readRows(s.id);
    const held = await deps.remoteCount(s.id);
    if (!held.ok) return { ...base, rows: rows.length, summary: summarise(rows), error: `Mindbird could not be reached: ${held.error}` };
    const clickIds = rows.map(r => clickIdRow(r, now)).filter(Boolean).length;
    return { ...base, ok: true, rows: rows.length, summary: summarise(rows), clickIdsKept: clickIds, mindbirdHolds: held.count };
  }

  if (!(await deps.claim(s.id))) return { ...base, error: "This masterclass is already being moved." };
  const fail = async (error: string, extra: Partial<ArchiveResult> = {}): Promise<ArchiveResult> => {
    await deps.release(s.id, { ok: false, error }).catch(() => undefined);
    return { ...base, ...extra, error };
  };
  try {
    const rows = await deps.readRows(s.id);
    // A rerun after a partial delete sees only what is left: the numbers saved
    // by the first run are the session's, and are never replaced.
    const summary = s.savedSummary ?? summarise(rows);
    const sent = await sendAndConfirm(deps, s, rows);
    if (!sent.ok) return await fail(sent.error, { rows: rows.length, summary });

    let missing = sent.noContact;
    if (missing.length) {
      const byId = new Map(rows.map(r => [r.id, r]));
      const pushed = await deps.pushContacts(missing.map(id => byId.get(id)!));
      if (!pushed.ok) return await fail(`Mindbird did not add the missing contacts: ${pushed.error ?? "unknown error"}`, { rows: rows.length, summary });
      const again = await sendAndConfirm(deps, s, missing.map(id => byId.get(id)!));
      if (!again.ok) return await fail(again.error, { rows: rows.length, summary });
      missing = again.noContact;
    }

    const held = await deps.remoteCount(s.id);
    if (!held.ok) return await fail(`Mindbird could not confirm the count: ${held.error}`, { rows: rows.length, summary });
    if (held.count < rows.length) return await fail(`Mindbird holds ${held.count} records for ${s.code}, the site has ${rows.length}.`, { rows: rows.length, summary });

    // Nothing may have changed since it was sent.
    const sentHash = new Map(rows.map(r => [r.id, recordHash(recordFor(r, s).data)]));
    const now2 = await deps.readRows(s.id);
    const changed = now2.filter(r => sentHash.get(r.id) !== recordHash(recordFor(r, s).data));
    if (changed.length) return await fail(`${changed.length} registration(s) changed while moving. Nothing was deleted; run it again.`, { rows: rows.length, summary });

    const clickIds = rows.map(r => clickIdRow(r, now)).filter((c): c is ClickIdRow => !!c);
    if (clickIds.length) await deps.saveClickIds(clickIds);

    if (!s.savedSummary) await deps.saveSummary(s.id, summary);

    const ids = rows.map(r => r.id);
    let deleted = 0;
    for (let i = 0; i < ids.length; i += DELETE_CHUNK) deleted += await deps.deleteRows(s.id, ids.slice(i, i + DELETE_CHUNK));
    const left = await deps.localCount(s.id);
    if (left > 0) return await fail(`${left} registration(s) are still on the site after the move. They are safe in Mindbird; run it again.`, { rows: rows.length, summary, deleted, clickIdsKept: clickIds.length });

    await deps.release(s.id, { ok: true, count: summary.total, summary });
    return { ...base, ok: true, rows: rows.length, summary, missingContacts: missing.length, clickIdsKept: clickIds.length, deleted, mindbirdHolds: held.count };
  } catch (err) {
    return await fail(err instanceof Error ? err.message : String(err));
  }
}
