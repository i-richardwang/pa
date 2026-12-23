import { strict as assert } from "node:assert";
import { test } from "node:test";
import {
  AgentProviderError,
  createOpenAiCompatibleProvider,
  type AgentProviderErrorCode,
  type ProviderEvent,
  type ProviderRequest,
} from "../src/agent/index.ts";
import { callArguments } from "../src/agent/provider.ts";
import { sse, sseResponse } from "./agent_fixture.ts";

const ENDPOINT = "https://llm.example.test/v1";
const REQUEST: ProviderRequest = {
  messages: [
    { role: "system", content: "规则" },
    { role: "user", content: "问题" },
    {
      role: "assistant",
      content: "",
      tool_calls: [{ id: "c0", name: "catalog", arguments: "" }],
    },
    { role: "tool", tool_call_id: "c0", content: "{}" },
  ],
  tools: [
    {
      name: "query",
      description: "运行分析",
      parameters: {
        type: "object",
        properties: { clock: { anyOf: [{ type: "string" }, { type: "null" }], default: null } },
        additionalProperties: false,
      },
    },
    { name: "catalog", description: "目录", parameters: { type: "object" } },
  ],
};

const chunk = (delta: unknown, finish_reason: string | null = null) => ({
  choices: [{ delta, finish_reason }],
});
const toolDelta = (index: number, fn: unknown, id?: string) =>
  chunk({ tool_calls: [{ index, ...(id && { id }), function: fn }] });

function providerOver(
  respond: (init: RequestInit) => Promise<Response>,
  options: { timeoutMs?: number; reasoningEffort?: string } = {},
) {
  const sent: { url: string; init: RequestInit }[] = [];
  const provider = createOpenAiCompatibleProvider({
    baseUrl: ENDPOINT,
    apiKey: "test-key",
    model: "test-model",
    ...options,
    fetch: ((url: string, init: RequestInit) => {
      sent.push({ url, init });
      return respond(init);
    }) as typeof fetch,
  });
  return { provider, sent };
}

async function drain(
  respond: (init: RequestInit) => Promise<Response>,
  { signal, ...options }: Parameters<typeof providerOver>[1] & { signal?: AbortSignal } = {},
) {
  const out: ProviderEvent[] = [];
  for await (const event of providerOver(respond, options).provider.streamTurn(REQUEST, signal))
    out.push(event);
  return out;
}

const refusedAs = (code: AgentProviderErrorCode, message?: RegExp) => (error: unknown) => {
  assert.ok(error instanceof AgentProviderError, String(error));
  assert.equal(error.code, code, error.detail);
  if (message) assert.match(error.message, message);
  return true;
};

test("a step streams its text, then its complete tool calls, from the configured endpoint only", async () => {
  const ambient = globalThis.fetch;
  globalThis.fetch = (() => assert.fail("only the configured fetch may be used")) as never;
  try {
    const { provider, sent } = providerOver(
      async () =>
        sseResponse(
          `: keep-alive\n\n${sse(
            chunk({ reasoning_content: "先看" }),
            chunk({ reasoning_content: "口径" }),
            chunk({ content: "你" }),
            chunk({ content: "好" }),
          )}${sse(
            toolDelta(0, { name: "query", arguments: '{"clock":' }, "call_a"),
            toolDelta(1, { name: "catalog", arguments: "" }, "call_b"),
            toolDelta(0, { arguments: '"latest"}' }),
            chunk({}, "tool_calls"),
            "[DONE]",
          ).replaceAll("\n\n", "\r\n\r\n")}`,
        ),
      { reasoningEffort: "low" },
    );
    const events: ProviderEvent[] = [];
    for await (const event of provider.streamTurn(REQUEST)) events.push(event);
    assert.deepEqual(events, [
      { type: "text_delta", delta: "你" },
      { type: "text_delta", delta: "好" },
      { type: "tool_call", call: { id: "call_a", name: "query", arguments: '{"clock":"latest"}' } },
      { type: "tool_call", call: { id: "call_b", name: "catalog", arguments: "" } },
    ]);
    assert.deepEqual(
      sent.map(({ url }) => url),
      [`${ENDPOINT}/chat/completions`],
    );
    const { headers, body } = sent[0]!.init;
    assert.equal(new Headers(headers).get("authorization"), "Bearer test-key");
    const { messages, tools, ...settings } = JSON.parse(String(body));
    assert.deepEqual(settings, {
      model: "test-model",
      stream: true,
      stream_options: { include_usage: true },
      tool_choice: "auto",
      reasoning_effort: "low",
    });
    assert.deepEqual(messages, [
      { role: "system", content: "规则" },
      { role: "user", content: "问题" },
      {
        role: "assistant",
        content: null,
        tool_calls: [
          { id: "c0", type: "function", function: { name: "catalog", arguments: "{}" } },
        ],
      },
      { role: "tool", tool_call_id: "c0", content: "{}" },
    ]);
    assert.equal(
      JSON.stringify(tools),
      JSON.stringify(REQUEST.tools.map((t) => ({ type: "function", function: t }))),
    );
  } finally {
    globalThis.fetch = ambient;
  }
});

test("a step that may only answer sends the same tools and tells the model to call none", async () => {
  const { provider, sent } = providerOver(async () =>
    sseResponse(sse(chunk({ content: "好" }, "stop"))),
  );
  for (const toolChoice of ["auto", "none"] as const)
    for await (const _ of provider.streamTurn({ ...REQUEST, toolChoice }));
  const [open, closing] = sent.map(({ init }) => JSON.parse(String(init.body)));
  assert.deepEqual([open.tool_choice, closing.tool_choice], ["auto", "none"]);
  assert.equal(closing.tools.length, REQUEST.tools.length);
  assert.equal(
    JSON.stringify({ ...closing, tool_choice: "" }),
    JSON.stringify({ ...open, tool_choice: "" }),
  );
});

test("malformed tool arguments reach the caller as the model wrote them", async () => {
  for (const written of ["{not json", '{"clock": 1', '["latest"]'])
    assert.deepEqual(
      await drain(async () =>
        sseResponse(
          sse(toolDelta(0, { name: "query", arguments: written }, "c1"), chunk({}, "tool_calls")),
        ),
      ),
      [{ type: "tool_call", call: { id: "c1", name: "query", arguments: written } }],
    );

  const { provider, sent } = providerOver(async () =>
    sseResponse(sse(chunk({ content: "好" }, "stop"))),
  );
  const history: ProviderRequest = {
    ...REQUEST,
    messages: [
      { role: "user", content: "问题" },
      {
        role: "assistant",
        content: "先查",
        tool_calls: [{ id: "c1", name: "query", arguments: "{not json" }],
      },
      { role: "tool", tool_call_id: "c1", content: "参数有误" },
    ],
  };
  for await (const _ of provider.streamTurn(history));
  const [, said] = JSON.parse(String(sent[0]!.init.body)).messages;
  assert.equal(said.content, "先查");
  assert.match(said.tool_calls[0].function.arguments, /not json/);
});

test("arguments that never streamed are taken from the call itself, never over streamed ones", () => {
  assert.equal(callArguments(undefined, { clock: "latest" }), '{"clock":"latest"}');
  assert.equal(callArguments(undefined, "{not json"), "{not json");
  for (const nothing of [undefined, null, {}]) assert.equal(callArguments(undefined, nothing), "");
  assert.equal(callArguments('{"clock": 1', { clock: 1 }), '{"clock": 1');
  assert.equal(callArguments("", { clock: 1 }), "");
});

test("a step without tools offers none", async () => {
  const { provider, sent } = providerOver(async () =>
    sseResponse(sse(chunk({ content: "好" }, "stop"))),
  );
  for await (const _ of provider.streamTurn({ ...REQUEST, tools: [] }));
  const body = JSON.parse(String(sent[0]!.init.body));
  assert.deepEqual([body.tools, body.tool_choice], [undefined, undefined]);
});

test("a reply cut at the output limit ends the step without words of its own", async () => {
  const events = await drain(async () =>
    sseResponse(sse(chunk({ content: "摘要" }, "length"), { choices: [], usage: {} }, "[DONE]")),
  );
  assert.deepEqual(events, [{ type: "text_delta", delta: "摘要" }, { type: "truncated" }]);
});

test("a step tells how long the endpoint found its request, also when it was cut short", async () => {
  for (const reason of ["stop", "length"]) {
    const events = await drain(async () =>
      sseResponse(
        sse(
          chunk({ content: "好" }, reason),
          { choices: [], usage: { prompt_tokens: 1234, completion_tokens: 5, total_tokens: 1239 } },
          "[DONE]",
        ),
      ),
    );
    assert.deepEqual(events.slice(1), [
      { type: "usage", inputTokens: 1234 },
      ...(reason === "length" ? [{ type: "truncated" }] : []),
    ]);
  }
});

test("a refused request is retried twice, then reported without the service's own words", async () => {
  const soon = { "retry-after-ms": "1" };
  let attempts = 0;
  const recovered = await drain(async () =>
    ++attempts < 3
      ? new Response(null, { status: 429, headers: soon })
      : sseResponse(sse(chunk({ content: "好" }, "stop"))),
  );
  assert.deepEqual([attempts, recovered], [3, [{ type: "text_delta", delta: "好" }]]);

  attempts = 0;
  await assert.rejects(
    drain(async () => {
      attempts++;
      return new Response("x".repeat(2000), { status: 502, headers: soon });
    }),
    (error: unknown) => {
      refusedAs("PROVIDER_HTTP_ERROR")(error);
      const { message, detail } = error as AgentProviderError;
      assert.doesNotMatch(message, /xxx|502/);
      assert.match(detail!, /^HTTP 502 x+$/);
      assert.equal(detail!.length, 500);
      return true;
    },
  );
  assert.equal(attempts, 3);
});

test("a request too long for the model is told apart from any other refusal, and not repeated", async () => {
  const refuse = async (status: number, message: string, more: object = {}) => {
    let attempts = 0;
    let code: AgentProviderErrorCode | undefined;
    await assert.rejects(
      drain(async () => {
        attempts++;
        return Response.json(
          { error: { message, ...more } },
          { status, headers: { "retry-after-ms": "1" } },
        );
      }),
      (error: unknown) => {
        assert.ok(error instanceof AgentProviderError);
        code = error.code;
        assert.doesNotMatch(
          error.message,
          /[a-z]{3}/,
          "the service's own words stay in the detail",
        );
        assert.match(error.detail!, new RegExp(`^HTTP ${status} `));
        return true;
      },
    );
    return [code, attempts];
  };
  for (const message of [
    "This model's maximum context length is 131072 tokens. However, you requested 140000 tokens.",
    "prompt is too long: 210000 tokens > 200000 maximum",
    "Input is too long for requested model.",
    "Your request contains too many tokens",
    "the request exceeds the available context size, try increasing it",
    "Your input exceeds the context window of this model.",
    "Invalid request: Your request exceeded model token limit: 8192",
    "Range of input length should be [1, 30720]",
  ])
    assert.deepEqual(await refuse(400, message), ["CONTEXT_OVERFLOW", 1], message);
  const coded = await refuse(400, "Bad request", { code: "context_length_exceeded" });
  assert.deepEqual(coded, ["CONTEXT_OVERFLOW", 1]);
  for (const message of [
    "Invalid value for 'tool_choice'",
    "Invalid 'messages[2].tool_calls[0].id': string too long. Expected a maximum length of 40.",
  ])
    assert.deepEqual(await refuse(400, message), ["PROVIDER_HTTP_ERROR", 1], message);
  assert.deepEqual(await refuse(429, "Rate limit reached: too many tokens per minute"), [
    "PROVIDER_HTTP_ERROR",
    3,
  ]);
});

test("a broken stream maps to its own provider error", async () => {
  const cases: [string, string, AgentProviderErrorCode][] = [
    [
      "服务报错",
      sse(chunk({ content: "半截" }), { error: { message: "overloaded" } }),
      "PROVIDER_HTTP_ERROR",
    ],
    ["非 JSON", sse("{oops"), "PROVIDER_PROTOCOL_ERROR"],
    ["正文类型错误", sse(chunk({ content: 123 })), "PROVIDER_PROTOCOL_ERROR"],
    ["工具调用类型错误", sse(toolDelta("bad" as never, { name: 1 })), "PROVIDER_PROTOCOL_ERROR"],
    ["中途断开", sse(chunk({ content: "半截" })), "STREAM_TRUNCATED"],
    ["缺少结束原因", sse(chunk({ content: "半截" }), "[DONE]"), "STREAM_TRUNCATED"],
  ];
  for (const [title, body, code] of cases)
    await assert.rejects(
      drain(async () => sseResponse(body)),
      refusedAs(code),
      title,
    );
  const { promise: reading, resolve: read } = Promise.withResolvers<void>();
  const dropped = new ReadableStream({
    start: (stream) => {
      stream.enqueue(new TextEncoder().encode(sse(chunk({ content: "半截" }))));
      void reading.then(() => stream.error(new TypeError("terminated")));
    },
  });
  await assert.rejects(async () => {
    const { provider } = providerOver(async () => new Response(dropped));
    for await (const event of provider.streamTurn(REQUEST)) {
      assert.deepEqual(event, { type: "text_delta", delta: "半截" });
      read();
    }
  }, refusedAs("STREAM_TRUNCATED"));
  assert.deepEqual(
    await drain(async () => sseResponse(sse(chunk({ content: "完整" }), chunk({}, "stop")))),
    [{ type: "text_delta", delta: "完整" }],
    "a finish reason completes a stream without [DONE]",
  );
});

test("a silent endpoint times out while a caller's own abort keeps its reason", async () => {
  const hanging = (init: RequestInit) =>
    new Promise<Response>((_, reject) =>
      init.signal?.addEventListener("abort", () => reject(init.signal?.reason)),
    );
  await assert.rejects(drain(hanging, { timeoutMs: 20 }), refusedAs("PROVIDER_TIMEOUT"));
  const caller = new AbortController();
  const pending = drain(hanging, { signal: caller.signal });
  caller.abort(new Error("用户停止"));
  await assert.rejects(pending, { message: "用户停止" });
});
