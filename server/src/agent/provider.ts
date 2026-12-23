import { createOpenAICompatible } from "@ai-sdk/openai-compatible";
import {
  APICallError,
  InvalidResponseDataError,
  JSONParseError,
  jsonSchema,
  type ModelMessage,
  RetryError,
  streamText,
  type ToolSet,
  tool,
  TypeValidationError,
} from "ai";
import { CONTEXT_OVERFLOW } from "./errors.ts";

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
  /** `none` has the model answer in text; the tools it may not call still head its cached prompt. */
  toolChoice?: "auto" | "none";
}

/**
 * Text streams as it arrives; each tool call is emitted once, complete, after it. `usage` tells how
 * long the endpoint found the request, when it says so. `truncated` ends a step the model could not
 * finish within its output limit. What the model reasons is not passed on.
 */
export type ProviderEvent =
  | { type: "text_delta"; delta: string }
  | { type: "tool_call"; call: ProviderToolCall }
  | { type: "usage"; inputTokens: number }
  | { type: "truncated" };

/** A chat model the built-in agent drives; one call streams one assistant step. */
export interface AgentModelProvider {
  streamTurn(request: ProviderRequest, signal?: AbortSignal): AsyncIterable<ProviderEvent>;
}

export type AgentProviderErrorCode =
  | "CONTEXT_OVERFLOW"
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

const UNAVAILABLE = "AI 服务暂时不可用，请稍后重试";
const UNREADABLE = "AI 服务返回的内容无法识别";
/** How OpenAI-compatible services word a request longer than the model's context window. */
const TOO_LONG =
  /context.{0,40}exceed|exceed.{0,80}context|maximum context length|prompt is too long|\binput\b.{0,80}too long|too many tokens|exceeded model token limit|prompt exceeds max length|range of input length|exceeds the maximum number of tokens/i;

function providerError(error: unknown): AgentProviderError {
  const cause = RetryError.isInstance(error) ? error.lastError : error;
  // A connection lost under an accepted response surfaces as a failed call of a successful status.
  const accepted =
    APICallError.isInstance(cause) && cause.statusCode !== undefined && cause.statusCode < 400;
  if (InvalidResponseDataError.isInstance(cause) || accepted)
    return new AgentProviderError("STREAM_TRUNCATED", "回答中途断开了", excerpt(cause.message));
  if (JSONParseError.isInstance(cause))
    return new AgentProviderError("PROVIDER_PROTOCOL_ERROR", UNREADABLE, excerpt(cause.text));
  if (TypeValidationError.isInstance(cause))
    return new AgentProviderError(
      "PROVIDER_PROTOCOL_ERROR",
      UNREADABLE,
      excerpt(JSON.stringify(cause.value)),
    );
  if (APICallError.isInstance(cause)) {
    const refusal = cause.responseBody ?? cause.message;
    const detail = excerpt(`HTTP ${cause.statusCode ?? "—"} ${refusal}`);
    // Only a 400 speaks of the request; a rate limit counts tokens in much the same words.
    return cause.statusCode === 400 && TOO_LONG.test(refusal)
      ? new AgentProviderError("CONTEXT_OVERFLOW", CONTEXT_OVERFLOW, detail)
      : new AgentProviderError("PROVIDER_HTTP_ERROR", UNAVAILABLE, detail);
  }
  return new AgentProviderError(
    "PROVIDER_HTTP_ERROR",
    UNAVAILABLE,
    excerpt(cause instanceof Error ? cause.message : String(cause)),
  );
}

/** Streams one assistant step from an OpenAI-compatible `/chat/completions` endpoint. */
export function createOpenAiCompatibleProvider(config: OpenAiProviderConfig): AgentModelProvider {
  const model = createOpenAICompatible({
    name: PROVIDER_NAME,
    baseURL: config.baseUrl,
    apiKey: config.apiKey,
    includeUsage: true,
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
        ...(request.tools.length > 0 && {
          tools: toolSet(request.tools),
          toolChoice: request.toolChoice ?? "auto",
        }),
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
      // A failure arrives as a part, or is thrown when the connection drops under the response.
      try {
        for await (const part of fullStream) {
          if (part.type === "text-delta") {
            if (part.text) yield { type: "text_delta", delta: part.text };
          } else if (part.type === "tool-input-delta")
            written.set(part.id, (written.get(part.id) ?? "") + part.delta);
          else if (part.type === "tool-call")
            calls.push({
              id: part.toolCallId,
              name: part.toolName,
              arguments: callArguments(written.get(part.toolCallId), part.input),
            });
          else if (part.type === "error") throw part.error;
          else if (part.type === "abort") throw part.reason;
          else if (part.type === "finish") {
            const { inputTokens } = part.totalUsage;
            if (inputTokens) yield { type: "usage", inputTokens };
            if (part.finishReason !== "length") continue;
            yield { type: "truncated" };
            return;
          }
        }
      } catch (error) {
        signal?.throwIfAborted();
        throw timeout.aborted
          ? new AgentProviderError("PROVIDER_TIMEOUT", "AI 服务响应超时，请稍后重试")
          : providerError(error);
      }
      for (const call of calls) yield { type: "tool_call", call };
    },
  };
}
