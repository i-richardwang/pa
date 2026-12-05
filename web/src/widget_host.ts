import { App } from "@modelcontextprotocol/ext-apps/app-with-deps";
import { useEffect, useState } from "react";
import { recordsPage } from "@pa/semantic";
export function useWidgetHost<T>(name: string, parse: (raw: unknown) => T) {
  const [payload, setPayload] = useState<T>(),
    [args, setArgs] = useState<Record<string, unknown>>(),
    [error, setError] = useState<unknown>(),
    [app] = useState(() => new App({ name, version: "0.2.0" }, {}));
  useEffect(() => {
    app.ontoolinput = (p) => setArgs(p.arguments);
    app.ontoolresult = (p) => {
      if (p.isError) {
        setPayload(undefined);
        setError("无法读取卡片，请重新运行查询。");
      } else {
        try {
          setPayload(parse(p._meta?.payload));
          setError(undefined);
        } catch {
          setPayload(undefined);
          setError("无法识别卡片数据，请重新运行查询。");
        }
      }
    };
    const theme = (value?: string) => {
      if (value === "light" || value === "dark") document.documentElement.style.colorScheme = value;
    };
    app.onhostcontextchanged = (ctx) => theme(ctx.theme);
    app
      .connect()
      .then(() => theme(app.getHostContext()?.theme))
      .catch(setError);
    return () => {
      void app.close();
    };
  }, [app, parse]);
  return { payload, args, error, app };
}
export async function inspect(app: App, args: Record<string, unknown>, signal: AbortSignal) {
  const r = await app.callServerTool({ name: "inspect_records", arguments: args }, { signal });
  const parsed = recordsPage.safeParse(r._meta?.payload);
  if (r.isError || !parsed.success) throw new Error("无法读取此单元格的记录。");
  return parsed.data;
}
