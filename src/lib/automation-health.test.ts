import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { requiredWhatsApp, REQUIRED_WHATSAPP } from './automation-health.ts';

test('with WhatsApp sent by Mindbird, no site WhatsApp automation is required', () => {
  assert.deepEqual(requiredWhatsApp(false), []);
  assert.deepEqual(requiredWhatsApp(true), REQUIRED_WHATSAPP);
});

test('the health check uses it, says so, and still counts the emails', () => {
  const route = readFileSync(new URL('../app/api/admin/automations/health/route.ts', import.meta.url), 'utf8');
  assert.match(route, /requiredWhatsApp\(showWhatsAppTools\(\)\)/);
  assert.match(route, /MINDBIRD_SENDS_WHATSAPP_NOTE/);
  assert.match(route, /REQUIRED_EMAIL/);
});
