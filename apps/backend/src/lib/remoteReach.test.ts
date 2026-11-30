import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { observedPostPeriodMin, remoteReachMs } from "./remoteReach.js";

const at = (...mins: number[]) =>
  mins.map((m) => new Date(Date.parse("2026-11-30T00:00:00Z") + m * 60_000));

describe("observedPostPeriodMin", () => {
  it("is null with fewer than 3 gaps", () => {
    assert.equal(observedPostPeriodMin([]), null);
    assert.equal(observedPostPeriodMin(at(0, 30, 60)), null);
  });

  it("snaps the median gap to 10/30/60", () => {
    assert.equal(observedPostPeriodMin(at(0, 10, 20, 30, 40, 50)), 10);
    assert.equal(observedPostPeriodMin(at(0, 30, 60, 90, 120, 150)), 30);
    assert.equal(observedPostPeriodMin(at(0, 60, 120, 180, 240)), 60);
  });

  it("tolerates jitter, order, an extra refresh post and one missed post", () => {
    // 30-min device (2.5.1, changed on the HMI): late post, one refresh at +95, one miss
    assert.equal(observedPostPeriodMin(at(150, 0, 31, 60, 95, 90)), 30);
  });

  it("30-min device gets a 35-min reach", () => {
    assert.equal(remoteReachMs(30), 35 * 60_000);
  });
});
