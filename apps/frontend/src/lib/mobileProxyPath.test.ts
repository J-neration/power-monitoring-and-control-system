import test from "node:test";
import assert from "node:assert/strict";
import { mobileBackendPath } from "./mobileProxyPath.js";

test("mobileBackendPath: passes app API paths to the backend", () => {
  assert.equal(mobileBackendPath(["sites"]), "/sites");
  assert.equal(mobileBackendPath(["devices", "PSVG-01", "history"]), "/devices/PSVG-01/history");
  assert.equal(mobileBackendPath(["auth", "me"]), "/auth/me");
  assert.equal(mobileBackendPath(["alarms", "12", "ack"]), "/alarms/12/ack");
});

test("mobileBackendPath: re-encodes each segment", () => {
  assert.equal(mobileBackendPath(["devices", "a b?c"]), "/devices/a%20b%3Fc");
});

test("mobileBackendPath: login and HMI receiver are not relayed", () => {
  assert.equal(mobileBackendPath(["auth", "login"]), null);
  assert.equal(mobileBackendPath(["AUTH", "Login"]), null);
  assert.equal(mobileBackendPath(["receiver"]), null);
  assert.equal(mobileBackendPath(["receiver", "commands"]), null);
});

test("mobileBackendPath: rejects empty and traversal segments", () => {
  assert.equal(mobileBackendPath([]), null);
  assert.equal(mobileBackendPath(["devices", ".."]), null);
  assert.equal(mobileBackendPath(["devices", ""]), null);
  assert.equal(mobileBackendPath(["devices", "a/b"]), null);
});
