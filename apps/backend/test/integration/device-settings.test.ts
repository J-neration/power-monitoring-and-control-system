import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prisma } from "../../src/lib/prisma.js";
import { hmi, http, useTestApp } from "./helpers/app.js";
import { IDS, seedWorld } from "./helpers/fixtures.js";

const t = useTestApp();

const v3v4Snapshot = (overrides: Record<string, unknown> = {}) => ({
  iccid: IDS.lotteIccid,
  moduleType: "v3v4",
  numOfMods: 2,
  moduleCapacity: [50, 50],
  settings: {
    basic: [
      { mod: 0, reactiveSwitch: 1, harmSwitch: 0, imbSwitch: 1, ectp: 1000, k0: 1, ccr: 100, tpf: 0.95, junk: 7 },
      { mod: 1, reactiveSwitch: 1, harmSwitch: 1, imbSwitch: 0, ectp: 1000, k0: 1, ccr: 100, tpf: 0.95 },
    ],
  },
  ...overrides,
});

describe("POST /receiver/settings → GET /devices/:id/settings", () => {
  it("stores the HMI snapshot and serves it to the admin settings tab", async () => {
    const { tokens } = await seedWorld(t.app);

    const upload = await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    assert.equal(upload.statusCode, 200);

    const res = await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin });
    assert.equal(res.statusCode, 200);
    const { settings, adminSessionActive } = res.json();
    assert.equal(adminSessionActive, false);
    assert.equal(settings.moduleType, "v3v4");
    assert.equal(settings.numOfMods, 2);
    assert.equal(settings.basic.length, 2);
    assert.equal(settings.basic[0].tpf, 0.95);
  });

  it("drops keys that do not belong to the module type", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());

    const { settings } = (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json();
    assert.equal(settings.basic[0].junk, undefined);
  });

  it("copies the rated module capacity onto the device", async () => {
    await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    const device = await prisma.device.findUniqueOrThrow({ where: { installationId: IDS.lotteInst } });
    assert.deepEqual(device.moduleCapacity, [50, 50]);
  });

  it("overwrites the previous snapshot", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    await hmi(t.app).post(
      "/receiver/settings",
      v3v4Snapshot({ numOfMods: 1, settings: { basic: [{ mod: 0, tpf: 0.9 }] } }),
    );

    const { settings } = (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json();
    assert.equal(settings.numOfMods, 1);
    assert.equal(settings.basic[0].tpf, 0.9);
    assert.equal(await prisma.installationDeviceSettings.count(), 1);
  });

  it("returns settings: null before the HMI has uploaded anything", async () => {
    const { tokens } = await seedWorld(t.app);
    const res = await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin });
    assert.equal(res.json().settings, null);
  });

  it("rejects an unknown module type and a malformed body", async () => {
    await seedWorld(t.app);
    const badType = await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ moduleType: "v9" }));
    const noBasic = await hmi(t.app).post("/receiver/settings", { iccid: IDS.lotteIccid, moduleType: "v5" });
    assert.equal(badType.statusCode, 400);
    assert.equal(badType.json().code, "INVALID_MODULE_TYPE");
    assert.equal(noBasic.statusCode, 400);
  });

  it("requires the receiver API key", async () => {
    await seedWorld(t.app);
    assert.equal((await hmi(t.app, "nope").post("/receiver/settings", v3v4Snapshot())).statusCode, 401);
  });
});

describe("setBasic command uses the snapshot's module type", () => {
  it("keeps only the fields valid for the stored module type", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());

    const res = await http(t.app).post(
      "/receiver/commands/create",
      {
        installationId: IDS.lotteInst,
        module: 0,
        power: "setBasic",
        fields: { tpf: 0.97, moduleCapacity: 999, compMode: 1 },
      },
      { token: tokens.admin },
    );

    assert.equal(res.statusCode, 201);
    // moduleCapacity 는 읽기 전용, compMode 는 v5 전용 → 빠진다.
    assert.deepEqual(res.json().command.fields, { tpf: 0.97 });

    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.deepEqual(polled.fields, { tpf: 0.97 });
  });
});

describe("LTE settings (firmware 2.5.2+)", () => {
  it("stores lte from the snapshot and serves it to the settings tab", async () => {
    const { tokens } = await seedWorld(t.app);
    const upload = await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 30 } }));
    assert.equal(upload.statusCode, 200);

    const { settings } = (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json();
    assert.deepEqual(settings.lte, { postPeriodMin: 30 });
  });

  it("returns lte: null when the firmware never reported it", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    const { settings } = (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json();
    assert.equal(settings.lte, null);
  });

  it("keeps the stored lte when a later snapshot omits it", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 60 } }));
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    const { settings } = (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json();
    assert.deepEqual(settings.lte, { postPeriodMin: 60 });
  });

  it("ignores an invalid lte but still saves the snapshot", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 10 } }));
    const upload = await hmi(t.app).post(
      "/receiver/settings",
      v3v4Snapshot({ numOfMods: 1, settings: { basic: [{ mod: 0, tpf: 0.9 }] }, lte: { postPeriodMin: 15 } }),
    );
    assert.equal(upload.statusCode, 200);
    const { settings } = (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json();
    assert.equal(settings.numOfMods, 1);
    assert.deepEqual(settings.lte, { postPeriodMin: 10 });
  });
});

describe("setLte command", () => {
  const createSetLte = async (token: string, body: Record<string, unknown>) =>
    http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 0, power: "setLte", ...body },
      { token },
    );

  it("is handed to the HMI with its fields", async () => {
    const { tokens } = await seedWorld(t.app);
    const res = await createSetLte(tokens.admin, { fields: { postPeriodMin: 30 } });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().command.power, "setLte");
    assert.deepEqual(res.json().command.fields, { postPeriodMin: 30 });

    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.equal(polled.power, "setLte");
    assert.equal(polled.module, 0);
    assert.deepEqual(polled.fields, { postPeriodMin: 30 });
  });

  it("rejects a period other than 10, 30 or 60", async () => {
    const { tokens } = await seedWorld(t.app);
    for (const fields of [{ postPeriodMin: 15 }, { postPeriodMin: "30" }, {}]) {
      const res = await createSetLte(tokens.admin, { fields });
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().code, "INVALID_FIELDS");
    }
  });

  it("only targets module 0", async () => {
    const { tokens } = await seedWorld(t.app);
    const res = await createSetLte(tokens.admin, { module: 1, fields: { postPeriodMin: 10 } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, "INVALID_MODULE");
  });

  it("is serialized with other module-0 commands", async () => {
    const { tokens } = await seedWorld(t.app);
    assert.equal((await createSetLte(tokens.admin, { fields: { postPeriodMin: 10 } })).statusCode, 201);
    const second = await createSetLte(tokens.admin, { fields: { postPeriodMin: 60 } });
    assert.equal(second.statusCode, 409);
    assert.equal(second.json().code, "ACTIVE_COMMAND_EXISTS");
  });
});

describe("setPassword command (HMI screen password)", () => {
  const createSetPassword = async (token: string, body: Record<string, unknown>) =>
    http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 0, power: "setPassword", ...body },
      { token },
    );

  it("goes to the HMI only, and the server does not keep the password", async () => {
    const { tokens } = await seedWorld(t.app);
    const res = await createSetPassword(tokens.admin, { fields: { password: "0731" } });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().command.power, "setPassword");
    assert.equal(res.json().command.fields, null);

    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.equal(polled.power, "setPassword");
    assert.equal(polled.module, 0);
    assert.deepEqual(polled.fields, { password: "0731" });

    const row = await prisma.deviceCommand.findUniqueOrThrow({ where: { id: polled.id } });
    assert.equal(row.fields, null);
  });

  it("history?power=setPassword shows the last change without the password", async () => {
    const { tokens } = await seedWorld(t.app);
    await createSetPassword(tokens.admin, { fields: { password: "2468" } });
    await http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 1, power: "refresh" },
      { token: tokens.admin },
    );
    const res = await http(t.app).get(
      `/receiver/commands/history?installationId=${IDS.lotteInst}&power=setPassword&limit=1`,
      { token: tokens.admin },
    );
    assert.equal(res.statusCode, 200);
    const [last] = res.json().commands;
    assert.equal(last.power, "setPassword");
    assert.equal(last.status, "pending");
    assert.equal(last.fields, null);
    assert.ok(!JSON.stringify(res.json()).includes("2468"));
  });

  it("is for admins only", async () => {
    const { tokens } = await seedWorld(t.app);
    for (const token of [tokens.viewer, tokens.client, tokens.site]) {
      const res = await createSetPassword(token, { fields: { password: "1234" } });
      assert.equal(res.statusCode, 403);
    }
    assert.equal(await prisma.deviceCommand.count(), 0);
  });

  it("rejects anything but 4 digits on module 0", async () => {
    const { tokens } = await seedWorld(t.app);
    for (const fields of [{ password: "123" }, { password: "abcd" }, { password: 1234 }, {}]) {
      const res = await createSetPassword(tokens.admin, { fields });
      assert.equal(res.statusCode, 400);
      assert.equal(res.json().code, "INVALID_FIELDS");
    }
    const wrongModule = await createSetPassword(tokens.admin, { module: 1, fields: { password: "1234" } });
    assert.equal(wrongModule.json().code, "INVALID_MODULE");
  });
});

describe("200A harmonic settings (settings.harmonic, refreshHarmonicSettings)", () => {
  /** One module as the HMI sends it (on as 0/1). */
  const harmonicMod = (mod: number, overrides: Record<string, unknown> = {}) => ({
    mod,
    on: [1, 1, 1, 1, 1, 0, 0, 0, 0, 0, 0, 0, 0],
    ord: [3, 5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27],
    amp: [0.99, 0.95, 0.9, 0.85, 0.8, 0.75, 0.7, 0.65, 0.6, 0.55, 0.5, 0.45, 0.4],
    deg: [0, -12.5, 30, 45.25, -90, 180, -180, 0, 0, 0, 0, 0, 0],
    kcmp: [5120, 5120, 5120, 5120, 5120, 5120, 5120, 5120, 5120, 5120, 5120, 5120, 65535],
    ...overrides,
  });
  const withHarmonic = (harmonic: unknown) =>
    v3v4Snapshot({ settings: { ...v3v4Snapshot().settings, harmonic } });
  const getSettings = async (token: string) =>
    (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token })).json().settings;

  it("returns null until the HMI sends harmonic settings", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    const settings = await getSettings(tokens.admin);
    assert.equal(settings.harmonic, null);
    assert.equal(settings.harmonicUpdatedAt, null);
  });

  it("stores the harmonic block with on as booleans", async () => {
    const { tokens } = await seedWorld(t.app);
    const upload = await hmi(t.app).post(
      "/receiver/settings",
      withHarmonic([harmonicMod(0), harmonicMod(1, { ord: [2, 4, 6, 8, 10, 12, 14, 16, 18, 20, 22, 24, 0] })]),
    );
    assert.equal(upload.statusCode, 200);

    const settings = await getSettings(tokens.admin);
    assert.equal(settings.harmonic.length, 2);
    assert.deepEqual(settings.harmonic[0].on.slice(0, 6), [true, true, true, true, true, false]);
    assert.deepEqual(settings.harmonic[0].deg.slice(0, 2), [0, -12.5]);
    assert.equal(settings.harmonic[0].kcmp[12], 65535);
    assert.equal(settings.harmonic[1].ord[12], 0);
    assert.equal(typeof settings.harmonicUpdatedAt, "string");
  });

  it("keeps the stored harmonic when a later snapshot omits it", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", withHarmonic([harmonicMod(0)]));
    const before = await getSettings(tokens.admin);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    const after = await getSettings(tokens.admin);
    assert.deepEqual(after.harmonic, before.harmonic);
    assert.equal(after.harmonicUpdatedAt, before.harmonicUpdatedAt);
  });

  it("drops malformed modules but still saves the snapshot", async () => {
    const { tokens } = await seedWorld(t.app);
    const upload = await hmi(t.app).post(
      "/receiver/settings",
      withHarmonic([
        harmonicMod(0),
        harmonicMod(1, { amp: [2, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0] }), // amp > 1.5
        harmonicMod(2, { ord: [3, 5] }), // not 13 slots
      ]),
    );
    assert.equal(upload.statusCode, 200);
    const settings = await getSettings(tokens.admin);
    assert.deepEqual(settings.harmonic.map((row: { mod: number }) => row.mod), [0]);
  });

  it("ignores a non-array harmonic", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", withHarmonic([harmonicMod(0)]));
    const upload = await hmi(t.app).post("/receiver/settings", withHarmonic("oops"));
    assert.equal(upload.statusCode, 200);
    assert.equal((await getSettings(tokens.admin)).harmonic.length, 1);
  });

  it("ignores harmonic from a non-200A device", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post(
      "/receiver/settings",
      v3v4Snapshot({ moduleType: "v5", settings: { basic: [{ mod: 0, tpf: 0.9 }], harmonic: [harmonicMod(0)] } }),
    );
    assert.equal((await getSettings(tokens.admin)).harmonic, null);
  });

  it("refreshHarmonicSettings goes to the HMI on module 0 without fields", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    const res = await http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 0, power: "refreshHarmonicSettings" },
      { token: tokens.admin },
    );
    assert.equal(res.statusCode, 201);
    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.equal(polled.power, "refreshHarmonicSettings");
    assert.equal(polled.module, 0);
    assert.equal(polled.fields, undefined);
  });
});

describe("setHarmonic command (200A harmonic settings change)", () => {
  const createSetHarmonic = async (token: string, body: Record<string, unknown>) =>
    http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, power: "setHarmonic", password: "6158", ...body },
      { token },
    );

  it("is handed to the HMI for the target module with its fields", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    const res = await createSetHarmonic(tokens.admin, {
      module: 1,
      fields: { en6: 1, ord6: 13, amp6: 0.75, deg6: -45.5, kcmp6: 4096 },
    });
    assert.equal(res.statusCode, 201);
    assert.equal(res.json().command.power, "setHarmonic");

    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.equal(polled.power, "setHarmonic");
    assert.equal(polled.module, 1);
    assert.deepEqual(polled.fields, { en6: 1, ord6: 13, amp6: 0.75, deg6: -45.5, kcmp6: 4096 });
  });

  it("hands out the default reset", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    assert.equal((await createSetHarmonic(tokens.admin, { module: 0, fields: { reset: 1 } })).statusCode, 201);
    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.deepEqual(polled.fields, { reset: 1 });
  });

  it("rejects a missing or wrong password (403 INVALID_PASSWORD)", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    for (const password of [undefined, "", "0000"]) {
      const res = await createSetHarmonic(tokens.admin, { module: 1, fields: { amp1: 0.5 }, password });
      assert.equal(res.statusCode, 403, String(password));
      assert.equal(res.json().code, "INVALID_PASSWORD");
    }
    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.equal(polled.power, "");
  });

  it("rejects bad fields and non-200A devices", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    for (const fields of [{}, { amp1: 1.6 }, { ord1: 1 }, { tpf: 0.9 }, { reset: 1, en1: 1 }]) {
      const res = await createSetHarmonic(tokens.admin, { module: 0, fields });
      assert.equal(res.statusCode, 400, JSON.stringify(fields));
      assert.equal(res.json().code, "INVALID_FIELDS");
    }

    await hmi(t.app).post(
      "/receiver/settings",
      v3v4Snapshot({ moduleType: "v5", settings: { basic: [{ mod: 0, tpf: 0.9 }] } }),
    );
    const res = await createSetHarmonic(tokens.admin, { module: 0, fields: { amp1: 0.5 } });
    assert.equal(res.statusCode, 400);
    assert.equal(res.json().code, "NOT_SUPPORTED");
  });
});

describe("remote commands on a 30/60-min telemetry period (lib/remoteReach.ts)", () => {
  const MIN = 60_000;
  const createRefresh = (token: string) =>
    http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 0, power: "refreshHarmonics" },
      { token },
    );

  it("keeps the command and the remote window open for one period + 5 min", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 60 } }));
    const before = Date.now();
    const res = await createRefresh(tokens.admin);
    assert.equal(res.statusCode, 201);
    const { command, remoteWindowUntil } = res.json();
    assert.ok(new Date(command.expiresAt).getTime() - before >= 65 * MIN - 1000, "command lives 65 min");
    assert.ok(new Date(remoteWindowUntil).getTime() - before >= 65 * MIN - 1000, "window open 65 min");
  });

  it("keeps the plain 15-min limits on a 10-min device", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 10 } }));
    const before = Date.now();
    const { command, remoteWindowUntil } = (await createRefresh(tokens.admin)).json();
    assert.ok(new Date(command.expiresAt).getTime() - before <= 16 * MIN);
    assert.ok(new Date(remoteWindowUntil).getTime() - before <= 16 * MIN);
  });

  it("tells the polling HMI whether to keep polling, and shortens the long window once it polls", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 60 } }));
    await createRefresh(tokens.admin);

    const polled = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.equal(polled.power, "refreshHarmonics");
    assert.equal(polled.adminSessionActive, true);

    const inst = await prisma.installation.findUniqueOrThrow({
      where: { id: IDS.lotteInst },
      select: { adminSessionHeartbeatAt: true },
    });
    const until = inst.adminSessionHeartbeatAt!.getTime() + 65 * MIN;
    assert.ok(until - Date.now() <= 15 * MIN + 1000, "window now ends 15 min after the first poll");

    // window closed and nothing pending → the HMI is told to stop
    await prisma.installation.update({
      where: { id: IDS.lotteInst },
      data: { adminSessionActive: false, adminSessionHeartbeatAt: null },
    });
    await prisma.deviceCommand.updateMany({ data: { status: "acked" } });
    const idle = (await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`)).json();
    assert.equal(idle.id, "");
    assert.equal(idle.adminSessionActive, false);
  });
});

describe("settings change history (GET /devices/:id/settings-changes)", () => {
  const changesOf = async (token: string) =>
    (await http(t.app).get(`/devices/${IDS.lotteInst}/settings-changes`, { token })).json().changes as Array<{
      source: string;
      actor: string | null;
      commandId: string | null;
      changes: Array<{ group: string; mod: number | null; key: string; from: unknown; to: unknown }>;
    }>;

  it("logs nothing for the first snapshot or an unchanged one", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());
    assert.deepEqual(await changesOf(tokens.admin), []);
  });

  it("splits a snapshot into the admin's setBasic change and an outside change", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot());

    const created = await http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 0, power: "setBasic", fields: { tpf: 0.97 } },
      { token: tokens.admin },
    );
    assert.equal(created.statusCode, 201);
    const commandId = created.json().command.id as string;
    // HMI 가 명령을 가져가고(sentAt) 적용한 뒤 스냅샷을 올린다. 그 사이 현장에서 모듈 2 harmSwitch 도 바뀜.
    await hmi(t.app).get(`/receiver/commands?iccid=${IDS.lotteIccid}`);
    const snap = v3v4Snapshot();
    snap.settings.basic[0] = { ...snap.settings.basic[0], tpf: 0.97 };
    snap.settings.basic[1] = { ...snap.settings.basic[1], harmSwitch: 0 };
    assert.equal((await hmi(t.app).post("/receiver/settings", snap)).statusCode, 200);

    const log = await changesOf(tokens.admin);
    assert.equal(log.length, 2);
    const remote = log.find((l) => l.source === "remote");
    const outside = log.find((l) => l.source === "outside");
    assert.equal(remote?.actor, "admin-reg");
    assert.equal(remote?.commandId, commandId);
    assert.deepEqual(remote?.changes, [{ group: "basic", mod: 0, key: "tpf", from: 0.95, to: 0.97 }]);
    assert.equal(outside?.actor, null);
    assert.deepEqual(outside?.changes.map((c) => [c.mod, c.key]), [[1, "harmSwitch"]]);
  });

  it("treats a change with no command sent since the last snapshot as outside", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 10 } }));
    await hmi(t.app).post("/receiver/settings", v3v4Snapshot({ lte: { postPeriodMin: 60 } }));
    const log = await changesOf(tokens.admin);
    assert.equal(log.length, 1);
    assert.equal(log[0].source, "outside");
    assert.deepEqual(log[0].changes, [{ group: "lte", mod: null, key: "postPeriodMin", from: 10, to: 60 }]);
  });

  it("is admin only", async () => {
    const { tokens } = await seedWorld(t.app);
    const res = await http(t.app).get(`/devices/${IDS.lotteInst}/settings-changes`, { token: tokens.client });
    assert.equal(res.statusCode, 403);
  });
});
