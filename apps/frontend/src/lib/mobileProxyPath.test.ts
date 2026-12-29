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
  assert.equal(mobileBackendPath(["receiver"], "POST"), null);
  assert.equal(mobileBackendPath(["receiver", "commands"]), null); // HMI 명령 폴링
  assert.equal(mobileBackendPath(["receiver", "commands", "ack"], "POST"), null);
  assert.equal(mobileBackendPath(["receiver", "settings"], "POST"), null);
  assert.equal(mobileBackendPath(["receiver", "ota", "status"], "POST"), null); // HMI OTA 보고
  assert.equal(mobileBackendPath(["receiver", "ota", "file", "abc"]), null); // HMI 다운로드
});

test("mobileBackendPath: admin command / fault / OTA routes under /receiver are relayed", () => {
  assert.equal(mobileBackendPath(["receiver", "commands", "create"], "POST"), "/receiver/commands/create");
  assert.equal(mobileBackendPath(["receiver", "commands", "c1", "cancel"], "POST"), "/receiver/commands/c1/cancel");
  assert.equal(mobileBackendPath(["receiver", "commands", "c1"], "GET"), "/receiver/commands/c1");
  assert.equal(mobileBackendPath(["receiver", "commands", "history"], "GET"), "/receiver/commands/history");
  assert.equal(mobileBackendPath(["receiver", "faults"], "GET"), "/receiver/faults");
  assert.equal(mobileBackendPath(["receiver", "ota", "status"], "GET"), "/receiver/ota/status");
  assert.equal(mobileBackendPath(["receiver", "ota", "files"], "POST"), "/receiver/ota/files");
  assert.equal(mobileBackendPath(["receiver", "ota", "files", "f1"], "DELETE"), "/receiver/ota/files/f1");
  // 메서드가 다르면 막는다
  assert.equal(mobileBackendPath(["receiver", "commands", "c1"], "DELETE"), null);
  assert.equal(mobileBackendPath(["receiver", "faults"], "POST"), null); // HMI Fault 보고
});

test("mobileBackendPath: rejects empty and traversal segments", () => {
  assert.equal(mobileBackendPath([]), null);
  assert.equal(mobileBackendPath(["devices", ".."]), null);
  assert.equal(mobileBackendPath(["devices", ""]), null);
  assert.equal(mobileBackendPath(["devices", "a/b"]), null);
});
