// git pathspec 的 `*` 匹配完整路径，故 `test_*` 需补带目录模式；各脚本按 PEP 723 独立由 uv run 执行。
import { $ } from "bun";

const root = Bun.fileURLToPath(new URL("../..", import.meta.url));
const patterns = ["test_*.py", "*/test_*.py", "*_test.py"];
const files = new Set<string>();
for (const pattern of patterns) {
  const listed = await $`git ls-files ${pattern}`.cwd(root).text();
  for (const line of listed.split("\n")) {
    const path = line.trim();
    if (path) files.add(path);
  }
}

if (files.size === 0) throw new Error("没有找到任何 Python 测试文件，检查范围为空");

const paths = [...files].sort();
console.log(`test:python → ${paths.join(" ")}`);

for (const path of paths) {
  const done = await $`uv run ${path}`.cwd(root).nothrow();
  if (done.exitCode !== 0) process.exit(done.exitCode);
}
