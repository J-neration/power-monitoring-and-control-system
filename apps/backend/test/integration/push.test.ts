import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { prisma } from "../../src/lib/prisma.js";
import { notifyAdminAlerts } from "../../src/services/adminAlertService.js";
import { pushService, setPushTransport, type ExpoMessage, type ExpoTicket } from "../../src/services/pushService.js";
import { hmi, http, useTestApp } from "./helpers/app.js";
import { IDS, seedWorld } from "./helpers/fixtures.js";

const t = useTestApp();

const TOKEN_A = "ExponentPushToken[aaaaaaaaaaaaaaaaaaaaaa]";
const TOKEN_B = "ExponentPushToken[bbbbbbbbbbbbbbbbbbbbbb]";
const TOKEN_C = "ExponentPushToken[cccccccccccccccccccccc]";

/** Expo 대신 받은 메시지를 모은다 */
const capture = (answer: (m: ExpoMessage) => ExpoTicket = () => ({ status: "ok" })) => {
  const sent: ExpoMessage[] = [];
  setPushTransport(async (messages) => {
    sent.push(...messages);
    return messages.map(answer);
  });
  return sent;
};

/** 응답 뒤에 따로 보내는 푸시를 기다린다 */
const until = async (check: () => boolean, ms = 3000) => {
  const end = Date.now() + ms;
  while (!check() && Date.now() < end) await new Promise((r) => setTimeout(r, 20));
};

afterEach(() => setPushTransport(null));

describe("push tokens (/push/token)", () => {
  it("registers, reads, changes prefs and removes this phone", async () => {
    const { tokens } = await seedWorld(t.app);
    const api = http(t.app);

    const put = await api.put("/push/token", { token: TOKEN_A, platform: "android" }, { token: tokens.admin });
    assert.equal(put.statusCode, 200);
    assert.deepEqual(put.json(), { alarms: true, settings: true, admin: true });

    const off = await api.put(
      "/push/token",
      { token: TOKEN_A, platform: "android", settings: false },
      { token: tokens.admin },
    );
    assert.deepEqual(off.json(), { alarms: true, settings: false, admin: true });

    const got = await api.get(`/push/token?token=${encodeURIComponent(TOKEN_A)}`, { token: tokens.admin });
    assert.deepEqual(got.json(), { alarms: true, settings: false, admin: true });

    // 다른 계정은 남의 폰을 못 지운다
    await api.delete(`/push/token?token=${encodeURIComponent(TOKEN_A)}`, { token: tokens.viewer });
    assert.equal(await prisma.pushToken.count(), 1);

    const del = await api.delete(`/push/token?token=${encodeURIComponent(TOKEN_A)}`, { token: tokens.admin });
    assert.equal(del.statusCode, 204);
    assert.equal(await prisma.pushToken.count(), 0);
    assert.equal(
      (await api.get(`/push/token?token=${encodeURIComponent(TOKEN_A)}`, { token: tokens.admin })).statusCode,
      404,
    );
  });

  it("moves a phone to the account that logs in on it, and rejects bad tokens", async () => {
    const { tokens } = await seedWorld(t.app);
    const api = http(t.app);
    await api.put("/push/token", { token: TOKEN_A, platform: "android" }, { token: tokens.admin });
    const viewer = await api.put("/push/token", { token: TOKEN_A, platform: "android" }, { token: tokens.viewer });
    assert.equal(viewer.json().admin, false);
    const row = await prisma.pushToken.findUniqueOrThrow({ where: { token: TOKEN_A }, include: { user: true } });
    assert.equal(row.user.role, "VIEWER");

    const bad = await api.put("/push/token", { token: "not-a-token", platform: "android" }, { token: tokens.admin });
    assert.equal(bad.statusCode, 400);
    assert.equal((await api.put("/push/token", { token: TOKEN_A, platform: "android" })).statusCode, 401);
  });
});

describe("push sending", () => {
  it("sends alarm pushes only to admin phones that keep alarms on", async () => {
    const { tokens } = await seedWorld(t.app);
    const api = http(t.app);
    await api.put("/push/token", { token: TOKEN_A, platform: "android" }, { token: tokens.admin });
    await api.put("/push/token", { token: TOKEN_B, platform: "android" }, { token: tokens.viewer });
    const sent = capture();

    await notifyAdminAlerts({
      installationId: IDS.lotteInst,
      lines: [{ summary: "모듈 1 이상", headline: "모듈 1 이상", change: "가동 → 이상" }],
    });
    assert.equal(sent.length, 1);
    assert.equal(sent[0]?.to, TOKEN_A);
    assert.equal(sent[0]?.title, "롯데 회귀 현장 · 변전실");
    assert.equal(sent[0]?.body, "모듈 1 이상");
    assert.deepEqual(sent[0]?.data, { kind: "alarms", installationId: IDS.lotteInst });

    await api.put("/push/token", { token: TOKEN_A, platform: "android", alarms: false }, { token: tokens.admin });
    await notifyAdminAlerts({ installationId: IDS.lotteInst, lines: [{ summary: "x", headline: "x" }] });
    assert.equal(sent.length, 1);
  });

  it("pushes every settings change (HMI and 관제) once per report, not again as an alarm", async () => {
    const { tokens } = await seedWorld(t.app);
    await http(t.app).put("/push/token", { token: TOKEN_A, platform: "android" }, { token: tokens.admin });
    const sent = capture();

    const res = await hmi(t.app).post("/receiver/settings-events", {
      iccid: IDS.lotteIccid,
      events: [
        { seq: 1, agoSec: 0, source: "screen", group: "basic", mod: 0, key: "tpf", from: 0.95, to: 0.9 },
        { seq: 2, agoSec: 0, source: "screen", group: "basic", mod: 1, key: "ccr", from: 100, to: 90 },
        { seq: 3, agoSec: 0, source: "screen", group: "basic", mod: 1, key: "k0", from: 1, to: 0 },
      ],
    });
    assert.equal(res.statusCode, 200);
    await until(() => sent.length > 0);
    await new Promise((r) => setTimeout(r, 100));

    assert.equal(sent.length, 1, "설정 변경은 알람 푸시와 겹치지 않고 한 건");
    assert.equal(sent[0]?.title, "설정 변경 3건 · 롯데 회귀 현장 · 변전실");
    assert.equal(sent[0]?.body, "M1 tpf 0.95 → 0.9, M2 ccr 100 → 90 외 1건 (HMI 화면)");
    assert.deepEqual(sent[0]?.data, { kind: "settings", installationId: IDS.lotteInst, tab: "settings" });
  });

  it("drops phones Expo says are gone", async () => {
    const { tokens } = await seedWorld(t.app);
    const api = http(t.app);
    await api.put("/push/token", { token: TOKEN_A, platform: "android" }, { token: tokens.admin });
    await api.put("/push/token", { token: TOKEN_C, platform: "android" }, { token: tokens.admin });
    capture((m) =>
      m.to === TOKEN_C ? { status: "error", details: { error: "DeviceNotRegistered" } } : { status: "ok" },
    );
    assert.equal(await pushService.sendToAdmins("alarms", { title: "t", body: "b" }), 1);
    assert.deepEqual(
      (await prisma.pushToken.findMany({ select: { token: true } })).map((r) => r.token),
      [TOKEN_A],
    );
  });
});
