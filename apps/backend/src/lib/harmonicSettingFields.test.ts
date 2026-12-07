import assert from "node:assert/strict";
import { test } from "node:test";
import {
  HARMONIC_MAX_FIELDS,
  parseHarmonicFieldKey,
  sanitizeHarmonicFields,
} from "./harmonicSettingFields.js";

test("parseHarmonicFieldKey: 1-based slots 1..13 only", () => {
  assert.deepEqual(parseHarmonicFieldKey("amp1"), { kind: "amp", slot: 1 });
  assert.deepEqual(parseHarmonicFieldKey("kcmp13"), { kind: "kcmp", slot: 13 });
  for (const key of ["amp0", "amp14", "amp01", "ampl", "AMP1", "k0", "reset", "en"]) {
    assert.equal(parseHarmonicFieldKey(key), null, key);
  }
});

test("sanitizeHarmonicFields: accepts a partial change within range", () => {
  const res = sanitizeHarmonicFields({
    en1: 1,
    en13: false,
    ord2: 50,
    amp3: 1.5,
    deg4: -180,
    deg5: 12.34,
    kcmp6: 65535,
  });
  assert.deepEqual(res, {
    ok: true,
    fields: { en1: 1, en13: 0, ord2: 50, amp3: 1.5, deg4: -180, deg5: 12.34, kcmp6: 65535 },
  });
});

test("sanitizeHarmonicFields: refuses out-of-range, non-integer and unknown keys", () => {
  const bad: Record<string, unknown>[] = [
    { en1: 2 },
    { ord1: 1 },
    { ord1: 51 },
    { ord1: 3.5 },
    { amp1: 1.51 },
    { amp1: -0.01 },
    { amp1: "0.5" },
    { deg1: 180.01 },
    { kcmp1: 65536 },
    { kcmp1: 10.5 },
    { amp14: 0.5 },
    { tpf: 0.9 },
    { amp1: Number.NaN },
  ];
  for (const fields of bad) {
    const res = sanitizeHarmonicFields(fields);
    assert.equal(res.ok, false, JSON.stringify(fields));
  }
});

test("sanitizeHarmonicFields: rounds amp and deg to 2 decimals (what the HMI reports back)", () => {
  const res = sanitizeHarmonicFields({ amp1: 0.123456789012, deg1: -12.345678, deg2: -0.0001 });
  assert.deepEqual(res, { ok: true, fields: { amp1: 0.12, deg1: -12.35, deg2: 0 } });
});

test("sanitizeHarmonicFields: reset only alone and only as 1", () => {
  assert.deepEqual(sanitizeHarmonicFields({ reset: 1 }), { ok: true, fields: { reset: 1 } });
  assert.deepEqual(sanitizeHarmonicFields({ reset: true }), { ok: true, fields: { reset: 1 } });
  assert.equal(sanitizeHarmonicFields({ reset: 0 }).ok, false);
  assert.equal(sanitizeHarmonicFields({ reset: 1, amp1: 0.5 }).ok, false);
});

test("sanitizeHarmonicFields: empty or non-object is refused, a full module fits", () => {
  assert.equal(sanitizeHarmonicFields({}).ok, false);
  assert.equal(sanitizeHarmonicFields(null).ok, false);
  assert.equal(sanitizeHarmonicFields([1]).ok, false);

  const all: Record<string, number> = {};
  for (let n = 1; n <= 13; n++) {
    all[`en${n}`] = 1;
    all[`ord${n}`] = 2 * n + 1;
    all[`amp${n}`] = 0.99;
    all[`deg${n}`] = -123.45;
    all[`kcmp${n}`] = 5120;
  }
  assert.equal(Object.keys(all).length, HARMONIC_MAX_FIELDS);
  assert.equal(sanitizeHarmonicFields(all).ok, true);
});

test("a full module, worst-case values, stays inside the HMI command budget", () => {
  // HMI: 2048 B body/modem buffer incl. "+QHTTPREAD" framing; keep the JSON well under.
  const worst: Record<string, number> = {};
  for (let n = 1; n <= 13; n++) {
    worst[`en${n}`] = 1;
    worst[`ord${n}`] = 50;
    worst[`amp${n}`] = 1.23456789;
    worst[`deg${n}`] = -179.98765;
    worst[`kcmp${n}`] = 65535;
  }
  const res = sanitizeHarmonicFields(worst);
  assert.ok(res.ok);
  const poll = JSON.stringify({
    id: "cmd_20261203_235959_abcdef",
    module: 5,
    power: "setHarmonic",
    fields: res.fields,
    adminSessionActive: true,
  });
  assert.ok(poll.length < 1200, `poll JSON ${poll.length} B`);
});
