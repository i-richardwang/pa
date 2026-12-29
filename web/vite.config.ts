import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig, loadEnv } from "vite";

const nativeModules = ["@duckdb/node-api", "bun:sqlite"];

export const clientImportProtection = {
  // Start replaces its default file patterns when custom rules are present.
  files: [
    "**/*.server.*",
    "**/server/src/**",
    "**/src/server.ts",
    "**/packages/kernel/src/engine/**",
  ],
  excludeFiles: ["**/node_modules/**", "**/server/src/protocol/**"],
  specifiers: [/^@pa\/server(?:$|\/(?!console-protocol$))/],
};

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
    environments: {
      ssr: {
        // Start and the HTTP listener must share the same runtime and its migration paths.
        build: { rolldownOptions: { external: [/^@pa\/server(?:$|\/)/] } },
      },
      client: {
        build: {
          rolldownOptions: {
            output: {
              // Base UI 控件在模块初始化时读取共享依赖，跨包分块须保留执行顺序。
              strictExecutionOrder: true,
              codeSplitting: {
                includeDependenciesRecursively: false,
                groups: [
                  { name: "charts", test: /node_modules[/\\]echarts[/\\]/ },
                  { name: "graphics", test: /node_modules[/\\]zrender[/\\]/ },
                  {
                    name: "controls",
                    test: /node_modules[/\\](?:@(?:base|floating)-ui|tailwind-merge)[/\\]/,
                  },
                  { name: "zod", test: /node_modules[/\\]zod[/\\]/ },
                  { name: "kernel-protocol", test: /packages[/\\]kernel[/\\]/ },
                  { name: "console-protocol", test: /server[/\\]src[/\\]protocol[/\\]/ },
                  { name: "result-view", test: /packages[/\\]result-view[/\\]/ },
                ],
              },
            },
          },
        },
      },
    },
    ssr: {
      external: ["@pa/server", ...nativeModules],
      optimizeDeps: { exclude: nativeModules },
    },
    optimizeDeps: { exclude: nativeModules },
    plugins: [
      tailwindcss(),
      tanstackStart({
        importProtection: {
          behavior: "error",
          client: clientImportProtection,
        },
      }),
      viteReact(),
    ],
  };
});
