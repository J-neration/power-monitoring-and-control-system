import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";

import {
  SESSION_CACHE_MS,
  __setSessionTestHooks,
  forgetSession,
  isSessionValid,
  type SessionAccount,
} from "./sessionCheck.js";
import type { JwtPayload } from "./auth.types.js";

const T0 = Date.UTC(2026, 11, 22, 3, 0, 0);
const sec = (ms: number) => Math.floor(ms / 1000);

const token = (iatMs: number): JwtPayload & { iat: number } => ({
  sub: "user-1",
  username: "operator01",
  role: "CLIENT",
  clientKey: "lotte",
  iat: sec(iatMs),
});

const setup = (account: SessionAccount | null, now = T0) => {
  let loads = 0;
  let current = account;
  let clock = now;
  __setSessionTestHooks({
    loader: async () => {
      loads += 1;
      return current;
    },
    now: () => clock,
  });
  return {
    loads: () => loads,
    setAccount: (a: SessionAccount | null) => {
      current = a;
    },
    advance: (ms: number) => {
      clock += ms;
    },
  };
};

describe("session check", () => {
  afterEach(() => __setSessionTestHooks({}));

  it("accepts a token when the password was never changed", async () => {
    setup({ isActive: true, passwordChangedAt: null });
    assert.equal(await isSessionValid(token(T0 - 60_000)), true);
  });

  it("rejects a token issued before the password change", async () => {
    setup({ isActive: true, passwordChangedAt: new Date(T0) });
    assert.equal(await isSessionValid(token(T0 - 5_000)), false);
  });

  it("accepts a token issued after the change, or in the same second", async () => {
    setup({ isActive: true, passwordChangedAt: new Date(T0 + 400) });
    assert.equal(await isSessionValid(token(T0 + 900)), true);
    assert.equal(await isSessionValid(token(T0 + 60_000)), true);
  });

  it("rejects deleted or deactivated accounts", async () => {
    setup(null);
    assert.equal(await isSessionValid(token(T0)), false);
    setup({ isActive: false, passwordChangedAt: null });
    assert.equal(await isSessionValid(token(T0)), false);
  });

  it("rejects a token without iat once a change is recorded", async () => {
    setup({ isActive: true, passwordChangedAt: new Date(T0) });
    const { iat: _iat, ...noIat } = token(T0 + 1_000);
    assert.equal(await isSessionValid(noIat), false);
  });

  it("reads the account at most once per cache window", async () => {
    const h = setup({ isActive: true, passwordChangedAt: null });
    await isSessionValid(token(T0));
    await isSessionValid(token(T0));
    assert.equal(h.loads(), 1);
    h.advance(SESSION_CACHE_MS);
    await isSessionValid(token(T0));
    assert.equal(h.loads(), 2);
  });

  it("sees a password change at once after forgetSession", async () => {
    const h = setup({ isActive: true, passwordChangedAt: null });
    const old = token(T0 - 10_000);
    assert.equal(await isSessionValid(old), true);
    h.setAccount({ isActive: true, passwordChangedAt: new Date(T0) });
    forgetSession("user-1");
    assert.equal(await isSessionValid(old), false);
  });
});
