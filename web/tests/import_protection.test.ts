import { expect, test } from "bun:test";
import { createFilter } from "vite";
import { clientImportProtection } from "../vite.config.ts";

test("Start keeps server modules out of the client and permits browser protocols", () => {
  const { files, excludeFiles, specifiers } = clientImportProtection;
  const blocked = createFilter(files, excludeFiles, { resolve: false });
  for (const path of [
    "/pa/web/src/lib/session.server.ts",
    "/pa/web/src/routes/account.server.tsx",
    "/pa/web/src/server.ts",
    "/pa/server/src/runtime.ts",
    "/pa/packages/kernel/src/engine/query.ts",
  ])
    expect(blocked(path), path).toBe(true);
  for (const path of [
    "/pa/web/src/lib/session.ts",
    "/pa/server/src/protocol/index.ts",
    "/pa/packages/kernel/src/protocol/index.ts",
    "/pa/node_modules/example/index.server.js",
  ])
    expect(blocked(path), path).toBe(false);
  const denied = createFilter(specifiers);
  expect(denied("@pa/server")).toBe(true);
  expect(denied("@pa/server/runtime")).toBe(true);
  expect(denied("@pa/server/console-protocol")).toBe(false);
});
