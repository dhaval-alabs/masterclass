// The site's own WhatsApp campaign tools are hidden, not removed: campaigns run
// from Mindbird. One switch brings them back (NEXT_PUBLIC_SHOW_WHATSAPP_TOOLS=on).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync, existsSync } from "node:fs";
import { showWhatsAppTools } from "./wa-tools.ts";

const read = (p: string) => readFileSync(`${process.cwd()}/${p}`, "utf8");

test("hidden unless the switch is exactly on", () => {
  assert.equal(showWhatsAppTools(undefined), false);
  assert.equal(showWhatsAppTools(""), false);
  assert.equal(showWhatsAppTools("true"), false);
  assert.equal(showWhatsAppTools("on"), true);
});

test("the WhatsApp tab leaves the menu and cannot be opened, but its code stays", () => {
  const page = read("src/app/admin/page.tsx");
  assert.match(page, /NAV_ITEMS\.filter\(t => t\.key !== 'whatsapp' \|\| WA_TOOLS\)/);
  assert.match(page, /\{activeTab === "whatsapp" && WA_TOOLS && <WhatsAppTab \/>\}/);
  assert.ok(existsSync(`${process.cwd()}/src/app/admin/WhatsAppTab.tsx`));
});

test("Broadcast offers email only and says where WhatsApp campaigns run", () => {
  const b = read("src/app/admin/BroadcastTab.tsx");
  assert.match(b, /useState<Channel>\(WA_TOOLS \? "whatsapp" : "email"\)/);
  assert.match(b, /\{WA_TOOLS && <ChannelButton value="whatsapp"/);
  assert.match(b, /WhatsApp campaigns run from Mindbird/);
  assert.match(b, /\{WA_TOOLS && \(\s*<div className="pt-2 border-t border-slate-200 mt-2">\s*<WhatsAppAutomationsPanel \/>/);
});

test("registration OTP, creatives and the Mindbird sync are not touched", () => {
  assert.doesNotMatch(read("src/lib/otpService.ts"), /showWhatsAppTools|WA_TOOLS/);
  assert.doesNotMatch(read("src/app/admin/SessionsTab.tsx"), /WA_TOOLS/);
});
