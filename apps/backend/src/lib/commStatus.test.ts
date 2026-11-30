import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { COMM_LOST_AFTER_MS, commLostAfterMs, isCommLost, isDeviceCommLost } from "./commStatus.js";

describe("isCommLost", () => {
  const now = Date.parse("2026-08-21T00:30:00Z");

  it("is false when lastSeenAt is null (never received)", () => {
    assert.equal(isCommLost(null, now), false);
    assert.equal(isCommLost(undefined, now), false);
  });

  it("is false within the 30-minute window", () => {
    assert.equal(isCommLost(new Date(now - 10 * 60 * 1000), now), false);
    assert.equal(isCommLost(new Date(now - COMM_LOST_AFTER_MS + 1), now), false);
  });

  it("is true after 30 minutes without telemetry", () => {
    assert.equal(isCommLost(new Date(now - COMM_LOST_AFTER_MS), now), true);
    assert.equal(isCommLost(new Date(now - 15 * 60 * 60 * 1000).toISOString(), now), true);
  });
});

describe("comm-lost threshold follows the device POST period", () => {
  const now = Date.parse("2026-11-30T01:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000);

  it("is 2 periods + 10 min: 10 → 30 min, 30 → 70 min, 60 → 130 min", () => {
    assert.equal(commLostAfterMs(10), 30 * 60_000);
    assert.equal(commLostAfterMs(30), 70 * 60_000);
    assert.equal(commLostAfterMs(60), 130 * 60_000);
  });

  it("falls back to the 10-minute period when unknown or invalid", () => {
    for (const p of [undefined, null, 0, 20, 45, -10]) {
      assert.equal(commLostAfterMs(p), COMM_LOST_AFTER_MS);
    }
  });

  it("a 30-minute device survives one failed POST, not two", () => {
    assert.equal(isCommLost(ago(35), now, 30), false);
    assert.equal(isCommLost(ago(62), now, 30), false); // one POST missed
    assert.equal(isCommLost(ago(70), now, 30), true);
  });

  it("a 60-minute device survives one failed POST, not two", () => {
    assert.equal(isCommLost(ago(65), now, 60), false);
    assert.equal(isCommLost(ago(125), now, 60), false); // one POST missed
    assert.equal(isCommLost(ago(130), now, 60), true);
  });

  it("isDeviceCommLost reads lastSeenAt and postPeriodMin from the device", () => {
    assert.equal(isDeviceCommLost({ lastSeenAt: ago(40), postPeriodMin: 30 }, now), false);
    assert.equal(isDeviceCommLost({ lastSeenAt: ago(40) }, now), true);
    assert.equal(isDeviceCommLost(null, now), false);
  });
});
