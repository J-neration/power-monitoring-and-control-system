import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { installationInfo } from "./installationInfo.js";

describe("installationInfo", () => {
  it("returns empty strings instead of null and an 8-char hex version", () => {
    const info = installationInfo({ siteName: "송도 크리스탈자이", label: "102동 전기실", moduleName: null });
    assert.equal(info.moduleName, "");
    assert.match(info.infoVer, /^[0-9a-f]{8}$/);
  });

  it("keeps the same version for the same content (trim ignored)", () => {
    const a = installationInfo({ siteName: "A", label: "B", moduleName: "C" });
    const b = installationInfo({ siteName: " A ", label: "B", moduleName: "C " });
    assert.equal(a.infoVer, b.infoVer);
  });

  it("changes the version when any field changes, including moving text between fields", () => {
    const base = installationInfo({ siteName: "A", label: "B", moduleName: "C" }).infoVer;
    assert.notEqual(installationInfo({ siteName: "A", label: "B", moduleName: "D" }).infoVer, base);
    assert.notEqual(installationInfo({ siteName: "A", label: "X", moduleName: "C" }).infoVer, base);
    assert.notEqual(installationInfo({ siteName: "AB", label: "", moduleName: "C" }).infoVer, base);
  });
});
