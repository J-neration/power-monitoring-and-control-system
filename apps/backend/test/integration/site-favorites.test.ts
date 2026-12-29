import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { prisma } from "../../src/lib/prisma.js";
import { http, useTestApp } from "./helpers/app.js";
import { IDS, seedWorld } from "./helpers/fixtures.js";

const t = useTestApp();

describe("site favorites (하트)", () => {
  it("starts empty, adds and removes a favorite per account", async () => {
    const { tokens } = await seedWorld(t.app);
    const api = http(t.app);

    assert.deepEqual((await api.get("/sites/favorites", { token: tokens.admin })).json().siteIds, []);

    const put = await api.put(`/sites/${IDS.gsSite}/favorite`, undefined, { token: tokens.admin });
    assert.equal(put.statusCode, 200);
    // 두 번 눌러도 하나만
    await api.put(`/sites/${IDS.gsSite}/favorite`, undefined, { token: tokens.admin });
    await api.put(`/sites/${IDS.lotteSite}/favorite`, undefined, { token: tokens.admin });
    assert.deepEqual((await api.get("/sites/favorites", { token: tokens.admin })).json().siteIds, [
      IDS.gsSite,
      IDS.lotteSite,
    ]);

    // 다른 계정에는 안 보인다
    assert.deepEqual((await api.get("/sites/favorites", { token: tokens.viewer })).json().siteIds, []);

    const del = await api.delete(`/sites/${IDS.gsSite}/favorite`, { token: tokens.admin });
    assert.equal(del.statusCode, 200);
    assert.deepEqual((await api.get("/sites/favorites", { token: tokens.admin })).json().siteIds, [IDS.lotteSite]);
  });

  it("refuses sites the account cannot see", async () => {
    const { tokens } = await seedWorld(t.app);
    const api = http(t.app);

    // 롯데 CLIENT 는 GS 현장을 못 본다
    const res = await api.put(`/sites/${IDS.gsSite}/favorite`, undefined, { token: tokens.client });
    assert.equal(res.statusCode, 404);
    assert.equal(await prisma.favoriteSite.count(), 0);

    assert.equal((await api.put(`/sites/${IDS.lotteSite}/favorite`, undefined, { token: tokens.client })).statusCode, 200);
    assert.equal((await api.put("/sites/no-such-site/favorite", undefined, { token: tokens.client })).statusCode, 404);
  });

  it("hides favorites of sites that became hidden (non-admin)", async () => {
    const { tokens } = await seedWorld(t.app);
    const api = http(t.app);
    await api.put(`/sites/${IDS.lotteSite}/favorite`, undefined, { token: tokens.viewer });
    await prisma.site.update({ where: { id: IDS.lotteSite }, data: { hidden: true } });
    assert.deepEqual((await api.get("/sites/favorites", { token: tokens.viewer })).json().siteIds, []);
  });

  it("requires login", async () => {
    await seedWorld(t.app);
    assert.equal((await http(t.app).get("/sites/favorites")).statusCode, 401);
  });
});
