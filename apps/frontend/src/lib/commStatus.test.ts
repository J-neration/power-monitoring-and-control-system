import assert from "node:assert/strict";
import { after, before, describe, it } from "node:test";
import {
  clearDataClock,
  commNow,
  dataAgeMs,
  isDeviceCommLost,
  setDataClock,
} from "./commStatus";

/**
 * 탭을 오래 숨겼다 돌아왔을 때: 화면 데이터는 옛것인데 시계만 지금이면 전부 통신 끊김으로 보이던 문제.
 * 판정 기준은 "데이터를 받은 시각"이어야 한다.
 */
describe("data clock (통신 끊김 판정 기준 시각)", () => {
  const g = globalThis as { window?: unknown };
  const hadWindow = "window" in g;
  before(() => {
    if (!hadWindow) g.window = {};
  });
  after(() => {
    if (!hadWindow) delete g.window;
  });

  it("judges against the time the screen data was fetched, not the wall clock", () => {
    const owner = {};
    const fetchedAt = Date.now() - 60 * 60_000; // 1시간 전에 받은 화면
    const device = {
      lastSeenAt: new Date(fetchedAt - 5 * 60_000).toISOString(), // 받을 때 5분 전 수신 → 정상
      postPeriodMin: 10,
    };
    setDataClock(fetchedAt, owner);
    assert.equal(commNow(), fetchedAt);
    assert.equal(isDeviceCommLost(device), false);
    // 지금 시계로 보면 65분 → 끊김이지만, 그건 새 데이터가 와야 판정한다
    assert.equal(isDeviceCommLost(device, Date.now()), true);
    clearDataClock(owner);
  });

  it("reports how long ago the data arrived in the browser", () => {
    const owner = {};
    setDataClock(Date.now(), owner);
    const age = dataAgeMs();
    assert.ok(age != null && age < 1_000);
    clearDataClock(owner);
    assert.equal(dataAgeMs(), null);
  });

  it("falls back to now when no page set a clock", () => {
    const before = Date.now();
    const now = commNow();
    assert.ok(now >= before && now <= Date.now());
  });

  it("does not let a leaving page clear the clock the next page already set", () => {
    const oldPage = {};
    const newPage = {};
    setDataClock(1_000, oldPage);
    setDataClock(2_000, newPage);
    clearDataClock(oldPage);
    assert.equal(commNow(), 2_000);
    clearDataClock(newPage);
  });
});
