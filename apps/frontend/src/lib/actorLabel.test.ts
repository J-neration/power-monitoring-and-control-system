import test from "node:test";
import assert from "node:assert/strict";
import { actorLabel } from "./actorLabel.js";

test("actorLabel: name with the id, the id alone, or null", () => {
  assert.equal(actorLabel("jieunlee", "이지은 전임"), "이지은 전임 (jieunlee)");
  assert.equal(actorLabel("admin", null), "admin");
  assert.equal(actorLabel("admin"), "admin");
  assert.equal(actorLabel(null, "x"), null);
});
