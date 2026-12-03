// What the "automations not configured" warning counts.
//
// With the site's WhatsApp tools hidden (wa-tools.ts), every WhatsApp message
// to registrants is sent by Mindbird's automatic messages, not by this site, so
// the site's own WhatsApp automations being empty is expected, not a gap. The
// warning said "7 automations not configured, nothing is being sent" while
// Mindbird was sending them (3 Dec). Email is still this site's job.

export const REQUIRED_WHATSAPP = ['unverified', 'verified', 'reminder_t3d', 'reminder_t1d', 'reminder_t1h'] as const;
export const REQUIRED_EMAIL = ['unverified', 'verified'] as const;

/** The WhatsApp automations this site must have: none while Mindbird sends them. */
export function requiredWhatsApp(siteSendsWhatsApp: boolean): readonly string[] {
  return siteSendsWhatsApp ? REQUIRED_WHATSAPP : [];
}

export const MINDBIRD_SENDS_WHATSAPP_NOTE = 'WhatsApp messages to registrants (confirmation, OTP nudge, reminders) are sent by Mindbird, so they are not counted here.';
