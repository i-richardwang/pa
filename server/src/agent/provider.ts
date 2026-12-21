import { setTimeout as delay } from "node:timers/promises";
import { z } from "zod";

export interface ProviderTool {
  name: string;
  description: string;
  /** JSON Schema of the tool input object. */
  parameters: Record<string, unknown>;
}

export interface ProviderToolCall {
  id: string;
  name: string;
  /** Raw JSON text exactly as the model produced it. */
  arguments: string;
}

export type ProviderMessage =
  | { role: "system" | "user"; content: string }
  | { role: "assistant"; content: string; tool_calls?: ProviderToolCall[] }
  | { role: "tool"; tool_call_id: string; content: string };

export interface ProviderRequest {
  messages: readonly ProviderMessage[];
  tools: readonly ProviderTool[];
}

/** Text streams as it arrives; each tool call is emitted once, complete, after the text. */
export type ProviderEvent =
  | { type: "usage"; usage: Record<string, number> }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; call: ProviderToolCall };

/** A chat model the built-in agent drives; one call streams one assistant step. */
export interface AgentModelProvider {
  streamTurn(request: ProviderRequest, signal?: AbortSignal): AsyncIterable<ProviderEvent>;
}

export type AgentProviderErrorCode =
  | "PROVIDER_HTTP_ERROR"
  | "PROVIDER_TIMEOUT"
  | "PROVIDER_PROTOCOL_ERROR"
  | "STREAM_TRUNCATED";

/** Model-service failure; `message` is safe to show users, `detail` is for operators only. */
export class AgentProviderError extends Error {
  readonly code: AgentProviderErrorCode;
  readonly detail?: string;
  constructor(code: AgentProviderErrorCode, message: string, detail?: string) {
    super(message);
    this.name = "AgentProviderError";
    this.code = code;
    this.detail = detail;
  }
}

export interface OpenAiProviderConfig {
  /** Endpoint root that `/chat/completions` is appended to. */
  baseUrl: string;
  apiKey: string;
  model: string;
  reasoningEffort?: string | undefined;
  /** Budget for one streamed step, response body included. */
  timeoutMs?: number;
  fetch?: typeof fetch;
}

const DEFAULT_TIMEOUT_MS = 5 * 60 * 1000;

/** Payloads of a `text/event-stream` body; comments and non-data fields are skipped. */
async function* sseData(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let data: string[] = [];
  let finished = false;
  try {
    while (!finished) {
      const chunk = await reader.read();
      finished = chunk.done;
      buffer += finished ? decoder.decode() : decoder.decode(chunk.value, { stream: true });
      const lines = buffer.split("\n");
      buffer = finished ? "" : (lines.pop() ?? "");
      for (const raw of lines) {
        const line = raw.endsWith("\r") ? raw.slice(0, -1) : raw;
        if (line === "") {
          if (data.length) yield data.join("\n");
          data = [];
        } else if (line.startsWith("data:")) data.push(line.slice(5).replace(/^ /, ""));
      }
    }
    if (data.length) yield data.join("\n");
  } finally {
    // An early exit leaves the response body open; cancelling releases the connection.
    if (!finished) await reader.cancel().catch(() => undefined);
  }
}

const toolCallDeltaSchema = z.object({
  index: z.number().int().min(0),
  id: z.string().nullable().optional(),
  function: z
    .object({
      name: z.string().nullable().optional(),
      arguments: z.string().nullable().optional(),
    })
    .nullable()
    .optional(),
});

const chatChunkSchema = z.object({
  usage: z.record(z.string(), z.unknown()).nullish(),
  error: z.object({ message: z.string().nullable().optional() }).nullable().optional(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullable().optional(),
        delta: z
          .object({
            content: z.string().nullable().optional(),
            tool_calls: z.array(toolCallDeltaSchema).nullable().optional(),
          })
          .nullable()
          .optional(),
      }),
    )
    .nullable()
    .optional(),
});

type ChatChunk = z.infer<typeof chatChunkSchema>;

function wireMessage(message: ProviderMessage): Record<string, unknown> {
  if (message.role === "assistant" && message.tool_calls?.length)
    return {
      role: "assistant",
      content: message.content || null,
      tool_calls: message.tool_calls.map((call) => ({
        id: call.id,
        type: "function",
        function: { name: call.name, arguments: call.arguments },
      })),
    };
  return message.role === "tool"
    ? { role: "tool", tool_call_id: message.tool_call_id, content: message.content }
    : { role: message.role, content: message.content };
}

/** OpenAI-compatible `/chat/completions` client streaming with `stream: true`. */
export function createOpenAiCompatibleProvider(config: OpenAiProviderConfig): AgentModelProvider {
  const send = config.fetch ?? fetch;
  return {
    async *streamTurn(request, signal) {
      const timeout = AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const abort = signal ? AbortSignal.any([signal, timeout]) : timeout;
      const timedOut = () => timeout.aborted && !signal?.aborted;
      try {
        let response: Response;
        for (let attempt = 0; ; attempt++) {
          response = await send(`${config.baseUrl}/chat/completions`, {
            method: "POST",
            signal: abort,
            headers: {
              authorization: `Bearer ${config.apiKey}`,
              "content-type": "application/json",
              accept: "text/event-stream",
            },
            body: JSON.stringify({
              model: config.model,
              stream: true,
              messages: request.messages.map(wireMessage),
              ...(request.tools.length > 0 && {
                tools: request.tools.map((tool) => ({
                  type: "function",
                  function: {
                    name: tool.name,
                    description: tool.description,
                    parameters: tool.parameters,
                  },
                })),
              }),
              ...(config.reasoningEffort !== undefined && {
                reasoning_effort: config.reasoningEffort,
              }),
            }),
          });
          if (![429, 502, 503, 504].includes(response.status) || attempt >= 2) break;
          await response.body?.cancel();
          await delay(200 * 2 ** attempt, undefined, { signal: abort });
        }
        if (!response.ok || !response.body)
          throw new AgentProviderError(
            "PROVIDER_HTTP_ERROR",
            `模型服务暂时不可用（HTTP ${response.status}）`,
            (await response.text().catch(() => "")).slice(0, 500),
          );
        const calls = new Map<number, ProviderToolCall>();
        let completed = false,
          truncated = false;
        for await (const data of sseData(response.body)) {
          if (data === "[DONE]") {
            completed = true;
            break;
          }
          let raw: unknown;
          try {
            raw = JSON.parse(data);
          } catch {
            throw new AgentProviderError(
              "PROVIDER_PROTOCOL_ERROR",
              "模型服务返回了无法解析的流式数据",
              data.slice(0, 500),
            );
          }
          const parsedChunk = chatChunkSchema.safeParse(raw);
          if (!parsedChunk.success)
            throw new AgentProviderError(
              "PROVIDER_PROTOCOL_ERROR",
              "模型服务返回了不符合协议格式的流式数据",
              data.slice(0, 500),
            );
          const chunk: ChatChunk = parsedChunk.data;
          if (chunk.error)
            throw new AgentProviderError(
              "PROVIDER_HTTP_ERROR",
              "模型服务在生成过程中返回错误",
              chunk.error.message?.slice(0, 500),
            );
          if (chunk.usage) {
            const usage: Record<string, number> = {};
            for (const [key, v] of Object.entries(chunk.usage))
              if (typeof v === "number") usage[key] = v;
            yield { type: "usage", usage };
          }
          const choice = chunk.choices?.[0];
          if (choice?.finish_reason === "length") truncated = true;
          if (choice?.finish_reason !== undefined && choice.finish_reason !== null)
            completed = true;
          const delta = choice?.delta;
          if (delta?.content) yield { type: "text_delta", delta: delta.content };
          for (const part of delta?.tool_calls ?? []) {
            const call = calls.get(part.index) ?? { id: "", name: "", arguments: "" };
            calls.set(part.index, {
              id: part.id || call.id,
              name: call.name + (part.function?.name ?? ""),
              arguments: call.arguments + (part.function?.arguments ?? ""),
            });
          }
        }
        if (!completed && !signal?.aborted) {
          if (timedOut())
            throw new AgentProviderError("PROVIDER_TIMEOUT", "模型服务响应超时，请稍后重试");
          throw new AgentProviderError("STREAM_TRUNCATED", "模型响应流意外中断，请重试");
        }
        if (truncated) {
          yield { type: "text_delta", delta: "\n\n（已达到模型输出长度上限，回复被截断。）" };
          return;
        }
        for (const [index, call] of [...calls].sort(([a], [b]) => a - b))
          yield { type: "tool_call", call: { ...call, id: call.id || `call_${index}` } };
      } catch (error) {
        if (timedOut())
          throw new AgentProviderError("PROVIDER_TIMEOUT", "模型服务响应超时，请稍后重试");
        throw error;
      }
    },
  };
}
