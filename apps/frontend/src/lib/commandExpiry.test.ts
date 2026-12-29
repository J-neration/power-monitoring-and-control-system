import test from "node:test";
import assert from "node:assert/strict";
import { commandDeadlineMs, commandTtlText, fetchOpenCommand } from "./commandExpiry.js";

test("commandDeadlineMs: server expiresAt + 30 s, or now + 15 min without it", () => {
  const now = Date.parse("2026-11-30T00:00:00Z");
  assert.equal(commandDeadlineMs("2026-11-30T00:35:00Z", now), now + 35 * 60_000 + 30_000);
  assert.equal(commandDeadlineMs(null, now), now + 15 * 60_000 + 30_000);
  assert.equal(commandDeadlineMs("garbage", now), now + 15 * 60_000 + 30_000);
});

test("commandTtlText: the server's ttl in minutes, 15분 when unknown", () => {
  assert.equal(commandTtlText("2026-11-30T00:00:00Z", "2026-11-30T00:35:00Z"), "35분");
  assert.equal(commandTtlText("2026-11-30T00:00:00Z", null), "15분");
  assert.equal(commandTtlText(undefined, "2026-11-30T00:35:00Z"), "15분");
});

test("fetchOpenCommand: only a pending/sent command that has not expired", async () => {
  const now = Date.parse("2026-12-29T00:00:00Z");
  const realFetch = globalThis.fetch;
  const reply = (commands: unknown[], ok = true) => {
    globalThis.fetch = (async () =>
      ({ ok, json: async () => ({ commands }) }) as Response) as typeof fetch;
  };
  try {
    const base = {
      id: "cmd_1",
      module: 0,
      fields: { ccr: 0.7 },
      createdAt: "2026-12-28T23:55:00Z",
      expiresAt: "2026-12-29T00:10:00Z",
    };
    reply([{ ...base, status: "sent" }]);
    const open = await fetchOpenCommand("inst", "setBasic", now);
    assert.equal(open?.id, "cmd_1");
    assert.equal(open?.status, "sent");
    assert.deepEqual(open?.fields, { ccr: 0.7 });

    reply([{ ...base, status: "acked" }]);
    assert.equal(await fetchOpenCommand("inst", "setBasic", now), null);

    reply([{ ...base, status: "pending", expiresAt: "2026-12-28T23:59:00Z" }]);
    assert.equal(await fetchOpenCommand("inst", "setBasic", now), null);

    reply([]);
    assert.equal(await fetchOpenCommand("inst", "setBasic", now), null);

    reply([{ ...base, status: "pending" }], false);
    assert.equal(await fetchOpenCommand("inst", "setBasic", now), null);
  } finally {
    globalThis.fetch = realFetch;
  }
});
