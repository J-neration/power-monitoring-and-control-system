import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { observedPostPeriodMin, remoteReachMs } from "./remoteReach.js";

const at = (...mins: number[]) =>
  mins.map((m) => new Date(Date.parse("2026-11-30T00:00:00Z") + m * 60_000));

describe("observedPostPeriodMin", () => {
  it("is null without a gap", () => {
    assert.equal(observedPostPeriodMin([]), null);
    assert.equal(observedPostPeriodMin(at(0)), null);
  });

  it("uses the latest gap when there are fewer than 3", () => {
    assert.equal(observedPostPeriodMin(at(0, 10)), 10);
    assert.equal(observedPostPeriodMin(at(0, 30, 60)), 30);
  });

  it("snaps the median gap to 10/30/60", () => {
    assert.equal(observedPostPeriodMin(at(0, 10, 20, 30, 40, 50)), 10);
    assert.equal(observedPostPeriodMin(at(0, 30, 60, 90, 120, 150)), 30);
    assert.equal(observedPostPeriodMin(at(0, 60, 120, 180, 240)), 60);
  });

  it("tolerates jitter, order and one missed post", () => {
    assert.equal(observedPostPeriodMin(at(150, 0, 31, 60, 120, 90)), 30);
  });

  it("sees a 10 -> 30 change on the HMI right after the first 30-min gap", () => {
    // 2.5.1 does not report the period: 10-min posts, then one 30-min gap
    assert.equal(observedPostPeriodMin(at(0, 10, 20, 30, 40, 70)), 30);
  });

  it("an extra refresh post does not hide a 30-min period", () => {
    assert.equal(observedPostPeriodMin(at(0, 30, 60, 90, 120, 122)), 30);
  });

  it("ignores the gap while the device was off (turned on after a long time)", () => {
    // 10-min device, off for 3 days, then one post: the only gap is the outage
    assert.equal(observedPostPeriodMin(at(0, 10, 20, 30, 40, 4360)), 10);
    assert.equal(observedPostPeriodMin(at(0, 4320)), null);
    assert.equal(observedPostPeriodMin(at(0, 4320, 4330)), 10);
  });

  it("still sees a 60-min device, even late or after an outage", () => {
    assert.equal(observedPostPeriodMin(at(0, 60, 130, 190, 250)), 60);
    assert.equal(observedPostPeriodMin(at(0, 60, 120, 1500, 1560)), 60);
  });

  it("30-min device gets a 35-min reach", () => {
    assert.equal(remoteReachMs(30), 35 * 60_000);
  });
});
