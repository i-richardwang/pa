import { expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { LOCK } from "./magpie/components/ui/cromma/magpie-lock";

test("安装的 Cromma 组件和样式与 Magpie 发布清单一致", async () => {
  const base = fileURLToPath(new URL("./magpie/", import.meta.url));
  const files = await readdir(base, { recursive: true, withFileTypes: true });
  const installed = files.filter((file) => file.isFile() && !file.name.startsWith("."));
  expect(installed.length).toBeGreaterThan(0);
  for (const file of installed) {
    const path = join(file.parentPath, file.name);
    const key = relative(base, path).replaceAll(sep, "/");
    if (key === "components/ui/index.ts" || key === "components/ui/cromma/magpie-lock.ts") continue;
    expect(
      createHash("sha256")
        .update(await readFile(path))
        .digest("hex"),
      key,
    ).toBe(LOCK[key]);
  }
});
