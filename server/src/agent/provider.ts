import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  InvalidResponseDataError,
  JSONParseError,
  jsonSchema,
  type ModelMessage,
  RetryError,
  StreamProviderError,
  streamText,
  type ToolSet,
  tool,
  TypeValidationError,
} from "ai";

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

/**
 * Reasoning and text stream as they arrive; each tool call is emitted once, complete, after them.
 * `truncated` ends a step the model could not finish within its output limit.
 */
export type ProviderEvent =
  | { type: "reasoning_delta"; delta: string }
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; call: ProviderToolCall }
  | { type: "truncated" };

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
/** Names the provider in the SDK; its camel case form keys `providerOptions`. */
const PROVIDER_NAME = "agent";

function modelMessage(
  message: ProviderMessage,
  toolNames: ReadonlyMap<string, string>,
): ModelMessage {
  if (message.role === "tool")
    return {
      role: "tool",
      content: [
        {
          type: "tool-result",
          toolCallId: message.tool_call_id,
          toolName: toolNames.get(message.tool_call_id) ?? "",
          output: { type: "text", value: message.content },
        },
      ],
    };
  if (message.role !== "assistant" || !message.tool_calls?.length)
    return { role: message.role, content: message.content };
  return {
    role: "assistant",
    content: [
      ...(message.content ? [{ type: "text" as const, text: message.content }] : []),
      ...message.tool_calls.map((call) => ({
        type: "tool-call" as const,
        toolCallId: call.id,
        toolName: call.name,
        // Sent as the model wrote it; the SDK quotes text that is not JSON.
        input: call.arguments.trim() || "{}",
      })),
    ],
  };
}

/** Tools without `execute`: the SDK reports their calls and the agent's own loop runs them. */
const toolSet = (tools: readonly ProviderTool[]): ToolSet =>
  Object.fromEntries(
    tools.map(({ name, description, parameters }) => [
      name,
      tool({ description, inputSchema: jsonSchema(parameters) }),
    ]),
  );

/**
 * Arguments of a call as the model wrote them. A gateway that streams none of their text delivers
 * them only as the SDK's parsed input, where an empty object may also stand for nothing written.
 */
export function callArguments(written: string | undefined, input: unknown): string {
  if (written !== undefined) return written;
  if (typeof input === "string") return input;
  return input && typeof input === "object" && Object.keys(input).length > 0
    ? JSON.stringify(input)
    : "";
}

const excerpt = (text: string | undefined) => text?.slice(0, 500);

function providerError(error: unknown): AgentProviderError {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  if (InvalidResponseDataError.isInstance(cause))
    return new AgentProviderError(
      "STREAM_TRUNCATED",
      "模型响应流意外中断，请重试",
      excerpt(cause.message),
    );
  if (JSONParseError.isInstance(cause))
    return new AgentProviderError(
      "PROVIDER_PROTOCOL_ERROR",
      "模型服务返回了无法解析的流式数据",
      excerpt(cause.text),
    );
  if (TypeValidationError.isInstance(cause))
    return new AgentProviderError(
      "PROVIDER_PROTOCOL_ERROR",
      "模型服务返回了不符合协议格式的流式数据",
      excerpt(JSON.stringify(cause.value)),
    );
  if (APICallError.isInstance(cause))
    return new AgentProviderError(
      "PROVIDER_HTTP_ERROR",
      cause.statusCode === undefined
        ? "模型服务暂时不可用"
        : `模型服务暂时不可用（HTTP ${cause.statusCode}）`,
      excerpt(cause.responseBody ?? cause.message),
    );
  return new AgentProviderError(
    "PROVIDER_HTTP_ERROR",
    StreamProviderError.isInstance(cause) ? "模型服务在生成过程中返回错误" : "模型服务暂时不可用",
    excerpt(cause instanceof Error ? cause.message : String(cause)),
  );
}

/** Streams one assistant step from an OpenAI-compatible `/chat/completions` endpoint. */
export function createOpenAiCompatibleProvider(config: OpenAiProviderConfig): AgentModelProvider {
  const model = createOpenAICompatible({
    name: PROVIDER_NAME,
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
    ...(config.fetch && { fetch: config.fetch }),
  }).chatModel(config.model);
  return {
    async *streamTurn(request, signal) {
      const timeout = AbortSignal.timeout(config.timeoutMs ?? DEFAULT_TIMEOUT_MS);
      const toolNames = new Map(
        request.messages.flatMap((m) =>
          m.role === "assistant" ? (m.tool_calls ?? []).map((c) => [c.id, c.name] as const) : [],
        ),
      );
      const { fullStream } = streamText({
        model,
        messages: request.messages.map((m) => modelMessage(m, toolNames)),
        allowSystemInMessages: true,
        ...(request.tools.length > 0 && { tools: toolSet(request.tools) }),
        maxRetries: 2,
        abortSignal: signal ? AbortSignal.any([signal, timeout]) : timeout,
        // Failures reach the caller through the stream; the default handler would log them as well.
        onError: () => {},
        ...(config.reasoningEffort !== undefined && {
          providerOptions: { [PROVIDER_NAME]: { reasoningEffort: config.reasoningEffort } },
        }),
      });
      const written = new Map<string, string>();
      const calls: ProviderToolCall[] = [];
      for await (const part of fullStream) {
        if (part.type === "text-delta") {
          if (part.text) yield { type: "text_delta", delta: part.text };
        } else if (part.type === "reasoning-delta") {
          if (part.text) yield { type: "reasoning_delta", delta: part.text };
        } else if (part.type === "tool-input-delta")
          written.set(part.id, (written.get(part.id) ?? "") + part.delta);
        else if (part.type === "tool-call")
          calls.push({
            id: part.toolCallId,
            name: part.toolName,
            arguments: callArguments(written.get(part.toolCallId), part.input),
          });
        else if (part.type === "abort" || part.type === "error") {
          signal?.throwIfAborted();
          if (timeout.aborted)
            throw new AgentProviderError("PROVIDER_TIMEOUT", "模型服务响应超时，请稍后重试");
          throw providerError(part.type === "error" ? part.error : part.reason);
        } else if (part.type === "finish" && part.finishReason === "length") {
          yield { type: "text_delta", delta: "\n\n（已达到模型输出长度上限，回复被截断。）" };
          yield { type: "truncated" };
          return;
        }
      }
      for (const call of calls) yield { type: "tool_call", call };
    },
  };
}
