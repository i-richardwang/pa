// 固定使用本包 tsc（避免 bunx 下载不同大版本）；根目录按脚本路径推算（pre-commit 下 GIT_DIR 会干扰 rev-parse）。
import { $ } from "bun";

const tests = process.argv.includes("--tests");
const tsc = Bun.fileURLToPath(new URL("../node_modules/.bin/tsc", import.meta.url));
const root = Bun.fileURLToPath(new URL("../..", import.meta.url));
const pattern = "*tsconfig*.json"; // 用变量传入，避免 bun shell 把它当作本地 glob 展开
const all = (await $`git ls-files ${pattern}`.cwd(root).text())
  .split("\n")
  .map((line) => line.trim())
  .filter(Boolean);

if (all.length === 0) throw new Error("没有找到任何 tsconfig，检查范围为空");

const projects = all.filter((path) => path.endsWith("tsconfig.test.json") === tests);
console.log(`typecheck${tests ? ":tests" : ""} → ${projects.join(" ")}`);

for (const project of projects) {
  const done = await $`${tsc} -p ${root}/${project} --noEmit`.nothrow();
  if (done.exitCode !== 0) process.exit(done.exitCode);
}
