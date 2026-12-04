import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";
import { viteSingleFile } from "vite-plugin-singlefile";
export default defineConfig(({ mode }) => {
  const widget = mode === "result" || mode === "records";
  return {
    plugins: [
      react(),
      tailwindcss(),
      ...(widget ? [viteSingleFile({ useRecommendedBuildConfig: false })] : []),
    ],
    build: {
      cssTarget: ["chrome123", "safari17.5", "firefox120"],
      emptyOutDir: !widget,
      ...(widget
        ? {
            cssCodeSplit: false,
            assetsInlineLimit: Infinity,
            rolldownOptions: { input: `widget/${mode}.html`, output: { codeSplitting: false } },
          }
        : {
            rolldownOptions: {
              output: {
                codeSplitting: {
                  groups: [
                    { name: "drawing", test: /[/\\]zrender[/\\]/ },
                    { name: "charts", test: /[/\\]echarts[/\\]/ },
                    { name: "react", test: /[/\\](?:react|react-dom|scheduler)[/\\]/ },
                  ],
                },
              },
            },
          }),
    },
  };
});
