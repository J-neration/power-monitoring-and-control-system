/**
 * src/shared 는 웹(apps/frontend/src)의 상태 판정·검색 규칙을 그대로 복사한 것이다.
 * 한쪽만 고치면 웹과 앱이 다른 상태를 보여주므로, 내용이 다르면 실패한다.
 * 웹 쪽을 고친 뒤 `npm run sync:shared` 로 다시 복사한다.
 */
import { copyFileSync, readFileSync, readdirSync } from "node:fs";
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
if (write) {
  for (const file of different) copyFileSync(path.join(web, file), path.join(shared, file));
  console.log(`복사함: ${different.length}개`);
} else if (different.length > 0) {
  console.error(`웹과 다릅니다: ${different.join(", ")}\nnpm run sync:shared 로 맞추세요.`);
  process.exit(1);
}
