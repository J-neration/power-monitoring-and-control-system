/**
 * EAS Update 올리기: node scripts/publish-update.mjs <preview-dev|production> ["메시지"]
 *
 * 앱이 붙을 서버(EXPO_PUBLIC_WEB_ORIGIN)와 앱 종류(APP_VARIANT)는 업데이트를 만들 때 코드에 박힌다.
 * 그래서 빌드와 똑같은 값을 eas.json 의 빌드 설정(env, extends 포함)에서 읽어 넣는다.
 * 이 값 없이 `eas update` 를 바로 돌리면 앱이 "내 PC(4000)" 로 붙어 버리므로, 업데이트는 꼭 이 스크립트로 올린다.
 * GitHub Actions(.github/workflows/mobile-update.yml)도 이 스크립트를 쓴다.
 */
import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const [profileName, ...messageParts] = process.argv.slice(2);
const eas = JSON.parse(readFileSync(path.join(root, "eas.json"), "utf8"));

/** extends 를 따라가며 env·channel 을 합친다 (가까운 쪽이 이긴다) */
function resolveProfile(name, seen = new Set()) {
  const profile = eas.build?.[name];
  if (!profile || seen.has(name)) return null;
  seen.add(name);
  const base = profile.extends ? resolveProfile(profile.extends, seen) ?? {} : {};
  return { channel: profile.channel ?? base.channel, env: { ...base.env, ...profile.env } };
}

const profile = profileName ? resolveProfile(profileName) : null;
if (!profile?.channel || !profile.env.EXPO_PUBLIC_WEB_ORIGIN) {
  console.error(
    `사용법: node scripts/publish-update.mjs <빌드 설정 이름> ["메시지"]\n` +
      `eas.json 의 build 에서 channel 과 EXPO_PUBLIC_WEB_ORIGIN 이 있는 설정을 고른다 (예: preview-dev, production).`,
  );
  process.exit(1);
}

const message = messageParts.join(" ") || `${profileName} 업데이트`;
// 빌드 설정에 없는 값은 비워서, 내 PC 의 .env.local 같은 값이 섞이지 않게 한다
const env = { ...process.env, APP_VARIANT: "", EXPO_PUBLIC_API_BASE: "", ...profile.env, EXPO_NO_DOTENV: "1" };

console.log(`채널 ${profile.channel} · 서버 ${profile.env.EXPO_PUBLIC_WEB_ORIGIN} · 앱 ${profile.env.APP_VARIANT || "운영"}`);
const result = spawnSync(
  "npx",
  [
    "--yes",
    "eas-cli@latest",
    "update",
    "--channel",
    profile.channel,
    // EAS 서버에 둔 환경 변수 묶음 (지금은 비어 있다). 빌드 때와 같은 이름을 쓴다
    "--environment",
    profileName === "production" ? "production" : "preview",
    "--message",
    message,
    "--non-interactive",
  ],
  { cwd: root, env, stdio: "inherit", shell: process.platform === "win32" },
);
process.exit(result.status ?? 1);
