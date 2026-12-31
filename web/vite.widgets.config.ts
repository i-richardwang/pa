import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/** Builds the single MCP App card, `dist/widget/crystal.html`, as one self-contained file. */
export default defineConfig(() => {
  const root = import.meta.dirname;
  const html = resolve(root, "widget", "crystal.html");
  return {
    root,
    resolve: { tsconfigPaths: true },
    plugins: [
      {
        name: "pa-widget-entry",
        enforce: "pre",
        resolveId: (id) => (id === html ? html : null),
        load: (id) =>
          id === html
            ? `<!doctype html><html lang="zh-CN" data-style="cromma"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>分析结果</title></head><body><div id="root"></div><script type="module" src="/src/widgets/crystal_widget.tsx"></script></body></html>`
            : null,
      },
      tailwindcss(),
      viteReact(),
      viteSingleFile({ useRecommendedBuildConfig: false }),
    ],
    build: {
      // 保留原生 light-dark()，确保宿主下发亮/暗主题时 tokens.css 实时生效。
      cssTarget: ["chrome123", "safari17.5", "firefox120"],
      emptyOutDir: false,
      copyPublicDir: false,
      cssCodeSplit: false,
      assetsInlineLimit: Infinity,
      rolldownOptions: { input: html, output: { codeSplitting: false } },
    },
  };
});
