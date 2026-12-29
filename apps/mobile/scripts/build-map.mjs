/**
 * 웹의 시·도 경계(korea-provinces.json, 7.5MB)를 앱에 넣을 크기로 줄여 src/generated/koreaMap.json 을 만든다.
 * 이웃한 시·도의 경계선을 같이 단순화하므로 사이가 벌어지지 않는다. 작은 섬도 지우지 않는다.
 * 웹의 경계 파일이 바뀐 경우에만 `npm run build:map` 으로 다시 만든다.
 */
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const source = path.resolve(root, "../frontend/public/korea-provinces.json");

/** 시·도별로 경계선(본토와 섬)을 모은다 */
const toProvinces = (features) => {
  const byName = new Map();
  for (const { properties, geometry } of features) {
    const rings = geometry.type === "Polygon" ? geometry.coordinates : geometry.coordinates.flat();
    byName.set(properties.name, [...(byName.get(properties.name) ?? []), ...rings]);
  }
  return [...byName].map(([name, rings]) => ({ name, rings }));
};

/** 본토와 섬의 수 (안쪽 구멍은 세지 않는다) */
const countLands = (features) =>
  features.reduce(
    (sum, { geometry }) =>
      sum + (geometry.type === "Polygon" ? 1 : geometry.coordinates.length),
    0,
  );

const temp = mkdtempSync(path.join(tmpdir(), "pqms-map-"));
try {
  const simplified = path.join(temp, "map.json");
  execFileSync(
    "npx",
    [
      "--yes",
      "mapshaper@0.8.23",
      `"${source}"`,
      // 섬을 하나씩 나눠야 keep-shapes 가 작은 섬까지 지킨다
      "-explode",
      "-simplify visvalingam 2% keep-shapes",
      `-o "${simplified}"`,
    ],
    { shell: true, stdio: "inherit" },
  );
  const { features } = JSON.parse(readFileSync(simplified, "utf8"));
  // 약 10m 단위로 자른다. mapshaper 의 precision 은 작은 섬을 지워서 쓰지 않는다
  const round = (degrees) => Math.round(degrees * 1e4) / 1e4;
  const provinces = toProvinces(features).map(({ name, rings }) => ({
    name,
    rings: rings.map((ring) => ring.map((point) => point.map(round))),
  }));
  const before = countLands(JSON.parse(readFileSync(source, "utf8")).features);
  const after = countLands(features);
  if (after !== before) throw new Error(`섬이 사라졌습니다: ${before}개 → ${after}개`);
  const out = path.join(root, "src/generated/koreaMap.json");
  writeFileSync(out, `${JSON.stringify(provinces)}\n`);
  console.log(`${provinces.length}개 시·도, ${Math.round(readFileSync(out).length / 1024)}KB`);
} finally {
  rmSync(temp, { recursive: true, force: true });
}
