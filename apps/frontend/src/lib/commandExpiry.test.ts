import test from "node:test";
import assert from "node:assert/strict";
import { commandDeadlineMs, commandTtlText } from "./commandExpiry.js";

test("commandDeadlineMs: server expiresAt + 30 s, or now + 15 min without it", () => {
  const now = Date.parse("2026-11-30T00:00:00Z");
  assert.equal(commandDeadlineMs("2026-11-30T00:35:00Z", now), now + 35 * 60_000 + 30_000);
  assert.equal(commandDeadlineMs(null, now), now + 15 * 60_000 + 30_000);
  assert.equal(commandDeadlineMs("garbage", now), now + 15 * 60_000 + 30_000);
});

test("commandTtlText: the server's ttl in minutes, 15분 when unknown", () => {
  assert.equal(commandTtlText("2026-11-30T00:00:00Z", "2026-11-30T00:35:00Z"), "35분");
  assert.equal(commandTtlText("2026-11-30T00:00:00Z", null), "15분");
  assert.equal(commandTtlText(undefined, "2026-11-30T00:35:00Z"), "15분");
});
