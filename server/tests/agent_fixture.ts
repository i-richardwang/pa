import { strict as assert } from "node:assert";
import {
  KernelAgentService,
  type AgentModelProvider,
  type KernelAgentServiceOptions,
  type ProviderEvent,
  type ProviderMessage,
  type ProviderRequest,
} from "../src/agent/index.ts";
import { KernelBoardService } from "../src/kernel/boards.ts";
import { writeBriefBoard } from "../src/kernel/brief_board.ts";
import type { KernelService } from "../src/kernel/service.ts";
import { createKernelToolSurface } from "../src/kernel/tools.ts";
import type { Principal } from "../src/platform/principal.ts";
import type { AgentEvent } from "../src/protocol/index.ts";
import type { SqliteDatabase } from "../src/storage/sqlite.ts";

/** One model step: the events it streams for a request, as they come if it waits for something. */
export type Step = (
  request: ProviderRequest,
  signal?: AbortSignal,
) => Iterable<ProviderEvent> | AsyncIterable<ProviderEvent>;

export function scripted(steps: Step[]) {
  const requests: ProviderRequest[] = [];
  const provider: AgentModelProvider = {
    async *streamTurn(request, signal) {
      requests.push(structuredClone(request));
      const step = steps[requests.length - 1];
      if (!step) throw new Error(`unscripted model step ${requests.length}`);
      yield* step(request, signal);
    },
  };
  return { provider, requests };
}

export const say = (delta: string): ProviderEvent => ({ type: "text_delta", delta });
export const call = (name: string, args: unknown, id = `call_${name}`): ProviderEvent => ({
  type: "tool_call",
  call: { id, name, arguments: typeof args === "string" ? args : JSON.stringify(args) },
});

export function lastToolResult(request: ProviderRequest): string {
  const message = request.messages.at(-1);
  assert.ok(message?.role === "tool", JSON.stringify(message));
  return message.content;
}
/** The conversation of a request, without its instructions and the directory that heads it. */
export function conversationOf({ messages }: ProviderRequest): ProviderMessage[] {
  const [system, firstUser, asked, directory, ...rest] = messages;
  assert.ok(system?.role === "system");
  assert.ok(firstUser?.role === "user");
  assert.deepEqual(asked, {
    role: "assistant",
    content: "",
    tool_calls: [{ id: "host_catalog", name: "catalog", arguments: "{}" }],
  });
  assert.ok(directory?.role === "tool" && directory.tool_call_id === "host_catalog");
  return [firstUser, ...rest];
}
export const runIdFrom = (request: ProviderRequest) =>
  (JSON.parse(lastToolResult(request)) as { run_id: string }).run_id;

export async function collect(events: AsyncIterable<AgentEvent>): Promise<AgentEvent[]> {
  const out: AgentEvent[] = [];
  for await (const event of events) out.push(event);
  return out;
}
export const ofType = <T extends AgentEvent["type"]>(events: AgentEvent[], type: T) =>
  events.filter((e): e is Extract<AgentEvent, { type: T }> => e.type === type);
export const sessionOf = (events: AgentEvent[]) => ofType(events, "done")[0]!.session_id;
/** Asks and follows the answer to its end. */
export async function converse(
  agent: KernelAgentService,
  principal: Principal,
  input: unknown,
): Promise<AgentEvent[]> {
  const { turn_id } = await agent.start(principal, input);
  return collect(agent.follow(principal, turn_id));
}
export function agentFor(
  service: KernelService,
  db: SqliteDatabase,
  provider: AgentModelProvider,
  options: Partial<KernelAgentServiceOptions> = {},
) {
  const boards = new KernelBoardService({ db, kernel: service });
  return new KernelAgentService({
    lifecycle: service.lifecycle,
    surface: createKernelToolSurface({ kernel: service }),
    provider,
    db,
    agentContext: (p) => service.cards.agentContext(p),
    writeBoard: (p, board, envelope) => writeBriefBoard(service, boards, p, board, envelope),
    audit: service.audit,
    ...options,
  });
}

/** Chunks of a model response as the `data:` lines of its stream. */
export const sse = (...chunks: unknown[]) =>
  chunks.map((c) => `data: ${typeof c === "string" ? c : JSON.stringify(c)}\n\n`).join("");

/** A model endpoint's answer, delivered in pieces that split frames and characters. */
export function sseResponse(text: string, chunkBytes = 7): Response {
  const bytes = new TextEncoder().encode(text);
  return new Response(
    new ReadableStream<Uint8Array>({
      start(controller) {
        for (let i = 0; i < bytes.length; i += chunkBytes)
          controller.enqueue(bytes.slice(i, i + chunkBytes));
        controller.close();
      },
    }),
    { headers: { "content-type": "text/event-stream" } },
  );
}

/** Makes a stored run unopenable for everyone: it now needs a source nobody is granted. */
export const REVOKE_RUN =
  "UPDATE kernel_run SET viewer_json=json_set(viewer_json,'$.accessed_sources',json('{\"revoked_source\":[\"col\"]}')) WHERE id=?";

export const untilAborted = (signal: AbortSignal | undefined) =>
  new Promise<never>((_, reject) => {
    const abort = () => reject(signal!.reason);
    if (signal!.aborted) abort();
    else signal!.addEventListener("abort", abort, { once: true });
  });
