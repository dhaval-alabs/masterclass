// When to fetch a masterclass's Zoom attendance automatically.
//
// 90 minutes after the session ends: Zoom builds its participant report after
// the webinar closes, and the buffer leaves room for that. The end is the
// start time plus the session's duration, never the admin's End button, which
// has been pressed anywhere from hours to days later (W013 ran on 22 Nov and
// was ended on 25 Nov).
//
// Pure (no imports), so node --test can load it.

export const AUTO_SYNC_DELAY_MIN = 90;
/** Keep retrying for this long after it is due (Zoom's report can be late), then stop. */
export const AUTO_SYNC_WINDOW_HOURS = 12;
/** Every masterclass so far has been 90 minutes; used when the label can't be read. */
export const DEFAULT_DURATION_MIN = 90;
/** How an automatic run is named in the sync log. */
export const AUTO_RAN_BY = "automatic (90 min after the end)";

const MIN = 60_000;

/** "90 Min", "45 minutes", "2 hours", "1.5 hr", "1 hr 30 min" → minutes. */
export function durationMinutes(label: string | null | undefined): number {
  const s = (label ?? "").toLowerCase();
  const hours = /(\d+(?:\.\d+)?)\s*(?:h|hr|hrs|hour|hours)\b/.exec(s);
  const mins = /(\d+)\s*(?:m|min|mins|minute|minutes)\b/.exec(s);
  const total = (hours ? Math.round(parseFloat(hours[1]) * 60) : 0) + (mins ? parseInt(mins[1], 10) : 0);
  return total > 0 ? total : DEFAULT_DURATION_MIN;
}

type Timed = { datetimeUtc: string | null; durationLabel: string | null };

export function sessionEndsAt(s: Timed): number | null {
  const start = Date.parse(s.datetimeUtc ?? "");
  return Number.isFinite(start) ? start + durationMinutes(s.durationLabel) * MIN : null;
}

export function attendanceDueAt(s: Timed): number | null {
  const end = sessionEndsAt(s);
  return end === null ? null : end + AUTO_SYNC_DELAY_MIN * MIN;
}

export interface AutoSyncSession extends Timed {
  id: string;
  status: "upcoming" | "active" | "completed";
  archivedAt: string | null;
  archiveState: "running" | "done" | "failed" | null;
}

/**
 * Should the job fetch this session's attendance now?
 * `fetchedSinceEnd`: a run for this session (automatic or the button) got
 * attendees from Zoom after the session ended.
 */
export function autoSyncVerdict(s: AutoSyncSession, o: { now: number; fetchedSinceEnd: boolean }): { due: boolean; reason: string } {
  if (s.status === "upcoming") return { due: false, reason: "not run yet" };
  if (s.archivedAt || s.archiveState === "running" || s.archiveState === "done") return { due: false, reason: "moved to Mindbird" };
  const due = attendanceDueAt(s);
  if (due === null) return { due: false, reason: "no date" };
  if (o.now < due) return { due: false, reason: "not due yet" };
  if (o.now >= due + AUTO_SYNC_WINDOW_HOURS * 60 * MIN) return { due: false, reason: "past the retry window" };
  if (o.fetchedSinceEnd) return { due: false, reason: "already fetched" };
  return { due: true, reason: "due" };
}

/**
 * A Zoom report with nobody in it is not "everyone missed it": it is a report
 * that isn't ready (or the wrong webinar). Applying it would mark every
 * registrant a no-show and queue the no-show WhatsApp to all of them.
 */
export function reportProblem(attendeeCount: number): string | null {
  return attendeeCount === 0
    ? "Zoom's report for this webinar has no attendees yet. It can take a while after the webinar ends; nothing was changed, try again later."
    : null;
}
