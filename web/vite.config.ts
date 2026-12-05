import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const nativeModules = ["@duckdb/node-api", "bun:sqlite", "node:sqlite"];

export default defineConfig(({ command, mode }) => {
  if (command === "serve") {
    const root = resolve(import.meta.dirname, "..");
    const env = { ...loadEnv(mode, root, ""), ...loadEnv(mode, import.meta.dirname, "") };
    for (const [key, value] of Object.entries(env)) process.env[key] ??= value;
    for (const [key, fallback] of Object.entries({
      PA_SEMANTIC_PACKAGE_DIR: "demo",
      PA_SEMANTIC_DATA_DIR: "data/demo_semantic_data",
      PA_SERVER_DATA_DIR: "data/state",
      PA_WEB_DIR: "web/dist",
    }))
      process.env[key] = resolve(root, process.env[key] || fallback);
  }
  return {
    resolve: { tsconfigPaths: true },
    build: {
      // 基线低于 light-dark() 原生支持版本时 lightningcss 会降级为系统媒体查询，需与 vite.widgets.config.ts 同步。
      cssTarget: ["chrome123", "safari17.5", "firefox120"],
    },
    ssr: {
      // The HTTP listener and Start must close the same runtime singleton.
      external: ["@pa/server", ...nativeModules],
      optimizeDeps: { exclude: nativeModules },
    },
    optimizeDeps: { exclude: nativeModules },
    plugins: [
      tailwindcss(),
      tanstackStart({
        importProtection: {
          behavior: "error",
          client: {
            specifiers: [/^@pa\/server(?:\/|$)/],
            files: ["**/server/src/**", "**/src/server.ts"],
          },
        },
      }),
      viteReact(),
    ],
  };
});
