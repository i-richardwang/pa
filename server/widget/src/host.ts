import { deliverExport, resolveExportDelivery, type ExportDelivery } from "./host_actions.js";
import type { PresentationBlock } from "@charts";
import type { ExportResourceLink, QueryPayload } from "@payload";
import { deliverAnalysisResult, firstText, type ToolResult } from "./result_delivery.js";
import { createAnalysisLoader } from "./analysis_loader.js";
import {
  applyHostContext,
  connectFailure,
  createHostApp,
  createHostStore,
  HOST_SHELL_INITIAL,
  type HostShellState,
  requestFullscreen as requestShellFullscreen,
} from "./host_shell.js";

export type HostState = HostShellState & {
  payload: QueryPayload | null;
  presentation: PresentationBlock | null;
  exportResource: ExportResourceLink | null;
  status: string;
  exportDelivery: ExportDelivery | null;
};

export const WAITING_STATUS = "等待查询结果…";

const EMPTY_RESULT = {
  payload: null,
  presentation: null,
  exportResource: null,
  exportDelivery: null,
} satisfies Partial<HostState>;

const store = createHostStore<HostState>({
  ...HOST_SHELL_INITIAL,
  ...EMPTY_RESULT,
  status: WAITING_STATUS,
});

export const useHostState = store.use;

const app = createHostApp();

function applyResult(result: ToolResult): boolean {
  const delivered = deliverAnalysisResult(result);
  if (!delivered.ok) {
    store.set({ ...EMPTY_RESULT, status: delivered.error });
    return false;
  }
  store.set({
    payload: delivered.payload,
    presentation: delivered.presentation,
    exportResource: delivered.exportResource,
    exportDelivery: resolveExportDelivery(app, delivered.exportResource ?? undefined) ?? null,
  });
  return true;
}

const analysisLoader = createAnalysisLoader({
  call: async (viewId) =>
    (await app.callServerTool({
      name: "load_analysis_card",
      arguments: { view_id: viewId },
    })) as ToolResult,
  apply: applyResult,
  waiting: () => store.set({ ...EMPTY_RESULT, status: WAITING_STATUS }),
  fail: (status) => store.set({ ...EMPTY_RESULT, status }),
});

export const requestFullscreen = (): Promise<void> => requestShellFullscreen(app, store);

export async function runExport(resource: ExportResourceLink | null): Promise<void> {
  await deliverExport(app, resource ?? undefined);
}

export async function connectHost(): Promise<void> {
  // MCP Apps 要求 onteardown 必须在 connect() 之前注册
  app.onteardown = async () => {
    analysisLoader.close();
    store.clear();
    return {};
  };
  app.addEventListener("toolinput", (params) => analysisLoader.receive(params.arguments));
  app.addEventListener("toolresult", (params) => {
    const result = params as ToolResult;
    if (result.isError && !store.get().payload) {
      store.set({ status: firstText(result.content) ?? "无法打开分析结果卡。" });
      return;
    }
    analysisLoader.receive(result.structuredContent);
  });
  app.addEventListener("toolcancelled", () => {
    if (!store.get().payload) store.set({ status: "查询已取消。" });
  });
  app.addEventListener("hostcontextchanged", (ctx) => applyHostContext(store, ctx));
  try {
    await app.connect();
    applyHostContext(store, app.getHostContext());
    store.set({
      exportDelivery: resolveExportDelivery(app, store.get().exportResource ?? undefined) ?? null,
    });
    await analysisLoader.connect();
  } catch (error) {
    store.set({ ...EMPTY_RESULT, status: connectFailure(error) });
  }
}
