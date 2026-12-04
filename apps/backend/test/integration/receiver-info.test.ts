import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prisma } from "../../src/lib/prisma.js";
import { hmi, useTestApp } from "./helpers/app.js";
import { IDS, seedWorld, telemetryPayload } from "./helpers/fixtures.js";

const t = useTestApp();

describe("HMI 표시 정보 — ACK infoVer + GET /receiver/info", () => {
  it("ACK carries only infoVer; GET /receiver/info returns the content with the same version", async () => {
    await seedWorld(t.app);
    await prisma.installation.update({
      where: { id: IDS.lotteInst },
      data: { moduleName: "PAF 400Y-100C" },
    });

    const ack = (await hmi(t.app).post("/receiver", telemetryPayload())).json();
    assert.match(ack.infoVer, /^[0-9a-f]{8}$/);
    assert.equal(ack.siteName, undefined);

    const res = await hmi(t.app).get(`/receiver/info?iccid=${IDS.lotteIccid}`);
    assert.equal(res.statusCode, 200);
    assert.deepEqual(res.json(), {
      ok: true,
      infoVer: ack.infoVer,
      siteName: "롯데 회귀 현장",
      label: "변전실",
      moduleName: "PAF 400Y-100C",
    });
  });

  it("infoVer changes when the admin edits the module name", async () => {
    await seedWorld(t.app);
    const before = (await hmi(t.app).post("/receiver", telemetryPayload())).json().infoVer;

    await prisma.installation.update({ where: { id: IDS.lotteInst }, data: { moduleName: "PSVG 200" } });
    const after = (await hmi(t.app).post("/receiver", telemetryPayload())).json().infoVer;

    assert.notEqual(after, before);
  });

  it("unknown ICCID: ACK infoVer is empty and /receiver/info is 404", async () => {
    await seedWorld(t.app);
    const unknown = "89820000000000099999";
    const info = await hmi(t.app).get(`/receiver/info?iccid=${unknown}`);
    assert.equal(info.statusCode, 404);
    assert.equal(info.json().infoVer, "");
  });

  it("rejects a wrong api key", async () => {
    await seedWorld(t.app);
    const res = await hmi(t.app, "wrong-key").get(`/receiver/info?iccid=${IDS.lotteIccid}`);
    assert.equal(res.statusCode, 401);
  });
});
