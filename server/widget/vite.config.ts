import path from "node:path";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

// MCP Apps 沙箱 iframe 默认禁止外链，须用 viteSingleFile 将 JS/CSS 内联为单 HTML
export default defineConfig({
  plugins: [react(), tailwindcss(), viteSingleFile()],
  resolve: {
    // 使用 @widget 而非裸 @，避免与宿主构建的别名冲突
    alias: {
      "@widget": path.resolve(import.meta.dirname, "src"),
      "@payload": path.resolve(import.meta.dirname, "../src/semantic_core/query_payload.ts"),
      "@records": path.resolve(
        import.meta.dirname,
        "../src/contracts/record_projection_contract.ts",
      ),
      "@charts": path.resolve(import.meta.dirname, "../src/presentation_core/chart_config.ts"),
      "@presentation-guard": path.resolve(
        import.meta.dirname,
        "../src/presentation_core/presentation_guard.ts",
      ),
      "@product": path.resolve(import.meta.dirname, "../src/contracts/product_metadata.ts"),
    },
  },
  build: {
    target: "es2022",
    // 指定支持 light-dark() 的浏览器基线，避免 lightningcss 将其降级为 prefers-color-scheme 而破坏宿主主题切换
    cssTarget: ["chrome123", "safari17.5", "firefox120"],
    chunkSizeWarningLimit: 2048,
  },
});
