import { realpathSync } from "node:fs";
import { realpath } from "node:fs/promises";
import { isAbsolute, relative, resolve, sep } from "node:path";

function assertInside(base: string, path: string, target: string) {
  const offset = relative(base, target);
  if (offset === ".." || offset.startsWith(`..${sep}`) || isAbsolute(offset))
    throw new Error(`Path outside root: ${path}`);
  return target;
}

export async function resolveInside(root: string, path: string) {
  const base = await realpath(root);
  if (isAbsolute(path)) throw new Error(`Expected relative path: ${path}`);
  return assertInside(base, path, await realpath(assertInside(base, path, resolve(base, path))));
}

export function resolveInsideSync(root: string, path: string) {
  const base = realpathSync(root);
  if (isAbsolute(path)) throw new Error(`Expected relative path: ${path}`);
  return assertInside(base, path, realpathSync(assertInside(base, path, resolve(base, path))));
}
