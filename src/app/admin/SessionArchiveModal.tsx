"use client";

// "Move to Mindbird" for one finished session (src/lib/archive.ts). Opens with
// a dry run: how many registrations, what they hold, and whether Mindbird
// answers. Nothing moves until the admin presses the button.

import { useEffect, useState } from "react";
import { Loader2, X, Check, AlertTriangle } from "lucide-react";

export interface ArchiveSummaryView { total: number; verified: number; unverified: number; attended: number; hot: number; warm: number; cold: number; junk: number; uniqueEmails: number; consented: number }
interface ArchiveResultView {
  ok: boolean; dryRun: boolean; sessionCode: string; rows: number; summary: ArchiveSummaryView | null;
  missingContacts: number; clickIdsKept: number; deleted: number; mindbirdHolds: number | null; error?: string;
}

const n = (v: number) => v.toLocaleString("en-IN");

async function call(id: string, dryRun: boolean): Promise<ArchiveResultView> {
  const res = await fetch(`/api/admin/sessions/${id}/archive`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ dryRun }) });
  const body = await res.json().catch(() => null);
  if (body && typeof body.ok === "boolean") return body as ArchiveResultView;
  return { ok: false, dryRun, sessionCode: "", rows: 0, summary: null, missingContacts: 0, clickIdsKept: 0, deleted: 0, mindbirdHolds: null, error: `HTTP ${res.status}` };
}

export default function SessionArchiveModal({ session, onClose }: { session: { id: string; code: string; title: string }; onClose: (moved: boolean) => void }) {
  const [preview, setPreview] = useState<ArchiveResultView | null>(null);
  const [result, setResult] = useState<ArchiveResultView | null>(null);
  const [moving, setMoving] = useState(false);

  useEffect(() => { void call(session.id, true).then(setPreview); }, [session.id]);

  async function move() {
    if (!preview?.ok) return;
    if (!confirm(`Move ${n(preview.rows)} registrations of ${session.code} to Mindbird?\n\nEach one is copied and checked against Mindbird's copy before anything is removed from this site. If any check fails, nothing is removed.`)) return;
    setMoving(true);
    setResult(await call(session.id, false));
    setMoving(false);
  }

  const s = (result ?? preview)?.summary;
  return (
    <div className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4">
      <div className="bg-white rounded-2xl shadow-2xl max-w-lg w-full overflow-hidden">
        <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between">
          <h3 className="font-bold text-[#003368]">Move {session.code} to Mindbird</h3>
          <button onClick={() => onClose(!!result?.ok)} className="text-slate-400 hover:text-slate-600" aria-label="Close"><X className="w-5 h-5" /></button>
        </div>
        <div className="px-6 py-5 space-y-4 text-sm text-slate-700">
          {!preview && <div className="flex items-center gap-2 text-slate-500"><Loader2 className="w-4 h-4 animate-spin" /> Checking {session.code} and Mindbird…</div>}

          {preview && !preview.ok && !result && (
            <div className="bg-amber-50 border border-amber-200 text-amber-800 rounded-lg p-3 flex gap-2"><AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" /> {preview.error}</div>
          )}

          {s && (
            <div className="grid grid-cols-2 gap-x-6 gap-y-1">
              <span className="text-slate-500">Registrations</span><span className="font-semibold">{n(s.total)}</span>
              <span className="text-slate-500">Verified / not verified</span><span>{n(s.verified)} / {n(s.unverified)}</span>
              <span className="text-slate-500">Attended</span><span>{n(s.attended)}</span>
              <span className="text-slate-500">Hot / warm / cold / junk</span><span>{n(s.hot)} / {n(s.warm)} / {n(s.cold)} / {n(s.junk)}</span>
              <span className="text-slate-500">Different emails</span><span>{n(s.uniqueEmails)}</span>
              <span className="text-slate-500">Ticked WhatsApp consent</span><span>{n(s.consented)}</span>
            </div>
          )}

          {preview?.ok && !result && (
            <ul className="text-xs text-slate-500 list-disc pl-5 space-y-1">
              <li>Every registration goes to Mindbird whole (including the AI chat, consent wording and attendance), kept with the person.</li>
              <li>Mindbird confirms each one; only then are they removed from this site. The numbers above stay on the Sessions list.</li>
              <li>{n(preview.clickIdsKept)} Meta click id(s) under 90 days old stay here, so later conversions still match the ad.</li>
              {preview.mindbirdHolds ? <li>Mindbird already holds {n(preview.mindbirdHolds)} record(s) for {session.code} from an earlier try; they are replaced, not doubled.</li> : null}
            </ul>
          )}

          {result && (result.ok ? (
            <div className="bg-[#00DF83]/10 border border-[#00DF83]/40 text-[#00573A] rounded-lg p-3 flex gap-2">
              <Check className="w-4 h-4 shrink-0 mt-0.5" />
              <span>Moved {n(result.deleted)} registrations to Mindbird and removed them from this site.{result.missingContacts ? ` ${n(result.missingContacts)} had no usable phone number: their records are kept in Mindbird without a contact.` : ""}</span>
            </div>
          ) : (
            <div className="bg-red-50 border border-red-200 text-red-700 rounded-lg p-3">
              Stopped: {result.error}{result.deleted ? "" : " Nothing was removed from this site."}
            </div>
          ))}
        </div>
        <div className="px-6 py-4 border-t border-slate-200 flex justify-end gap-2">
          <button onClick={() => onClose(!!result?.ok)} className="text-sm font-semibold text-slate-500 px-4 py-2 rounded-lg hover:bg-slate-100">{result ? "Close" : "Cancel"}</button>
          {!result?.ok && (
            <button onClick={move} disabled={!preview?.ok || moving}
              className="text-sm bg-[#003368] hover:bg-[#002244] text-white font-semibold py-2 px-4 rounded-lg flex items-center gap-2 disabled:opacity-40">
              {moving && <Loader2 className="w-4 h-4 animate-spin" />} {result ? "Try again" : `Move ${preview ? n(preview.rows) : ""} registrations`}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
