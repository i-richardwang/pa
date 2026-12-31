import type { App } from "@modelcontextprotocol/ext-apps";
import {
  type CardHostContext,
  type CardPayload,
  CardPayloadSchema,
  RecordCellsSchema,
  type RecordCell,
  parseConsoleRunUrl,
  consoleAttributionUrl,
  isAttributionId,
  canonical,
  type CrystalBoxPayload,
  isAttribution,
  PRODUCT_NAME,
  recordLink,
  recordTarget,
  type RankingConflict,
} from "@pa/kernel/protocol";
import {
  type AttributionFocus,
  type CardHost,
  type CardVisit,
  cardVisit,
  type DrillHistoryEntry,
} from "@pa/result-view";
import { createRequestCoordinator, isAbortError } from "#/lib/request_coordinator";
import {
  type BrowserDownload,
  cardArguments,
  type CrystalActionHost,
  crystalToolError,
  type Delivered,
  deliverAttribution,
  deliverBaseline,
  deliverCard,
  deliverCsv,
  deliverDimensionValues,
  deliverMetricRecipe,
  extractErrorMessage,
  rankingConflict,
  refusesCard,
  saveCsv,
  widgetContextFrom,
  widgetTokenFrom,
} from "./crystal_actions.ts";
import {
  type ConnectHostShellHandlers,
  createHostStore,
  HOST_SHELL_INITIAL,
  type HostShellState,
  toggleFullscreen,
} from "./host_shell.ts";

export const SILENT_STATUS = "已完成一步中间查询，结果供回答使用";
export const WAITING_STATUS = "等待分析结果…";
export const EXPORTING_NOTICE = "正在导出 CSV…";

type ContextSync =
  | { status: "pending" }
  | { status: "unsupported" | "unconfirmed"; reference: string }
  | null;

type CrystalWidgetState = HostShellState & {
  payload: CardPayload | null;
  records?: RecordCell[];
  /** Explicit presentation-layer visit for a CrystalBoxPayload (null for attributions or empty). */
  visit: CardVisit | null;
  context: CardHostContext | null;
  attributionUrl?: string;
  /** Authorizes this card's tool calls when the host can relay them. */
  widgetToken: string | null;
  /** Counts the results the conversation delivered; an edit of the card on screen keeps it. */
  delivery: number;
  status: string;
  error: string | null;
  busy: boolean;
  actionError: string | null;
  refusal: string | null;
  actionNotice: string | null;
  contextSync: ContextSync;
};

const CARD_RESET = {
  records: undefined,
  attributionUrl: undefined,
  context: null,
  widgetToken: null,
  refusal: null,
  busy: false,
  actionError: null,
  actionNotice: null,
} satisfies Partial<CrystalWidgetState>;

type CrystalCardApp = CrystalActionHost &
  Pick<App, "callServerTool" | "requestDisplayMode"> &
  Partial<Pick<App, "openLink" | "updateModelContext">>;

// query.from takes the main run even while the reader is looking at its breakdown.
type ResultReference = { run_id: string; attribution?: AttributionFocus };

function referenceOf(payload: CardPayload): ResultReference {
  if (!isAttribution(payload)) return { run_id: payload.run_id };
  return {
    run_id: payload.base_run_id,
    attribution: {
      run_id: payload.run_id,
      measure: payload.measure.key,
      dimension: payload.dimensions[0]?.key,
    },
  };
}

function referenceText({ run_id, attribution }: ResultReference): string {
  const main = `${PRODUCT_NAME} 当前分析结果（run_id: ${run_id}）`;
  if (!attribution) return main;
  const { run_id: id, measure, dimension } = attribution;
  return `${main}，归因拆解（${id}，指标 ${measure}${dimension ? `，维度 ${dimension}` : ""}）`;
}

function serverToken({ capabilities, widgetToken }: CrystalWidgetState) {
  return capabilities?.serverTools ? widgetToken : null;
}

/** The card of one MCP conversation: what is on screen, and every request made for it. */
export function createCrystalCard(
  app: CrystalCardApp,
  {
    copyText,
    download,
  }: { copyText: (text: string) => Promise<boolean>; download: BrowserDownload },
) {
  const store = createHostStore<CrystalWidgetState>({
    ...HOST_SHELL_INITIAL,
    payload: null,
    visit: null,
    delivery: 0,
    status: WAITING_STATUS,
    contextSync: null,
    error: null,
    ...CARD_RESET,
  });
  const reruns = createRequestCoordinator();
  const exports = createRequestCoordinator();
  const updates = createRequestCoordinator();
  let delivered: ResultReference | null = null;
  let displayed: ResultReference | null = null;
  let onAttributionChange: CardHost["onAttributionChange"];
  /** Its current handle lives as long as the card on screen, and carries the card's own reads. */
  const cards = createRequestCoordinator();
  let onScreen = cards.begin();

  // Only user changes to this view supply new context. A reference never carries
  // rows, names, filters or widget credentials, and never speaks for the user.
  async function publish(reference: ResultReference) {
    if (canonical(displayed) === canonical(reference)) return;
    const update = updates.begin();
    if (!update) return;
    displayed = reference;
    const formats = store.get().capabilities?.updateModelContext;
    const params = formats?.structuredContent
      ? { structuredContent: reference }
      : formats?.text
        ? { content: [{ type: "text" as const, text: referenceText(reference) }] }
        : undefined;
    if (!params || !app.updateModelContext) {
      store.set({
        contextSync:
          canonical(reference) === canonical(delivered)
            ? null
            : { status: "unsupported", reference: referenceText(reference) },
      });
      return;
    }
    store.set({ contextSync: { status: "pending" } });
    try {
      await app.updateModelContext(params, { signal: update.signal });
      if (updates.isCurrent(update)) store.set({ contextSync: null });
    } catch {
      // A lost reply tells us nothing about what the host applied, even on return to the original.
      if (updates.isCurrent(update))
        store.set({ contextSync: { status: "unconfirmed", reference: referenceText(reference) } });
    }
  }

  /** Puts a card, or none, on screen: whatever was asked for the previous one ends with it. */
  function show(
    next: Partial<CrystalWidgetState> & Pick<CrystalWidgetState, "payload">,
    source: "conversation" | "edit" = "conversation",
  ): void {
    for (const requests of [reruns, exports]) requests.invalidate();
    const screen = cards.begin();
    onScreen = screen;
    const base = next.payload && referenceOf(next.payload);
    onAttributionChange =
      base && screen
        ? (focus) => {
            if (!cards.isCurrent(screen)) return;
            if (focus) {
              const { run_id, measure, dimension } = focus;
              void publish({ run_id: base.run_id, attribution: { run_id, measure, dimension } });
            } else {
              void publish(base);
            }
          }
        : undefined;
    if (source === "conversation") {
      updates.invalidate();
      delivered = base;
      displayed = base;
    }
    const visit =
      next.visit !== undefined
        ? next.visit
        : next.payload && !isAttribution(next.payload)
          ? cardVisit(next.payload)
          : null;
    store.set({
      ...CARD_RESET,
      ...next,
      visit,
      ...(source === "conversation" && { contextSync: null }),
    });
    if (source === "edit" && base) void publish(base);
  }
  function fail(message: string): void {
    show({ payload: null, error: message, status: message });
  }

  /**
   * Calls an app tool for the card on screen, or for the one behind the attribution on screen; a
   * failed delivery rejects with its message.
   */
  async function callCardTool<T>(
    name: string,
    deliver: (result: Awaited<ReturnType<App["callServerTool"]>>) => Delivered<T>,
    signal: AbortSignal,
    extra?: Record<string, unknown>,
  ): Promise<T> {
    const current = store.get();
    const { payload } = current;
    const widgetToken = serverToken(current);
    const screen = onScreen;
    if (!payload || !widgetToken || !screen) throw new Error("卡片已不在当前页面。");
    const cardId = isAttribution(payload) ? payload.base_run_id : payload.run_id;
    const result = await app.callServerTool(
      { name, arguments: cardArguments(cardId, widgetToken, extra) },
      { signal: AbortSignal.any([signal, screen.signal]) },
    );
    if (signal.aborted || !cards.isCurrent(screen)) {
      throw new DOMException("The operation was aborted.", "AbortError");
    }
    const delivered = deliver(result);
    if (delivered.ok) return delivered.value;
    // A refusal retires server actions only. The console checks its own viewer on navigation.
    if (refusesCard(result)) store.set({ widgetToken: null, refusal: delivered.error });
    throw new Error(delivered.error);
  }

  type Replacement =
    | { payload: CrystalBoxPayload; context: CardHostContext | null; widgetToken: string | null }
    | { ranking: RankingConflict };

  /** Keep the on-screen card and its token until a replacement is ready. */
  async function replace(
    ask: (signal: AbortSignal) => Promise<Replacement>,
    failure: string,
    choose?: (conflict: RankingConflict) => void,
    nextDrillPath?: (next: CrystalBoxPayload) => readonly DrillHistoryEntry[],
  ): Promise<void> {
    const handle = reruns.begin();
    if (!handle) return;
    store.set({ busy: true, actionError: null, actionNotice: null });
    try {
      const next = await ask(handle.signal);
      if (!reruns.isCurrent(handle)) return;
      if ("ranking" in next) {
        store.set({ busy: false });
        choose?.(next.ranking);
      } else {
        const visit = cardVisit(next.payload, nextDrillPath?.(next.payload) ?? []);
        show({ ...next, visit }, "edit");
      }
    } catch (error) {
      if (isAbortError(error, handle.signal) || !reruns.isCurrent(handle)) return;
      store.set({
        busy: false,
        actionError: store.get().refusal ? null : extractErrorMessage(error, failure),
      });
    }
  }

  const rerunCard: NonNullable<CardHost["edit"]> = (patch, choose, nextDrillPath) =>
    void replace(
      (signal) =>
        callCardTool<Replacement>(
          "rerun_card",
          (result) => {
            const ranking = choose && rankingConflict(result);
            if (ranking) return { ok: true, value: { ranking } };
            const card = deliverCard(result);
            return card.ok
              ? {
                  ok: true,
                  value: {
                    payload: card.value,
                    context: widgetContextFrom(result),
                    widgetToken: widgetTokenFrom(result),
                  },
                }
              : card;
          },
          signal,
          { ...patch },
        ),
      "无法按新条件重算卡片。",
      choose,
      nextDrillPath,
    );

  const explain: CardHost["explain"] = (input, signal) =>
    callCardTool("explain_card", deliverAttribution, signal, input);

  async function exportCsv(): Promise<void> {
    const handle = exports.begin();
    if (!handle) return;
    store.set({ actionError: null, actionNotice: EXPORTING_NOTICE });
    try {
      const csv = await callCardTool("export_csv", deliverCsv, handle.signal);
      if (!exports.isCurrent(handle)) return;
      const delivery = await saveCsv(app, csv, download);
      if (exports.isCurrent(handle))
        store.set({
          actionNotice:
            delivery === "host"
              ? `已导出 ${csv.filename}`
              : `已开始下载；没收到可到 ${PRODUCT_NAME} 导出`,
        });
    } catch (error) {
      if (isAbortError(error, handle.signal) || !exports.isCurrent(handle)) return;
      store.set({
        actionNotice: null,
        actionError: store.get().refusal ? null : extractErrorMessage(error, "导出 CSV 失败。"),
      });
    }
  }

  const lifecycle = {
    onTeardown: () => {
      for (const requests of [reruns, exports, updates, cards]) requests.close();
      onScreen = null;
    },
    // The card on screen stays readable while the conversation computes the one to replace it.
    onToolInput: () => {
      reruns.invalidate();
      exports.invalidate();
      store.set({
        busy: true,
        actionError: null,
        actionNotice: null,
        error: null,
        status: "正在加载分析结果…",
      });
    },
    onToolResult: (params) => {
      if (params.isError) return fail(crystalToolError(params, "无法读取分析结果。"));
      if (params._meta?.suppressed_card === true)
        return show({ payload: null, error: null, status: SILENT_STATUS });
      const parsed = CardPayloadSchema.safeParse(params._meta?.payload);
      if (!parsed.success) return fail("分析结果无法显示。");
      const records = RecordCellsSchema.optional().safeParse(params._meta?.records);
      if (!records.success || (records.data && isAttribution(parsed.data)))
        return fail("明细位置无效。");
      show({
        records: records.data,
        attributionUrl:
          typeof params._meta?.console_url === "string" ? params._meta.console_url : undefined,
        payload: parsed.data,
        context: widgetContextFrom(params),
        widgetToken: widgetTokenFrom(params),
        delivery: store.get().delivery + 1,
        error: null,
        status: "",
      });
    },
    onToolCancelled: () => {
      reruns.invalidate();
      store.set((current) => ({
        busy: false,
        error: null,
        status: "分析已取消。",
        ...(current.payload && {
          actionError: null,
          actionNotice: "分析已取消，当前仍是上一次的结果",
        }),
      }));
    },
    onConnectError: fail,
  } satisfies ConnectHostShellHandlers;

  /** Navigation stays on the host bridge. No record request or credential crosses it. */
  function consoleActions(
    state: CrystalWidgetState,
  ): Pick<CardHost, "openRecordsLink"> & { onExplore?: (id: string, dimension?: string) => void } {
    const { payload, context } = state;
    if (!payload || !app.openLink || !state.capabilities?.openLinks) return {};
    const address = isAttribution(payload) ? state.attributionUrl : context?.console_url;
    const base = address && parseConsoleRunUrl(address, payload.run_id);
    if (!base) return {};
    const screen = onScreen;
    const open = async (url?: string) => {
      if (!url || !screen || !cards.isCurrent(screen)) return;
      store.set({ actionError: null });
      try {
        const result = await app.openLink!({ url }, { signal: screen.signal });
        if (!result.isError) return;
      } catch {
        // Missing host support and explicit link rejection have the same fallback.
      }
      if (cards.isCurrent(screen))
        store.set({ actionError: `未能打开 ${PRODUCT_NAME}，请在对话中获取查看链接。` });
    };
    return isAttribution(payload)
      ? {
          onExplore: (id, dimension) => {
            if (isAttributionId(id)) return open(consoleAttributionUrl(base.origin, id, dimension));
          },
        }
      : {
          openRecordsLink: (position) => {
            const cell =
              "kind" in position ? position : recordTarget(payload, position, state.records);
            if (cell) return open(recordLink(base.href, payload, cell));
          },
        };
  }

  function host(state: CrystalWidgetState): CardHost & ReturnType<typeof consoleActions> {
    const { context } = state;
    return {
      ...consoleActions(state),
      ...(serverToken(state) && {
        edit: rerunCard,
        metricRecipe: (measure, signal) =>
          callCardTool("metric_recipe", deliverMetricRecipe, signal, { measure }),
        listDimensionValues: (column: string, signal: AbortSignal) =>
          callCardTool("list_dimension_values", deliverDimensionValues, signal, { column }),

        compareBaseline: (signal: AbortSignal) =>
          callCardTool("compare_baseline", deliverBaseline, signal),
        explain,
        exportCsv: () => void exportCsv(),
      }),
      busy: state.busy,
      feedback: {
        error: state.actionError ?? state.refusal,
        notice: state.actionNotice,
        dismiss: state.actionError ? () => store.set({ actionError: null }) : undefined,
      },
      dimensions: context?.dimensions,
      orgHierarchy: context?.org_hierarchy,
      hierarchies: context?.hierarchies,
      membershipOnly: context?.membership_only,
      orgDirectory: context?.org_directory,
      availableMetrics: context?.available_metrics,
      copyText,
      onAttributionChange,
      fullscreen: {
        active: state.displayMode === "fullscreen",
        toggle: state.canFullscreen ? () => void toggleFullscreen(app, store) : undefined,
      },
    };
  }

  return { store, lifecycle, host };
}
