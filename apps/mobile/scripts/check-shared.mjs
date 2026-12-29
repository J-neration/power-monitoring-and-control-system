/**
 * src/shared 는 웹(apps/frontend/src)의 상태 판정·검색 규칙을 그대로 복사한 것이다.
 * 한쪽만 고치면 웹과 앱이 다른 상태를 보여주므로, 내용이 다르면 실패한다.
 * src/generated/koreaMapRules.ts 는 웹 지도(KoreaMap.tsx) 안의 좌표표·묶기·색 규칙만 뽑은 것이라 같이 확인한다.
 * 웹 쪽을 고친 뒤 `npm run sync:shared` 로 다시 복사한다.
 */
import { copyFileSync, existsSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const shared = path.join(root, "src/shared");
const web = path.resolve(root, "../frontend/src");
const write = process.argv.includes("--write");

const files = readdirSync(shared, { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => path.relative(shared, path.join(entry.parentPath, entry.name)));
const read = (file) => readFileSync(file, "utf8").replace(/\r\n/g, "\n");

const different = files.filter(
  (file) => read(path.join(shared, file)) !== read(path.join(web, file)),
);

/** 웹 지도에서 화면과 관계없는 앞부분(GEO_TO_REGION ~ resolveCoords)과 RegionStats 를 뽑는다. */
const extractMapRules = () => {
  const source = read(path.join(web, "components/Dashboard/KoreaMap.tsx"));
  const between = (start, end) => {
    const from = source.indexOf(start);
    const to = source.indexOf(end, from);
    if (from < 0 || to < 0) throw new Error(`KoreaMap.tsx 에서 "${start}" ~ "${end}" 를 찾지 못했습니다.`);
    return source.slice(from, to);
  };
  const rules = between("const GEO_TO_REGION", "const INITIAL_CENTER");
  // 앱은 다수 상태(majority)·이상 여부(hasFault)를 쓰지 않는다
  const stats = between("type RegionStats", "type Props").replace(/^ {2}(majority|hasFault):.*\n/gm, "");
  return [
    "// 웹 KoreaMap.tsx 에서 자동으로 뽑은 파일. 직접 고치지 말고 npm run sync:shared 로 만든다.",
    'import { STATUS_PRIORITY } from "../shared/lib/deviceStatus";',
    'import type { DeviceStatus, Site } from "../shared/types/site";',
    "",
    `${rules}${stats}`.replace(/^(const|function|type) /gm, "export $1 ").trimEnd(),
    "",
  ].join("\n");
};
const mapRulesFile = path.join(root, "src/generated/koreaMapRules.ts");
const mapRules = extractMapRules();
const mapRulesDiffer = !existsSync(mapRulesFile) || read(mapRulesFile) !== mapRules;

if (write) {
  if (mapRulesDiffer) writeFileSync(mapRulesFile, mapRules);
  for (const file of different) copyFileSync(path.join(web, file), path.join(shared, file));
  console.log(`복사함: ${different.length + Number(mapRulesDiffer)}개`);
} else if (different.length > 0 || mapRulesDiffer) {
  if (mapRulesDiffer) different.push("components/Dashboard/KoreaMap.tsx");
  console.error(`웹과 다릅니다: ${different.join(", ")}\nnpm run sync:shared 로 맞추세요.`);
  process.exit(1);
}
