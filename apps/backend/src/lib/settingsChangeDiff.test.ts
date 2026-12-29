import assert from "node:assert/strict";
import { test } from "node:test";
import {
  attributeChanges,
  diffSettings,
  type SentSetCommand,
  type SettingsSide,
} from "./settingsChangeDiff.js";

const slots = <T>(v: T): T[] => Array.from({ length: 13 }, () => v);

const side = (over: Partial<SettingsSide> = {}): SettingsSide => ({
  moduleType: "v3v4",
  numOfMods: 2,
  basic: [
    { mod: 0, ccr: 0.95, tpf: 1, harmSwitch: true, moduleCapacity: 200 },
    { mod: 1, ccr: 0.95, tpf: 1, harmSwitch: true, moduleCapacity: 200 },
  ],
  lte: { postPeriodMin: 10 },
  harmonic: null,
  ...over,
});

test("diffSettings: no change gives nothing (tiny float noise ignored)", () => {
  const next = side();
  next.basic[0] = { ...next.basic[0], ccr: 0.95 + 1e-9 };
  assert.deepEqual(diffSettings(side(), next), []);
});

test("diffSettings: basic, lte and numOfMods changes; capacity is not a setting", () => {
  const next = side({
    numOfMods: 3,
    lte: { postPeriodMin: 30 },
    basic: [
      { mod: 0, ccr: 0.8, tpf: 1, harmSwitch: true, moduleCapacity: 150 },
      { mod: 1, ccr: 0.95, tpf: 1, harmSwitch: false, moduleCapacity: 200 },
      { mod: 2, ccr: 0.9, tpf: 1, harmSwitch: true },
    ],
  });
  assert.deepEqual(diffSettings(side(), next), [
    { group: "basic", mod: null, key: "numOfMods", from: 2, to: 3 },
    { group: "basic", mod: 0, key: "ccr", from: 0.95, to: 0.8 },
    { group: "basic", mod: 1, key: "harmSwitch", from: true, to: false },
    { group: "lte", mod: null, key: "postPeriodMin", from: 10, to: 30 },
  ]);
});

test("diffSettings: missing lte / harmonic in the new snapshot is not a change", () => {
  const prev = side({
    harmonic: [{ mod: 0, on: slots(true), ord: slots(5), amp: slots(1), deg: slots(0), kcmp: slots(100) }],
  });
  assert.deepEqual(diffSettings(prev, side({ lte: null, harmonic: null })), []);
});

test("diffSettings: harmonic slots use setHarmonic field names (1-based)", () => {
  const row = { mod: 1, on: slots(true), ord: slots(5), amp: slots(1), deg: slots(0), kcmp: slots(100) };
  const changed = { ...row, on: [...row.on], ord: [...row.ord] };
  changed.on[0] = false;
  changed.ord[12] = 7;
  assert.deepEqual(diffSettings(side({ harmonic: [row] }), side({ harmonic: [changed] })), [
    { group: "harmonic", mod: 1, key: "en1", from: 1, to: 0 },
    { group: "harmonic", mod: 1, key: "ord13", from: 5, to: 7 },
  ]);
});

test("diffSettings: moduleType change is one line only", () => {
  assert.deepEqual(diffSettings(side(), side({ moduleType: "v5", basic: [] })), [
    { group: "basic", mod: null, key: "moduleType", from: "v3v4", to: "v5" },
  ]);
});

const cmd = (over: Partial<SentSetCommand>): SentSetCommand => ({
  id: "c1",
  power: "setBasic",
  module: 0,
  requestedBy: "admin",
  fields: {},
  sentAt: new Date("2026-12-24T01:00:00Z"),
  ...over,
});

test("attributeChanges: admin command explains its own module+key, the rest is outside", () => {
  const changes = diffSettings(
    side(),
    side({
      basic: [
        { mod: 0, ccr: 0.8, tpf: 1, harmSwitch: true },
        { mod: 1, ccr: 0.7, tpf: 1, harmSwitch: true },
      ],
    }),
  );
  const res = attributeChanges(changes, [cmd({ fields: { ccr: 0.8 } })]);
  assert.deepEqual(res, [
    {
      commandId: "c1",
      actor: "admin",
      changes: [{ group: "basic", mod: 0, key: "ccr", from: 0.95, to: 0.8 }],
    },
    {
      commandId: null,
      actor: null,
      changes: [{ group: "basic", mod: 1, key: "ccr", from: 0.95, to: 0.7 }],
    },
  ]);
});

test("attributeChanges: the latest matching command wins; lte and harmonic reset match", () => {
  const changes = [
    { group: "basic" as const, mod: 0, key: "tpf", from: 1, to: 2 },
    { group: "lte" as const, mod: null, key: "postPeriodMin", from: 10, to: 60 },
    { group: "harmonic" as const, mod: 1, key: "amp3", from: 1, to: 0.5 },
  ];
  const res = attributeChanges(changes, [
    cmd({ id: "old", requestedBy: "kim", fields: { tpf: 2 }, sentAt: new Date("2026-12-24T00:00:00Z") }),
    cmd({ id: "new", requestedBy: "lee", fields: { tpf: 2 } }),
    cmd({ id: "lte", power: "setLte", requestedBy: "park", fields: { postPeriodMin: 60 } }),
    cmd({ id: "harm", power: "setHarmonic", module: 1, requestedBy: "choi", fields: { reset: 1 } }),
  ]);
  assert.deepEqual(
    res.map((g) => [g.commandId, g.actor, g.changes.map((c) => c.key)]),
    [
      ["new", "lee", ["tpf"]],
      ["lte", "park", ["postPeriodMin"]],
      ["harm", "choi", ["amp3"]],
    ],
  );
});

test("attributeChanges: a command for another module does not explain the change", () => {
  const changes = [{ group: "basic" as const, mod: 1, key: "ccr", from: 0.9, to: 0.8 }];
  const res = attributeChanges(changes, [cmd({ module: 0, fields: { ccr: 0.8 } })]);
  assert.deepEqual(res, [{ commandId: null, actor: null, changes }]);
});
