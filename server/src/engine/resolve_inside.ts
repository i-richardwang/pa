import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";
export async function resolveInside(root: string, path: string) {
  const base = await realpath(root);
  if (isAbsolute(path)) throw new Error(`Expected relative path: ${path}`);
  const inside = (target: string) => {
    const offset = relative(base, target);
    if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset))
      throw new Error(`Path outside root: ${path}`);
    return target;
  };
  return inside(await realpath(inside(resolve(base, path))));
}
