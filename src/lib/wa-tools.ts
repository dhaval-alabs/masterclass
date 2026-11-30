// The site's own WhatsApp campaign tools (the WhatsApp tab, and WhatsApp in
// Broadcast) are hidden, not removed: every WhatsApp campaign runs from
// Mindbird, so there is one place to run them. Set
// NEXT_PUBLIC_SHOW_WHATSAPP_TOOLS=on in Vercel to bring them back. Registration
// OTP, session creatives and the Mindbird sync do not depend on this.

export function showWhatsAppTools(flag: string | undefined = process.env.NEXT_PUBLIC_SHOW_WHATSAPP_TOOLS): boolean {
  return flag === "on";
}

/** Read once at build time (NEXT_PUBLIC_ is inlined into the browser bundle). */
export const WA_TOOLS = showWhatsAppTools(process.env.NEXT_PUBLIC_SHOW_WHATSAPP_TOOLS);
