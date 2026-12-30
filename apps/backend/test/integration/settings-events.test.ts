import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prisma } from "../../src/lib/prisma.js";
import { hmi, http, useTestApp } from "./helpers/app.js";
import {
  IDS,
  INSPECTION,
  createInstallation,
  seedInspection,
  seedWorld,
  telemetryPayload,
} from "./helpers/fixtures.js";

const t = useTestApp();

const snapshot = () => ({
  iccid: IDS.lotteIccid,
  moduleType: "v3v4",
  numOfMods: 2,
  settings: {
    basic: [
      { mod: 0, reactiveSwitch: 1, harmSwitch: 1, imbSwitch: 1, ectp: 1, k0: 1, ccr: 100, tpf: 0.95 },
      { mod: 1, reactiveSwitch: 1, harmSwitch: 1, imbSwitch: 1, ectp: 1, k0: 1, ccr: 100, tpf: 0.95 },
    ],
  },
  lte: { postPeriodMin: 10 },
  hmi: { password: "1234" },
});

type Ev = {
  seq: number;
  agoSec?: number;
  source?: string;
  commandId?: string | null;
  group?: string;
  mod?: number | null;
  key?: string;
  from?: unknown;
  to?: unknown;
};

const event = (e: Ev) => ({
  agoSec: 0,
  source: "screen",
  group: "basic",
  mod: 0,
  key: "tpf",
  from: 0.95,
  to: 0.9,
  ...e,
});

const send = (events: Ev[], iccid: string = IDS.lotteIccid) =>
  hmi(t.app).post("/receiver/settings-events", { iccid, events: events.map(event) });

const history = async (token: string) =>
  (await http(t.app).get(`/devices/${IDS.lotteInst}/settings-changes`, { token })).json().changes as Array<{
    source: string;
    actor: string | null;
    commandId: string | null;
    changedAt: string | null;
    note: string | null;
    changes: Array<{ mod: number | null; key: string; from: unknown; to: unknown }>;
  }>;

describe("POST /receiver/settings-events", () => {
  it("logs the change with its path and real time, updates the stored settings, answers lastSeq", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", snapshot());

    const before = Date.now();
    const res = await send([event({ seq: 1, agoSec: 120, source: "screen", mod: 1, key: "tpf", to: 0.9 })]);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), { ok: true, lastSeq: 1 });

    const [row] = await history(tokens.admin);
    assert.equal(row.source, "screen");
    assert.equal(row.actor, null);
    const changedAt = Date.parse(row.changedAt ?? "");
    assert.ok(Math.abs(before - 120_000 - changedAt) < 10_000, "changedAt = received - agoSec");
    assert.deepEqual(row.changes, [{ group: "basic", mod: 1, key: "tpf", from: 0.95, to: 0.9 }]);

    const { settings } = (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json();
    assert.equal(settings.basic[1].tpf, 0.9);
    assert.equal(settings.basic[0].tpf, 0.95);
  });

  it("ignores a resend, and notes numbers it never got", async () => {
    const { tokens } = await seedWorld(t.app);
    await send([event({ seq: 1 })]);
    assert.deepEqual((await send([event({ seq: 1 })])).json(), { ok: true, lastSeq: 1 });
    assert.deepEqual((await send([event({ seq: 4, key: "ccr", from: 100, to: 90 })])).json(), {
      ok: true,
      lastSeq: 4,
    });

    const rows = await history(tokens.admin);
    assert.deepEqual(rows.map((r) => r.source), ["screen", "missed", "screen"]);
    assert.match(rows[1].note ?? "", /2~3번/);
  });

  it("names the admin for a remote change through the command id", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", snapshot());
    const created = await http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 0, power: "setBasic", fields: { tpf: 0.97 } },
      { token: tokens.admin },
    );
    const commandId = created.json().command.id as string;
    await send([event({ seq: 1, source: "remote", commandId, to: 0.97 })]);

    const [row] = await history(tokens.admin);
    assert.equal(row.source, "remote");
    assert.equal(row.actor, "admin-reg");
    assert.equal(row.commandId, commandId);
  });

  it("keeps the HMI password from the snapshot and its changes (who, from, to) for admins", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", snapshot());
    const settings = async () =>
      (await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.admin })).json().settings;
    assert.equal((await settings()).hmiPassword, "1234");

    const created = await http(t.app).post(
      "/receiver/commands/create",
      { installationId: IDS.lotteInst, module: 0, power: "setPassword", fields: { password: "0420" } },
      { token: tokens.admin },
    );
    const commandId = created.json().command.id as string;
    await send([
      event({ seq: 1, source: "remote", commandId, group: "hmi", mod: null, key: "password", from: "1234", to: "0420" }),
      event({ seq: 2, agoSec: 0, source: "screen", group: "hmi", mod: null, key: "password", from: "0420", to: "7777" }),
    ]);

    assert.equal((await settings()).hmiPassword, "7777");
    const rows = await history(tokens.admin);
    const remote = rows.find((r) => r.source === "remote");
    assert.equal(remote?.actor, "admin-reg");
    assert.deepEqual(remote?.changes, [{ group: "hmi", mod: null, key: "password", from: "1234", to: "0420" }]);
    assert.ok(rows.some((r) => r.source === "screen"));

    // 고객 계정은 설정·이력 자체를 볼 수 없다
    const asClient = await http(t.app).get(`/devices/${IDS.lotteInst}/settings`, { token: tokens.client });
    assert.equal(asClient.statusCode, 403);
  });

  it("raises one acknowledgeable settings alarm for screen / module / boot / remote changes, admins only", async () => {
    const { tokens } = await seedWorld(t.app);
    await send([
      event({ seq: 1, source: "remote" }),
      event({ seq: 2, source: "module", mod: 1, key: "ccr", from: 100, to: 50 }),
      event({ seq: 3, source: "boot", key: "k0", from: 1, to: 0.5 }),
    ]);
    const alarms = await prisma.alarm.findMany({ where: { kind: "settings" } });
    assert.equal(alarms.length, 1);
    assert.ok(alarms[0].clearedAt, "an event alarm is closed at once and waits for an ack");

    const adminList = (await http(t.app).get("/alarms", { token: tokens.admin })).json().alarms as Array<{
      kind: string;
      state: string;
    }>;
    assert.deepEqual(
      adminList.filter((a) => a.kind === "settings").map((a) => a.state),
      ["cleared_unacked"],
    );
    const clientList = (await http(t.app).get("/alarms", { token: tokens.client })).json().alarms as Array<{
      kind: string;
    }>;
    assert.equal(clientList.some((a) => a.kind === "settings"), false);
  });

  it("raises an alarm for a remote-only change too (another account may have made it)", async () => {
    await seedWorld(t.app);
    await send([event({ seq: 1, source: "remote" })]);
    assert.equal(await prisma.alarm.count({ where: { kind: "settings" } }), 1);
  });

  it("does not raise an alarm on the inspection site, or for HMI algorithm changes", async () => {
    await seedInspection(t.app);
    await createInstallation({
      id: "TEST-INSPECT-01",
      siteId: INSPECTION.site,
      label: "검사대 1",
      iccid: INSPECTION.iccid,
    });
    await send([event({ seq: 1, source: "remote" })], INSPECTION.iccid);
    await send([event({ seq: 2, source: "screen" })], INSPECTION.iccid);
    await send([event({ seq: 1, source: "algo" })]);
    assert.equal(await prisma.alarm.count({ where: { kind: "settings" } }), 0);
  });

  it("rejects an unknown source, an unregistered iccid and a missing api key", async () => {
    await seedWorld(t.app);
    assert.equal((await send([event({ seq: 1, source: "modbus" })])).statusCode, 400);
    assert.equal((await send([event({ seq: 1 })], "89820000000000009999")).statusCode, 404);
    const noKey = await hmi(t.app, "nope").post("/receiver/settings-events", { iccid: IDS.lotteIccid, events: [] });
    assert.equal(noKey.statusCode, 401);
  });
});

describe("telemetry setSeq", () => {
  const seqOf = async () =>
    (await prisma.installation.findUniqueOrThrow({ where: { id: IDS.lotteInst } })).settingsEventSeq;

  it("marks the firmware as event-capable, and old firmware back again", async () => {
    await seedWorld(t.app);
    assert.equal(await seqOf(), null);
    await hmi(t.app).post("/receiver", telemetryPayload({ setSeq: 0 }));
    assert.equal(await seqOf(), 0);
    await hmi(t.app).post("/receiver", telemetryPayload());
    assert.equal(await seqOf(), null);
  });

  it("notes a restarted counter and accepts the new numbers", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver", telemetryPayload({ setSeq: 0 }));
    await send([event({ seq: 1 }), event({ seq: 2, key: "ccr" })]);
    await hmi(t.app).post("/receiver", telemetryPayload({ setSeq: 1 }));
    assert.equal(await seqOf(), 0);
    assert.deepEqual((await send([event({ seq: 1, key: "k0" })])).json(), { ok: true, lastSeq: 1 });

    const rows = await history(tokens.admin);
    assert.deepEqual(rows.map((r) => r.source), ["screen", "seq_reset", "screen"]);
  });

  it("old firmware (no events): a change found by snapshot diff raises a settings alarm", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver/settings", snapshot());
    assert.equal(await prisma.alarm.count({ where: { kind: "settings" } }), 0, "first snapshot is no change");
    const changed = snapshot();
    changed.settings.basic[0] = { ...changed.settings.basic[0], tpf: 0.9 };
    await hmi(t.app).post("/receiver/settings", changed);
    assert.deepEqual((await history(tokens.admin)).map((r) => r.source), ["outside"]);
    assert.equal(await prisma.alarm.count({ where: { kind: "settings" } }), 1);
    // 같은 값을 다시 보내면 변경이 없으니 알람도 없다
    await hmi(t.app).post("/receiver/settings", changed);
    assert.equal(await prisma.alarm.count({ where: { kind: "settings" } }), 1);
  });

  it("stops snapshot-diff logging once the firmware sends events (no double log)", async () => {
    const { tokens } = await seedWorld(t.app);
    await hmi(t.app).post("/receiver", telemetryPayload({ setSeq: 0 }));
    await hmi(t.app).post("/receiver/settings", snapshot());
    const changed = snapshot();
    changed.settings.basic[0] = { ...changed.settings.basic[0], tpf: 0.9 };
    await hmi(t.app).post("/receiver/settings", changed);
    assert.deepEqual(await history(tokens.admin), []);
    assert.equal(await prisma.alarm.count({ where: { kind: "settings" } }), 0);
  });
});
