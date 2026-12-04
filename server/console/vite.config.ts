import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// vite-plugin-singlefile 每次只构建单入口，build:console 须先构建登录页清空 dist，再以 --mode dashboard 追加构建。
export default defineConfig(({ mode }) => {
  const dashboard = mode === "dashboard";
  return {
    input: path.resolve(import.meta.dirname, dashboard ? "dashboard.html" : "index.html"),
    plugins: [react(), tailwindcss(), viteSingleFile()],
    resolve: {
      alias: {
        "@": path.resolve(import.meta.dirname, "src"),
        "@contracts": path.resolve(import.meta.dirname, "../src/contracts"),
        "@payload": path.resolve(import.meta.dirname, "../src/semantic_core/query_payload.ts"),
        "@charts": path.resolve(import.meta.dirname, "../src/presentation_core/chart_config.ts"),
        "@chart-spec": path.resolve(import.meta.dirname, "../src/presentation_core/chart_spec.ts"),
        "@channels": path.resolve(
          import.meta.dirname,
          "../src/presentation_core/chart_channels.ts",
        ),
        "@shape": path.resolve(import.meta.dirname, "../src/presentation_core/view_shape.ts"),
        "@format": path.resolve(import.meta.dirname, "../src/presentation_core/view_format.ts"),
        "@member": path.resolve(import.meta.dirname, "../src/semantic_core/member_name.ts"),
        "@time": path.resolve(import.meta.dirname, "../src/semantic_core/time_contract.ts"),
        "@query-feasibility": path.resolve(
          import.meta.dirname,
          "../src/semantic_core/query_feasibility.ts",
        ),
        "@canonical-json": path.resolve(
          import.meta.dirname,
          "../src/semantic_core/canonical_json.ts",
        ),
        "@semantic-analysis": path.resolve(
          import.meta.dirname,
          "../src/semantic_core/semantic_analysis.ts",
        ),
        "@view-preferences": path.resolve(
          import.meta.dirname,
          "../src/presentation_core/view_preferences.ts",
        ),
        "@data-capability-map": path.resolve(
          import.meta.dirname,
          "../src/presentation_core/data_capability_map.ts",
        ),
      },
    },
    build: {
      target: "es2022",
      // 基线低于 light-dark() 原生支持版本时 lightningcss 会降级为系统媒体查询，需与 widget/vite.config.ts 同步。
      cssTarget: ["chrome123", "safari17.5", "firefox120"],
      chunkSizeWarningLimit: 2048,
      emptyOutDir: !dashboard,
    },
  };
});
