import assert from "node:assert/strict";
import { test } from "node:test";
import { COMM_LOST_AFTER_MS } from "../lib/commStatus.js";
import {
  classifyDevices,
  findStaleDevices,
  freshnessConfigFrom,
  planCommLostMails,
  staleAfterMsFor,
} from "./deviceFreshnessCheck.js";

test("freshness check stays on unless turned off", () => {
  assert.equal(freshnessConfigFrom({}).enabled, true);
  assert.equal(freshnessConfigFrom({ DEVICE_FRESHNESS_CHECK_ENABLED: "false" }).enabled, false);
  assert.equal(freshnessConfigFrom({ DEVICE_FRESHNESS_CHECK_ENABLED: "true" }).enabled, true);
});

test("defaults follow the on-screen comm-lost rule and a 7-day window", () => {
  const cfg = freshnessConfigFrom({});
  assert.equal(cfg.staleAfterMs, COMM_LOST_AFTER_MS);
  assert.equal(cfg.activeWindowMs, 7 * 86_400_000);
  assert.equal(freshnessConfigFrom({ DEVICE_STALE_AFTER_MINUTES: "90" }).staleAfterMs, 90 * 60_000);
  assert.equal(freshnessConfigFrom({ DEVICE_STALE_AFTER_MINUTES: "abc" }).staleAfterMs, COMM_LOST_AFTER_MS);
  assert.equal(freshnessConfigFrom({ DEVICE_FRESHNESS_ACTIVE_DAYS: "0" }).activeWindowMs, 7 * 86_400_000);
});

test("only devices past the threshold are stale", () => {
  const now = Date.parse("2026-10-26T00:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000);
  const report = findStaleDevices(
    [
      { installationId: "B", lastSeenAt: ago(31) },
      { installationId: "A", lastSeenAt: ago(30) },
      { installationId: "C", lastSeenAt: ago(9) },
      { installationId: "D", lastSeenAt: null },
    ],
    now,
    30 * 60_000,
  );
  assert.deepEqual(report, { active: 4, stale: 2, staleIds: ["A", "B"] });
});

test("the threshold follows each device's POST period (× 2 + 10 min)", () => {
  const now = Date.parse("2026-11-30T00:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000);
  const { report, hits } = classifyDevices(
    [
      { installationId: "p10", lastSeenAt: ago(31), postPeriodMin: 10 },
      { installationId: "p30-ok", lastSeenAt: ago(62), postPeriodMin: 30 },
      { installationId: "p30-lost", lastSeenAt: ago(71), postPeriodMin: 30 },
      { installationId: "p60-ok", lastSeenAt: ago(125), postPeriodMin: 60 },
      { installationId: "p60-lost", lastSeenAt: ago(131), postPeriodMin: 60 },
      { installationId: "unknown", lastSeenAt: ago(31), postPeriodMin: null },
    ],
    now,
    30 * 60_000,
  );
  assert.deepEqual(report.staleIds, ["p10", "p30-lost", "p60-lost", "unknown"]);
  const minutes = Object.fromEntries(hits.map((h) => [h.installationId, (h.staleAfterMs ?? 0) / 60_000]));
  assert.deepEqual(minutes, { p10: 30, "p30-lost": 70, "p60-lost": 130, unknown: 30 });
});

test("DEVICE_STALE_AFTER_MINUTES still wins when it is longer", () => {
  assert.equal(staleAfterMsFor(10, 45 * 60_000), 45 * 60_000);
  assert.equal(staleAfterMsFor(30, 45 * 60_000), 70 * 60_000);
});

test("comm lost mail includes devices already stale, once per gap", () => {
  const now = Date.parse("2026-10-26T00:00:00Z");
  const ago = (min: number) => new Date(now - min * 60_000);
  const oldGap = { installationId: "old", lastSeenAt: ago(180) };
  const freshGap = { installationId: "new", lastSeenAt: ago(35) };

  const first = planCommLostMails([oldGap, freshGap], { seeded: false, alerted: new Set() });
  assert.deepEqual(first.remember, []);
  assert.deepEqual(
    first.notify.map((hit) => hit.installationId),
    ["old", "new"],
  );

  const alerted = new Set(first.notify.map((hit) => hit.installationId));
  const again = planCommLostMails([oldGap, freshGap], { seeded: true, alerted });
  assert.deepEqual(again.notify, []);
  assert.deepEqual(again.remember, ["old", "new"]);

  const returned = planCommLostMails([oldGap], { seeded: true, alerted });
  assert.deepEqual(returned.remember, ["old"]);
  const droppedAgain = planCommLostMails([oldGap, freshGap], {
    seeded: true,
    alerted: new Set(returned.remember),
  });
  assert.deepEqual(droppedAgain.notify.map((hit) => hit.installationId), ["new"]);
});
