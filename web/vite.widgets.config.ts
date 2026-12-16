import { existsSync } from "node:fs";
import { resolve } from "node:path";
import tailwindcss from "@tailwindcss/vite";
import viteReact from "@vitejs/plugin-react";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

export default defineConfig(({ mode }) => {
  if (mode !== "result" && mode !== "records" && mode !== "crystal")
    throw new Error("Expected result, records or crystal mode");
  const root = import.meta.dirname;
  const html = resolve(root, "widget", `${mode}.html`);
  const widget = `${mode}_widget.tsx`;
  const script = existsSync(resolve(root, "src/widgets", widget))
    ? `/src/widgets/${widget}`
    : `/src/${widget}`;
  const title = mode === "records" ? "构成记录" : "分析结果";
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
            ? `<!doctype html><html lang="zh-CN"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title></head><body><div id="root"></div><script type="module" src="${script}"></script></body></html>`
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
