// OTP codes stopped arriving on 9 Dec 2026: the default service address,
// waba.analytixlabs.co.in, serves an old build of the portal that can no
// longer send. The service now lives at app.mindbird.ai, so that is the
// default; OTP_API_BASE_URL can still point elsewhere. The key is never
// written in the code: it comes from OTP_API_SECRET (an OTP key created on
// Mindbird's OTP screen works there too).
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const src = readFileSync(`${process.cwd()}/src/lib/otpService.ts`, "utf8");
const example = readFileSync(`${process.cwd()}/.env.example`, "utf8");

test("the default OTP address is the live Mindbird portal, not the old one", () => {
  assert.match(src, /process\.env\.OTP_API_BASE_URL \|\| 'https:\/\/app\.mindbird\.ai'/);
  assert.doesNotMatch(src, /waba\.analytixlabs\.co\.in'/);
  assert.match(example, /^OTP_API_BASE_URL=https:\/\/app\.mindbird\.ai/m);
});

test("the key is read from the environment, never written in the code", () => {
  assert.match(src, /process\.env\.OTP_API_SECRET/);
  assert.doesNotMatch(src, /mb_live_[A-Za-z0-9_-]{8,}/);
  assert.doesNotMatch(src, /['"][0-9a-f]{40,}['"]/);
});
