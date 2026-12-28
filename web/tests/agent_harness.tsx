import { mock } from "bun:test";
import { resolve } from "node:path";
import {
  type AttributionPayload,
  type CanonicalHybridUnit,
  type CardPayload,
  type CrystalBoxPayload,
  isAttribution,
  PROTECTED_REASON,
} from "@pa/kernel/protocol";
import { canReplayBriefCard } from "@pa/server/console-protocol";
import type {
  AgentSessionView,
  AgentStreamEvent,
  AgentTurnReceipt,
  AgentTurnView,
  TurnCard,
} from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { ComponentProps, ReactNode } from "react";
import type { AgentTurnRequest } from "../src/lib/agent_stream";
import { UNTOLD } from "./definitions";
import { installHappyDom } from "./happy_dom";

export const headcountRecipe: CanonicalHybridUnit = {
  id: "headcount",
  title: "在职人数",
  version: "1",
  status: "certified",
  space: "certified",
  params: [],
  steps: [{ id: "base", op: "scan", source: "staff", time: "at(clock)" }],
  output: "base",
};

/** A small table: two organizations, a count and a rate. */
export function cardOf(run_id: string, patch: Partial<CrystalBoxPayload> = {}): CrystalBoxPayload {
  const title = patch.title ?? `卡片 ${run_id}`;
  const measure = (key: string, name: string, quantity: "stock" | "rate") =>
    ({
      key,
      title: name,
      scalar: "number",
      role: "measure",
      quantity,
      suppressible: true,
    }) as const;
  return {
    run_id,
    title,
    view_spec: {
      id: "view_00000000",
      title,
      space: "official",
      metrics: [{ unit_id: "headcount", version: "1" }],
      presentation: { default_view: "table" },
    },
    trust_badge: "certified",
    clock: { kind: "point", at: "2026-11" },
    publication_version: "v1",
    effective_watermarks: {},
    columns: [
      { key: "org", title: "组织", scalar: "string", role: "dimension", suppressible: false },
      measure("headcount", "在职人数", "stock"),
      measure("leave_rate", "离职率", "rate"),
    ],
    rows: [
      { org: { value: "Org A" }, headcount: { value: 1200 }, leave_rate: { value: 0.042 } },
      { org: { value: "Org B" }, headcount: { value: 800 }, leave_rate: { value: 0.05 } },
    ],
    meta: {
      vintage: "v1",
      clock_points: ["2026-11"],
      effective_watermarks: {},
      suppressed_cell_count: 0,
    },
    reading: UNTOLD,
    run_facts: {
      bound_params: {},
      clock_points: ["2026-11"],
      watermarks: [],
      view_filters: [],
      gates: [],
    },
    ...patch,
  };
}

/** The same card against the previous month, with one group moving. */
export function comparedCardOf(run_id: string): CrystalBoxPayload {
  return cardOf(run_id, {
    comparison: {
      kind: "mom",
      current_label: "2026-11",
      reference_label: "2026-10",
      comparable: true,
      measure_pairs: [
        {
          current: { key: "headcount", title: "在职人数" },
          reference: { key: "headcount", title: "在职人数" },
        },
      ],
      formula: "current - reference",
      reference_run_id: "run_reference",
      reference_clock: { kind: "point", at: "2026-10" },
      reference_row_count: 2,
      deltas: [
        {
          key_values: { org: "Org A" },
          measure_key: "headcount",
          measure_title: "在职人数",
          quantity: "stock",
          diff: 20,
          pct_change: 0.0169,
          current_value: 1200,
          reference_value: 1180,
        },
      ],
      suppressed_delta_count: 1,
    },
  });
}

/** What moved the headcount of card `base_run_id`: one group grew, a dimension is protected. */
export const attributionOf = (run_id: string, base_run_id: string): AttributionPayload => ({
  run_id,
  base_run_id,
  calculation: "各组贡献之和为整体差值。",
  mode: "change",
  scanned: true,
  comparison_kind: "time",
  title: `卡片 ${base_run_id} · 归因拆解`,
  trust_badge: "certified",
  publication_version: "v1",
  measure: { default_dimension: "org", key: "headcount", title: "在职人数", quantity: "stock" },
  measures: [
    { default_dimension: "org", key: "headcount", title: "在职人数" },
    { default_dimension: "org", key: "leave_rate", title: "离职率" },
  ],
  current_label: "2026-11",
  reference_label: "2026-10",
  current_total: 2000,
  reference_total: 1980,
  delta: 20,
  dimensions: [
    {
      key: "org",
      title: "组织",
      status: "explained",
      kind: "additive_change",
      positive_total: 20,
      negative_total: 0,
      slices: [
        {
          key: "Org A",
          status: "active",
          current: 1200,
          reference: 1180,

          contribution: 20,
          share: 1,
        },
      ],
    },
    { key: "job_level", title: "职级", status: "protected", reason: PROTECTED_REASON },
  ],
  available_dimensions: [
    { key: "org", title: "组织" },
    { key: "job_level", title: "职级" },
  ],
});

export const asked = (id: number, content: string): AgentTurnView => ({
  id,
  role: "user",
  content,
  created_at: "2026-12-01T00:00:00Z",
});

/** The cards of every answer a test has made, which the server opens by run. */
const known = new Map<string, CardPayload>();

export function shownCard(payload: CardPayload): TurnCard {
  const { run_id, title, trust_badge } = payload;
  known.set(run_id, payload);
  return {
    run_id,
    title,
    trust_badge,
    ...(!canReplayBriefCard(payload) && { view_unsupported: true as const }),
    ...(isAttribution(payload)
      ? { base_run_id: payload.base_run_id, row_count: payload.dimensions.length }
      : { row_count: payload.rows.length }),
  };
}

/** An answer that shows `cards`. */
export const answered = (
  id: number,
  cards: readonly CardPayload[],
  patch: Partial<AgentTurnView> = {},
): AgentTurnView => ({
  id,
  role: "assistant",
  content: "",
  created_at: "2026-12-01T00:00:01Z",
  status: "completed",
  trace: [],
  cards: cards.map(shownCard),
  proposals: [],
  ...patch,
});

export const sessionOf = (id: string, turns: AgentTurnView[]): AgentSessionView => ({
  id,
  title: `对话 ${id}`,
  created_at: "2026-12-01T00:00:00Z",
  updated_at: "2026-12-01T00:00:00Z",
  turns,
});

type Followed = {
  turnId: number;
  signal: AbortSignal | undefined;
  send: (...events: AgentStreamEvent[]) => Promise<void>;
  end: () => Promise<void>;
  fail: (error: Error) => Promise<void>;
};

/** Server functions a test may answer for itself; every other one answers with nothing to show. */
type Answers = Record<string, (data: never) => unknown>;

/**
 * The console's agent surfaces over a server the test plays: what it stores, what it is asked, and
 * the events of every turn that is followed. Restores everything it replaced on `close`.
 */
export async function agentHarness() {
  const file = (path: string) => resolve(import.meta.dir, "../src", path);
  const served = ["analysis", "boards", "session"].map((name) => file(`functions/${name}.ts`));
  const stream = file("lib/agent_stream.ts");
  const originals = new Map<string, Record<string, unknown>>();
  for (const path of [...served, stream]) originals.set(path, { ...(await import(path)) });

  const server = {
    sessions: [] as AgentSessionView[],
    calls: [] as { fn: string; data: unknown }[],
    answers: {} as Answers,
    started: [] as AgentTurnRequest[],
    receipt: undefined as AgentTurnReceipt | Promise<AgentTurnReceipt> | Error | undefined,
    cancelled: [] as number[],
    followed: [] as Followed[],
  };
  const defaults: Answers = {
    getSessionFn: () => ({ principal: null }),
    getAgentConfigFn: () => ({ agent_enabled: true }),
    listAgentSessionsFn: () => server.sessions.map(({ turns: _, ...record }) => record),
    getAgentSessionFn: ({ id }: { id: string }) => {
      const session = server.sessions.find((s) => s.id === id);
      if (!session) throw new Error("对话不存在");
      return structuredClone(session);
    },
    deleteAgentSessionFn: ({ id }: { id: string }) => {
      server.sessions = server.sessions.filter((s) => s.id !== id);
      return { deleted: true };
    },
    getShownCardFn: ({ run_id }: { run_id: string }) => {
      const payload = known.get(run_id);
      if (!payload) throw new Error("分析结果不存在");
      return { payload, stale: false };
    },
    listSourcesFn: () => ({ sources: [], publication_version: "v1" }),
    getOrgDirectoryFn: () => ({ organizations: [], departments: [] }),
    listCertifiedUnitsFn: () => [],
    listPersonalMetricsFn: () => [],
    listOfficialViewsFn: () => [],
    listArtifactsFn: () => [],
    listBoardsFn: () => [],
  };
  const answering = (path: string) =>
    Object.fromEntries(
      Object.keys(originals.get(path)!).map((fn) => [
        fn,
        async (options?: { data?: unknown }) => {
          server.calls.push({ fn, data: options?.data });
          const answer = server.answers[fn] ?? defaults[fn];
          if (!answer) throw new Error(`未预期的调用：${fn}`);
          return answer(options?.data as never);
        },
      ]),
    );
  for (const path of served) mock.module(path, () => answering(path));

  const uninstall = installHappyDom();
  // Every popup measures itself; happy-dom lays nothing out, so nothing scrolls either.
  Object.assign(Element.prototype, { scrollIntoView: () => {}, getAnimations: () => [] });
  Object.assign(globalThis, { CSS: { escape: (text: string) => text } });
  const rtl = await import("@testing-library/react/pure");

  mock.module(stream, () => ({
    ...originals.get(stream),
    startAgentTurn: async (input: AgentTurnRequest) => {
      server.started.push(input);
      if (server.receipt instanceof Error) throw server.receipt;
      return server.receipt;
    },
    cancelAgentTurn: async (turnId: number) => void server.cancelled.push(turnId),
    followAgentTurn: (
      turnId: number,
      { signal, onEvent }: { signal?: AbortSignal; onEvent: (event: AgentStreamEvent) => void },
    ) =>
      new Promise<void>((done, reject) => {
        server.followed.push({
          turnId,
          signal,
          send: (...events) =>
            rtl.act(async () => {
              for (const event of events) onEvent(event);
            }),
          end: () => rtl.act(async () => done()),
          fail: (error) => rtl.act(async () => reject(error)),
        });
      }),
  }));

  const ui = await import("../src/ui/index");
  const { AgentCopilotProvider } = await import("../src/shared/agent/copilot_context");

  type ChatRoute = Pick<
    ComponentProps<typeof AgentCopilotProvider>,
    "chatId" | "expandSlot" | "onChatChange"
  >;
  async function mount(children: ReactNode, enabled = true, route?: ChatRoute) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const tree = (content: ReactNode, address = route) => (
      <QueryClientProvider client={client}>
        <ui.Magpie.UiScope labels={ui.Magpie.CHINESE}>
          <ui.TooltipProvider>
            <ui.ToastProvider>
              <AgentCopilotProvider enabled={enabled} {...address}>
                {content}
              </AgentCopilotProvider>
            </ui.ToastProvider>
          </ui.TooltipProvider>
        </ui.Magpie.UiScope>
      </QueryClientProvider>
    );
    const { rerender, unmount } = await rtl.act(async () => rtl.render(tree(children)));
    const view = rtl.within(document.body);
    return {
      client,
      view,
      unmount: () => rtl.act(async () => unmount()),
      show: (content: ReactNode, address?: ChatRoute) =>
        rtl.act(async () => rerender(tree(content, address))),
      click: (target: Element) =>
        rtl.act(async () => {
          rtl.fireEvent.click(target);
        }),
      press: (name: string | RegExp) =>
        rtl.act(async () => {
          rtl.fireEvent.click(view.getByRole("button", { name }));
        }),
      type: (target: Element, value: string) =>
        rtl.act(async () => {
          rtl.fireEvent.change(target, { target: { value } });
        }),
    };
  }

  return {
    server,
    rtl,
    mount,
    called: (fn: string) => server.calls.flatMap((c) => (c.fn === fn ? [c.data] : [])),
    reset: () => {
      rtl.cleanup();
      Object.assign(server, {
        sessions: [],
        calls: [],
        answers: {},
        started: [],
        receipt: undefined,
        cancelled: [],
        followed: [],
      });
    },
    close: async () => {
      for (const [path, exports] of originals) mock.module(path, () => exports);
      await uninstall();
    },
  };
}
