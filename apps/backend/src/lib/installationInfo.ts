import { createHash } from "node:crypto";

/**
 * HMI 메인화면 표시용 설치 정보 (현장명 / 설치지점명 / 품목명).
 *
 * 잘 바뀌지 않는 값이라 10분 텔레메트리 ACK 에는 내용 대신 짧은 `infoVer`(8자리 hex)만 싣는다.
 * HMI 는 자기 플래시에 저장한 infoVer 와 다를 때만 GET /receiver/info 로 내용을 받아간다.
 *
 * infoVer 는 내용으로 만든 해시라 DB 에 버전 컬럼이 없다:
 * 이름을 고치든, ICCID 를 다른 설치지점에 옮기든 내용이 바뀌면 값이 저절로 바뀐다.
 */
export type InstallationInfo = {
  infoVer: string;
  siteName: string;
  label: string;
  moduleName: string;
};

export const installationInfo = (src: {
  siteName?: string | null;
  label?: string | null;
  moduleName?: string | null;
}): InstallationInfo => {
  // HMI 에서 null 처리를 하지 않도록 빈 문자열로 보낸다.
  const siteName = src.siteName?.trim() ?? "";
  const label = src.label?.trim() ?? "";
  const moduleName = src.moduleName?.trim() ?? "";
  const infoVer = createHash("sha1")
    .update(`${siteName}\u0000${label}\u0000${moduleName}`, "utf8")
    .digest("hex")
    .slice(0, 8);
  return { infoVer, siteName, label, moduleName };
};
