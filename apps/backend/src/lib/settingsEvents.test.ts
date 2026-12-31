import assert from "node:assert/strict";
import { test } from "node:test";
import {
  applyEvents,
  changeText,
  groupEvents,
  planEventSeq,
  planTelemetrySeq,
  settingsAlarmLine,
  ALARM_SOURCES,
  type SettingsEvent,
  type StoredSettings,
} from "./settingsEvents.js";

const ev = (seq: number, over: Partial<SettingsEvent> = {}): SettingsEvent => ({
  seq,
  agoSec: 0,
  source: "screen",
  group: "basic",
  mod: 0,
  key: "ccr",
  from: 0.95,
  to: 0.8,
  ...over,
});

test("planEventSeq: drops resent numbers, sorts, and finds a gap", () => {
  const plan = planEventSeq(10, [ev(14), ev(9), ev(10), ev(13), ev(14)]);
  assert.deepEqual(plan.fresh.map((e) => e.seq), [13, 14]);
  assert.deepEqual(plan.missed, { from: 11, to: 12 });
  assert.equal(plan.lastSeq, 14);
});

test("planEventSeq: no gap from a fresh start, nothing new keeps lastSeq", () => {
  assert.equal(planEventSeq(null, [ev(5)]).missed, null);
  assert.equal(planEventSeq(0, [ev(5)]).missed, null);
  assert.deepEqual(planEventSeq(7, [ev(6), ev(7)]), { fresh: [], missed: null, lastSeq: 7 });
  assert.equal(planEventSeq(7, [ev(8)]).missed, null);
});

test("planTelemetrySeq: first sight, counter restart, otherwise nothing", () => {
  assert.deepEqual(planTelemetrySeq(null, 42), { next: 0, reset: false });
  assert.deepEqual(planTelemetrySeq(42, 3), { next: 0, reset: true });
  assert.equal(planTelemetrySeq(42, 42), null);
  assert.equal(planTelemetrySeq(42, 45), null); // 아직 오지 않은 이벤트가 있음
});

test("groupEvents: same source+command close in time is one line", () => {
  const groups = groupEvents([
    ev(1, { source: "remote", commandId: "c1", agoSec: 30 }),
    ev(2, { source: "remote", commandId: "c1", agoSec: 28, key: "tpf" }),
    ev(3, { source: "screen", agoSec: 20 }),
    ev(4, { source: "screen", agoSec: 2 }),
  ]);
  assert.deepEqual(
    groups.map((g) => [g.source, g.commandId, g.events.map((e) => e.seq)]),
    [
      ["remote", "c1", [1, 2]],
      ["screen", null, [3]],
      ["screen", null, [4]],
    ],
  );
});

const stored = (): StoredSettings => ({
  moduleType: "v3v4",
  basic: [
    { mod: 0, ccr: 0.95, harmSwitch: true, moduleCapacity: 200 },
    { mod: 1, ccr: 0.95, harmSwitch: true },
  ],
  lte: { postPeriodMin: 10 },
  hmiPassword: "1234",
  harmonic: [
    {
      mod: 1,
      on: Array(13).fill(true),
      ord: Array(13).fill(5),
      amp: Array(13).fill(1),
      deg: Array(13).fill(0),
      kcmp: Array(13).fill(100),
    },
  ],
});

test("applyEvents: writes basic, lte and harmonic values into a copy", () => {
  const before = stored();
  const { next, changed } = applyEvents(before, [
    ev(1, { mod: 1, key: "ccr", to: 0.8 }),
    ev(2, { group: "lte", mod: null, key: "postPeriodMin", from: 10, to: 30 }),
    ev(3, { group: "harmonic", mod: 1, key: "en2", from: 1, to: 0 }),
    ev(4, { group: "harmonic", mod: 1, key: "amp13", from: 1, to: 0.5 }),
    ev(5, { group: "hmi", mod: null, key: "password", from: "1234", to: "0420" }),
  ]);
  assert.deepEqual(changed, { basic: true, lte: true, harmonic: true, hmi: true });
  assert.equal(next.hmiPassword, "0420");
  assert.equal(next.basic[1].ccr, 0.8);
  assert.deepEqual(next.lte, { postPeriodMin: 30 });
  assert.equal(next.harmonic?.[0].on[1], false);
  assert.equal(next.harmonic?.[0].amp[12], 0.5);
  assert.equal(before.basic[1].ccr, 0.95, "original untouched");
});

test("applyEvents: skips unknown modules, foreign or read-only keys and bad values", () => {
  const { changed, next } = applyEvents(stored(), [
    ev(1, { mod: 5, key: "ccr" }),
    ev(2, { key: "compMode", to: 1 }), // v5 전용
    ev(3, { key: "moduleCapacity", to: 1 }),
    ev(4, { group: "lte", mod: null, key: "postPeriodMin", to: 15 }),
    ev(5, { group: "harmonic", mod: 1, key: "ord1", to: 99 }),
    ev(6, { group: "harmonic", mod: 0, key: "ord1", to: 7 }),
    ev(7, { group: "hmi", mod: null, key: "password", to: "12345" }),
    ev(8, { group: "hmi", mod: null, key: "password", to: 1234 }),
  ]);
  assert.deepEqual(changed, { basic: false, lte: false, harmonic: false, hmi: false });
  assert.deepEqual(next, stored());
});

test("changeText", () => {
  assert.equal(changeText(ev(1, { mod: 1 })), "M2 ccr 0.95 → 0.8");
  assert.equal(
    changeText(ev(2, { group: "hmi", mod: null, key: "password", from: "1234", to: "0420" })),
    "HMI 비밀번호 변경",
  );
  assert.equal(
    changeText(ev(1, { group: "lte", mod: null, key: "postPeriodMin", from: null, to: 30 })),
    "postPeriodMin — → 30",
  );
});

test("alarm sources: remote and old-firmware outside changes alarm too, algo does not", () => {
  for (const src of ["screen", "module", "boot", "remote", "outside"]) assert.ok(ALARM_SOURCES.has(src), src);
  assert.equal(ALARM_SOURCES.has("algo"), false);
});

test("settingsAlarmLine names who made a remote change", () => {
  const change = { group: "basic" as const, mod: 0, key: "tpf", from: 0.95, to: 0.9 };
  assert.deepEqual(
    settingsAlarmLine({ source: "remote", actor: "hong", changes: [change] }, new Map([["hong", "홍길동"]])),
    {
      summary: "설정 변경 (관제 명령 · 홍길동 (hong))",
      headline: "설정 변경 (관제 명령 · 홍길동 (hong))",
      change: "M1 tpf 0.95 → 0.9",
    },
  );
  // 실명이 없으면 아이디만
  assert.equal(settingsAlarmLine({ source: "remote", actor: "kim", changes: [change] }).summary, "설정 변경 (관제 명령 · kim)");
  // 옛 펌웨어: 경로를 알 수 없는 변경, 4건부터는 "외 n건"
  const line = settingsAlarmLine({ source: "outside", actor: null, changes: [change, change, change, change] });
  assert.equal(line.summary, "설정 변경 (HMI 외부 변경 (옛 펌웨어: 경로 알 수 없음))");
  assert.match(line.change ?? "", / 외 1건$/);
});
