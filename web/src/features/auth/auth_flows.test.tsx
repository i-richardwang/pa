import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  mock,
  setSystemTime,
  test,
} from "bun:test";
import { dirname, resolve } from "node:path";
import type { ApiKey, CreatedApiKey, PrincipalView } from "@pa/server/console-protocol";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Window } from "happy-dom";
import * as React from "react";
import { CHINESE, UiScope } from "#/ui/index";

const DOM_GLOBALS = [
  "window",
  "self",
  "document",
  "navigator",
  "HTMLElement",
  "SVGElement",
  "Element",
  "Node",
  "Text",
  "Comment",
  "DocumentFragment",
  "Document",
  "HTMLInputElement",
  "HTMLButtonElement",
  "HTMLDivElement",
  "HTMLSpanElement",
  "HTMLFormElement",
  "HTMLLabelElement",
  "Event",
  "CustomEvent",
  "MouseEvent",
  "KeyboardEvent",
  "FocusEvent",
  "PointerEvent",
  "InputEvent",
  "MutationObserver",
  "ResizeObserver",
  "getComputedStyle",
  "requestAnimationFrame",
  "cancelAnimationFrame",
  "NodeFilter",
  "Range",
] as const;

const MEMBER: PrincipalView = {
  userId: "u_member",
  name: "林清",
  email: "linqing@example.com",
  role: "user",
  orgScope: { kind: "scoped", organizations: ["研发中心"], department_ids: ["dept_ai"] },
  packIds: ["core_hr"],
  packs: [
    {
      id: "core_hr",
      name: "基础人事与敬业度",
      source_count: 5,
      drilldown_sources: [],
    },
  ],
  drilldownSources: [],
};

function installHappyDom(): {
  resetBody: () => void;
  teardown: () => Promise<void>;
} {
  const win = new Window({ url: "http://localhost:8788/" });
  const saved = new Map<string, PropertyDescriptor | undefined>();
  const globalRecord = globalThis as Record<string, unknown>;

  saved.set(
    "IS_REACT_ACT_ENVIRONMENT",
    Object.getOwnPropertyDescriptor(globalThis, "IS_REACT_ACT_ENVIRONMENT"),
  );
  Object.defineProperty(globalThis, "IS_REACT_ACT_ENVIRONMENT", {
    configurable: true,
    writable: true,
    value: true,
  });

  for (const key of DOM_GLOBALS) {
    saved.set(key, Object.getOwnPropertyDescriptor(globalThis, key));
    const value =
      key === "window" || key === "self" ? win : (win as unknown as Record<string, unknown>)[key];
    if (value !== undefined) {
      const bound =
        typeof value === "function" &&
        (key === "getComputedStyle" ||
          key === "requestAnimationFrame" ||
          key === "cancelAnimationFrame")
          ? value.bind(win)
          : value;
      Object.defineProperty(globalThis, key, {
        configurable: true,
        writable: true,
        value: bound,
      });
    }
  }

  const winRecord = win as unknown as Record<string, unknown>;
  if (typeof winRecord.PointerEvent === "undefined") {
    winRecord.PointerEvent = win.MouseEvent;
  }
  if (typeof globalRecord.PointerEvent === "undefined") {
    Object.defineProperty(globalThis, "PointerEvent", {
      configurable: true,
      writable: true,
      value: win.MouseEvent,
    });
  }
  if (typeof globalRecord.ResizeObserver === "undefined") {
    Object.defineProperty(globalThis, "ResizeObserver", {
      configurable: true,
      writable: true,
      value: class {
        observe() {}
        unobserve() {}
        disconnect() {}
      },
    });
  }

  const pendingRafs = new Set<ReturnType<typeof setTimeout>>();
  const raf = (cb: FrameRequestCallback) => {
    const id = setTimeout(() => {
      pendingRafs.delete(id);
      cb(Date.now());
    }, 0);
    pendingRafs.add(id);
    return id as unknown as number;
  };
  const cancelRaf = (id: number) => {
    const handle = id as unknown as ReturnType<typeof setTimeout>;
    clearTimeout(handle);
    pendingRafs.delete(handle);
  };
  winRecord.requestAnimationFrame = raf;
  winRecord.cancelAnimationFrame = cancelRaf;
  Object.defineProperty(globalThis, "requestAnimationFrame", {
    configurable: true,
    writable: true,
    value: raf,
  });
  Object.defineProperty(globalThis, "cancelAnimationFrame", {
    configurable: true,
    writable: true,
    value: cancelRaf,
  });

  return {
    resetBody: () => {
      for (const id of pendingRafs) clearTimeout(id);
      pendingRafs.clear();
      win.document.body.innerHTML = "";
    },
    teardown: async () => {
      for (const id of pendingRafs) clearTimeout(id);
      pendingRafs.clear();
      await win.happyDOM.close();
      for (const [key, desc] of saved) {
        if (desc) {
          Object.defineProperty(globalThis, key, desc);
        } else {
          delete globalRecord[key];
        }
      }
    },
  };
}

test("认证错误优先显示结构化与已知原因，429 按状态提示，未知英文消息回退页面提示", async () => {
  const { resolveAuthErrorMessage } = await import("./auth_format");
  const fallback = "提交失败，请重试";
  for (const [body, status, expected] of [
    [{ code: "EMAIL_NOT_VERIFIED", message: "Email not verified" }, 403, "请先验证邮箱后再登录"],
    [
      { error: "invalid_client", error_description: "Invalid client" },
      400,
      "授权客户端无效，请从客户端重新连接",
    ],
    [{ message: "Too many requests. Please try again later." }, 429, "请求次数过多，请稍后重试"],
    [{ code: "UNKNOWN_REASON", message: "Unknown reason" }, 400, fallback],
    [null, 502, "服务暂时不可用，请稍后重试"],
    [{ error: { code: "FORBIDDEN", message: "请求来源未获授权" } }, 403, "请求来源未获授权"],
  ] as const) {
    expect(resolveAuthErrorMessage(body, fallback, status)).toBe(expected);
  }
});

describe("Auth / Consent / Account / API Keys 交互", () => {
  let dom: ReturnType<typeof installHappyDom>;
  let rtl: typeof import("@testing-library/react/pure");
  let authMod: typeof import("./index");
  let originalFetch: typeof globalThis.fetch;

  const sessionFnPath = resolve(import.meta.dir, "../../functions/session.ts");
  const keysFnPath = resolve(import.meta.dir, "../../functions/admin.ts");

  let principalImpl: PrincipalView | null = null;
  let publicClientImpl: (opts: { data: { client_id: string; oauth_query: string } }) => Promise<{
    client_id: string;
    client_name?: string;
    client_uri?: string;
    logo_uri?: string;
  }>;
  let listApiKeysImpl: () => Promise<ApiKey[]>;
  let createApiKeyImpl: (opts: {
    data: { name: string; expires_in_days?: number | null };
  }) => Promise<CreatedApiKey>;
  let revokeApiKeyImpl: (opts: { data: { id: string } }) => Promise<{ ok: boolean }>;

  let originalSessionExports: Record<string, unknown>;
  let originalKeysExports: Record<string, unknown>;

  beforeAll(async () => {
    const baseUiDir = dirname(Bun.resolveSync("@base-ui/react/package.json", import.meta.dir));
    const isoEffectPath = Bun.resolveSync("@base-ui/utils/useIsoLayoutEffect", baseUiDir);
    const runLayoutEffect = React.useLayoutEffect;
    mock.module(isoEffectPath, () => ({
      useIsoLayoutEffect(effect: React.EffectCallback, deps?: React.DependencyList) {
        if (typeof document !== "undefined") {
          runLayoutEffect(effect, deps);
        }
      },
    }));

    originalSessionExports = { ...(await import(sessionFnPath)) };
    originalKeysExports = { ...(await import(keysFnPath)) };

    publicClientImpl = async ({ data }) => ({
      client_id: data.client_id,
      client_name: "默认应用",
    });
    listApiKeysImpl = async () => [];
    createApiKeyImpl = async ({ data }) => ({
      id: "key_created",
      name: data.name,
      prefix: "pa_test",
      created_at: "2026-06-01T10:00:00.000Z",
      last_request: null,
      expires_at: null,
      key: "pa_secret_token_once_only_123456",
    });
    revokeApiKeyImpl = async () => ({ ok: true });

    mock.module(sessionFnPath, () => ({
      ...originalSessionExports,
      getSessionFn: async () => ({
        principal: principalImpl,
        authMode: "password",
      }),
      getPublicOAuthClientFn: (opts: { data: { client_id: string; oauth_query: string } }) =>
        publicClientImpl(opts),
    }));
    mock.module(keysFnPath, () => ({
      ...originalKeysExports,
      listApiKeysFn: () => listApiKeysImpl(),
      createApiKeyFn: (opts: { data: { name: string; expires_in_days?: number | null } }) =>
        createApiKeyImpl(opts),
      revokeApiKeyFn: (opts: { data: { id: string } }) => revokeApiKeyImpl(opts),
    }));

    dom = installHappyDom();
    rtl = await import("@testing-library/react/pure");
    authMod = await import("./index");
    originalFetch = globalThis.fetch;
  });

  beforeEach(() => {
    globalThis.fetch = originalFetch;
  });

  afterEach(() => {
    rtl.cleanup();
    dom.resetBody();
    globalThis.fetch = originalFetch;
  });

  afterAll(async () => {
    mock.module(sessionFnPath, () => originalSessionExports);
    mock.module(keysFnPath, () => originalKeysExports);
    await dom.teardown();
  });

  function renderWithQuery(node: React.ReactElement) {
    const queryClient = new QueryClient({
      defaultOptions: {
        queries: { retry: false },
        mutations: { retry: false },
      },
    });
    return {
      queryClient,
      ...rtl.render(
        <QueryClientProvider client={queryClient}>
          <UiScope labels={CHINESE}>{node}</UiScope>
        </QueryClientProvider>,
      ),
    };
  }

  test("工作邮箱只发登录码，粘贴带前导零的验证码自动提交一次并回到原链接", async () => {
    const { LoginPage } = authMod;
    const calls: unknown[] = [];
    const verified = Promise.withResolvers<Response>();
    const navigated: string[] = [];
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push([String(input), JSON.parse(String(init?.body))]);
      return calls.length === 1 ? Response.json({ success: true }) : verified.promise;
    }) as typeof fetch;
    const target = "/boards/board_1?tab=overview#top";
    const { container, queryClient } = renderWithQuery(
      <LoginPage
        authMode="email_otp"
        redirect={target}
        onNavigate={(url) => navigated.push(url)}
      />,
    );
    for (const name of ["subject-data", "admin", "session", "public"])
      queryClient.setQueryData([name, "old"], 1);
    const view = rtl.within(container);
    const email = "member@example.com";
    const input = view.getByLabelText("工作邮箱");
    expect(document.activeElement).toBe(input);
    expect(view.queryByLabelText("密码")).toBeNull();
    rtl.fireEvent.change(input, { target: { value: email } });
    rtl.fireEvent.click(view.getByRole("button", { name: "发送验证码" }));
    const code = (await view.findByLabelText("验证码")) as HTMLInputElement;
    expect(document.activeElement).toBe(code);
    expect(code.autocomplete).toBe("one-time-code");
    expect(code.inputMode).toBe("numeric");
    expect(view.getByText(email)).toBeTruthy();
    expect(view.getByRole("heading", { name: "输入 6 位验证码" })).toBeTruthy();
    expect(view.queryByText(/垃圾邮件|已发送|已发至/)).toBeNull();
    expect((view.getByRole("button", { name: /秒后可重发/ }) as HTMLButtonElement).disabled).toBe(
      true,
    );
    rtl.fireEvent.change(code, { target: { value: "01234" } });
    rtl.fireEvent.change(code, { target: { value: "01234a" } });
    expect(code.value).toBe("01234");
    expect(view.queryByText(/请只粘贴/)).toBeNull();
    expect(calls).toEqual([
      ["/api/auth/email-otp/send-verification-otp", { email, type: "sign-in" }],
    ]);
    rtl.fireEvent.paste(code, { clipboardData: { getData: () => "012 345" } });
    rtl.fireEvent.submit(code.form!);
    expect(calls.slice(1)).toEqual([["/api/auth/sign-in/email-otp", { email, otp: "012345" }]]);
    expect(navigated).toEqual([]);
    expect(view.getByRole("status").textContent).toBe("正在登录");
    expect(document.activeElement).toBe(code);
    verified.resolve(Response.json({ user: { id: "new" } }));
    await rtl.waitFor(() => expect(navigated).toEqual([target]));
    expect(code.readOnly).toBe(true);
    rtl.fireEvent.submit(code.form!);
    expect(calls).toHaveLength(2);
    expect(
      queryClient
        .getQueryCache()
        .getAll()
        .map((query) => query.queryKey),
    ).toEqual([["public", "old"]]);
  });

  test("首次收码不展示排查说明，重发后提示，切换邮箱时清除", async () => {
    const { LoginPage } = authMod;
    globalThis.fetch = (async () => Response.json({ success: true })) as unknown as typeof fetch;
    const { container } = renderWithQuery(<LoginPage authMode="email_otp" />);
    const view = rtl.within(container);
    rtl.fireEvent.change(view.getByLabelText("工作邮箱"), {
      target: { value: "member@example.com" },
    });
    rtl.fireEvent.click(view.getByRole("button", { name: "发送验证码" }));
    const input = await view.findByLabelText("验证码");
    expect(view.queryByText(/垃圾邮件/)).toBeNull();
    try {
      setSystemTime(new Date(Date.now() + 120_000));
      const resend = await view.findByRole("button", { name: "重新发送" }, { timeout: 2500 });
      expect(view.queryByText(/垃圾邮件/)).toBeNull();
      rtl.fireEvent.click(resend);
      await view.findByText(/垃圾邮件/);
      expect(document.activeElement).toBe(input);
      rtl.fireEvent.click(view.getByRole("button", { name: "修改" }));
      expect(view.queryByText(/垃圾邮件/)).toBeNull();
    } finally {
      setSystemTime();
    }
  });

  test("整封邮件只采纳唯一的验证码，网络或服务异常时保留它供手动重试", async () => {
    const { LoginPage } = authMod;
    const attempts: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      const { otp } = JSON.parse(String(init?.body));
      if (!otp) return Response.json({ success: true });
      attempts.push(otp);
      if (attempts.length === 1) throw new TypeError("Failed to fetch");
      if (attempts.length === 2) return Response.json({}, { status: 503 });
      if (attempts.length === 3) return Response.json({}, { status: 429 });
      return Response.json({ user: { id: "current" } });
    }) as typeof fetch;
    const navigated: string[] = [];
    const { container } = renderWithQuery(
      <LoginPage authMode="email_otp" onNavigate={(url) => navigated.push(url)} />,
    );
    const view = rtl.within(container);
    rtl.fireEvent.change(view.getByLabelText("工作邮箱"), {
      target: { value: "member@example.com" },
    });
    rtl.fireEvent.click(view.getByRole("button", { name: "发送验证码" }));
    const code = (await view.findByLabelText("验证码")) as HTMLInputElement;
    const paste = (text: string) =>
      rtl.fireEvent.paste(code, { clipboardData: { getData: () => text } });
    const message = [
      "请在 PA 登录页输入以下验证码，请勿转发或告知他人。",
      "",
      "012345",
      "",
      "发码时间 2026-12-29 16:21:15 UTC，5 分钟内有效。",
      "如收到多封邮件，请使用发码时间最新的一封。若非本人操作，请忽略此邮件。",
    ].join("\n");
    paste(`${message}\n旧验证码 654 321`);
    await view.findByText("请只粘贴一组 6 位验证码");
    expect(attempts).toEqual([]);
    paste(message);
    for (const failure of [/请检查网络连接后重试/, /服务暂时不可用/, /请求次数过多/]) {
      await view.findByText(failure);
      expect(code.value).toBe("012345");
      expect(document.activeElement).toBe(code);
      expect(view.queryByRole("status")).toBeNull();
      rtl.fireEvent.click(view.getByRole("button", { name: "重试登录" }));
    }
    await rtl.waitFor(() => expect(navigated).toEqual(["/boards"]));
    expect(attempts).toEqual(Array(4).fill("012345"));
  });

  for (const target of ["desktop-app://app/oauth?code=abc", "/consent?sig=abc"]) {
    test(`MCP 登录回跳 ${target}，仅桌面程序显示收尾和重新打开入口`, async () => {
      const { LoginPage } = authMod;
      const redirected: string[] = [];
      const responses = [
        Response.json({ success: true }),
        Response.json({ redirect: true, url: target }),
      ];
      globalThis.fetch = (async () => responses.shift()) as unknown as typeof fetch;
      const { container } = renderWithQuery(
        <LoginPage
          authMode="email_otp"
          oauth
          searchStr="?client_id=mcp&sig=test"
          onRedirect={(url) => redirected.push(url)}
        />,
      );
      const view = rtl.within(container);
      rtl.fireEvent.change(await view.findByLabelText("工作邮箱"), {
        target: { value: "member@example.com" },
      });
      rtl.fireEvent.click(view.getByRole("button", { name: "发送验证码" }));
      const code = (await view.findByLabelText("验证码")) as HTMLInputElement;
      expect(code.hasAttribute("maxlength")).toBe(false);
      rtl.fireEvent.change(code, { target: { value: "012 345" } });
      await rtl.waitFor(() => expect(redirected).toEqual([target]));
      if (target.startsWith("/")) {
        expect(view.queryByText(/可以关闭此页/)).toBeNull();
        expect(code.readOnly).toBe(true);
      } else {
        expect(await view.findByText("已允许「默认应用」访问 PA")).toBeTruthy();
        expect(view.queryByLabelText("验证码")).toBeNull();
        rtl.fireEvent.click(view.getByRole("button", { name: "应用没有打开？再试一次" }));
        expect(redirected).toEqual([target, target]);
      }
    });
  }

  test("改动发码中的邮箱后忽略迟到响应，邮件服务故障时可原地重试", async () => {
    const { LoginPage } = authMod;
    const stale = Promise.withResolvers<Response>();
    const responses = [
      stale.promise,
      Response.json({ code: "MAIL_UNAVAILABLE" }, { status: 503 }),
      Response.json({ success: true }),
      Response.json({ code: "INVALID_OTP" }, { status: 400 }),
    ];
    globalThis.fetch = (async () => responses.shift()) as unknown as typeof fetch;
    const { container } = renderWithQuery(<LoginPage authMode="email_otp" />);
    const view = rtl.within(container);
    const send = () => rtl.fireEvent.click(view.getByRole("button", { name: "发送验证码" }));
    const input = view.getByLabelText("工作邮箱");
    rtl.fireEvent.change(input, { target: { value: "old@example.com" } });
    send();
    rtl.fireEvent.change(input, { target: { value: "new@example.com" } });
    send();
    await view.findByText("邮件服务暂时不可用，请稍后重试");
    await rtl.act(async () => stale.resolve(Response.json({ success: true })));
    expect(view.queryByLabelText("验证码")).toBeNull();
    send();
    const code = (await view.findByLabelText("验证码")) as HTMLInputElement;
    rtl.fireEvent.change(code, { target: { value: "123456" } });
    await view.findByText("验证码有误或已过期，请重试");
    expect(code.value).toBe("");
    expect(document.activeElement).toBe(code);
    rtl.fireEvent.click(view.getByRole("button", { name: "修改" }));
    const amended = view.getByLabelText("工作邮箱") as HTMLInputElement;
    expect(amended.value).toBe("new@example.com");
    expect(document.activeElement).toBe(amended);
    expect(view.queryByRole("alert")).toBeNull();
    expect(responses).toEqual([]);
  });

  test("MCP 登录只在验码时原样续接已验证的授权请求，签名过期不回到首页", async () => {
    const { LoginPage } = authMod;
    const query = "client_id=mcp&scope=mcp%20openid&sig=abc%2B1&state=a%2fb";
    const calls: unknown[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      calls.push(JSON.parse(String(init?.body)));
      return calls.length === 1
        ? Response.json({ success: true })
        : Response.json({ error: "invalid_signature" }, { status: 400 });
    }) as typeof fetch;
    const navigated: string[] = [];
    const { container } = renderWithQuery(
      <LoginPage
        oauth
        authMode="email_otp"
        searchStr={`?${query}`}
        onNavigate={(url) => navigated.push(url)}
      />,
    );
    const view = rtl.within(container);
    await view.findByText("登录后继续授权给「默认应用」");
    const email = "member@example.com";
    rtl.fireEvent.change(view.getByLabelText("工作邮箱"), { target: { value: email } });
    rtl.fireEvent.click(view.getByRole("button", { name: "发送验证码" }));
    rtl.fireEvent.change(await view.findByLabelText("验证码"), { target: { value: "123456" } });
    await view.findByText("授权请求签名无效或已过期，请从客户端重新连接");
    expect(calls).toEqual([
      { email, type: "sign-in" },
      { email, otp: "123456", oauth_query: query },
    ]);
    expect(navigated).toEqual([]);
  });

  test("MCP 请求未通过校验时不显示客户端名称和登录表单", () => {
    const { LoginPage } = authMod;
    const { container } = renderWithQuery(
      <LoginPage authMode="email_otp" oauth searchStr="?client_id=untrusted" />,
    );
    expect(container.textContent).toContain("授权请求无效或已过期");
    expect(container.textContent).not.toContain("untrusted");
    expect(container.querySelector("form")).toBeNull();
  });

  test("LoginPage 自动聚焦邮箱、支持密码显隐、过滤非法跳转并在成功后导航", async () => {
    const { LoginPage } = authMod;
    const navigated: string[] = [];
    const fetchCalls: Array<{ url: string; init?: RequestInit }> = [];

    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      fetchCalls.push({ url: String(input), init });
      return new Response(JSON.stringify({ user: { id: "u1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });
    }) as typeof fetch;

    const { container } = renderWithQuery(
      <LoginPage
        authMode="password"
        onNavigate={(target) => navigated.push(target)}
        redirect="/explore?unit=active_headcount"
      />,
    );
    const view = rtl.within(container);

    const emailInput = view.getByLabelText("邮箱") as HTMLInputElement;
    const passwordInput = view.getByLabelText("密码") as HTMLInputElement;
    expect(document.activeElement).toBe(emailInput);

    expect(passwordInput.type).toBe("password");
    rtl.fireEvent.click(view.getByRole("button", { name: "显示密码" }));
    expect(passwordInput.type).toBe("text");
    rtl.fireEvent.click(view.getByRole("button", { name: "显示密码", pressed: true }));
    expect(passwordInput.type).toBe("password");

    rtl.fireEvent.change(emailInput, { target: { value: "member@example.com" } });
    rtl.fireEvent.change(passwordInput, { target: { value: "secret123" } });
    rtl.fireEvent.click(view.getByRole("button", { name: "登录" }));

    await rtl.waitFor(() => {
      expect(navigated).toEqual(["/explore?unit=active_headcount"]);
    });
    expect(fetchCalls).toHaveLength(1);
    expect(fetchCalls[0]?.url).toBe("/api/auth/sign-in/email");
    expect(fetchCalls[0]?.init?.credentials).toBe("include");
  });

  test("LoginPage 提交前指出缺少或无效的凭据，聚焦对应字段，改动后提示消失", () => {
    const { LoginPage } = authMod;
    let requests = 0;
    globalThis.fetch = (async () => {
      requests += 1;
      return new Response("{}");
    }) as unknown as typeof fetch;
    const { container } = renderWithQuery(<LoginPage authMode="password" />);
    const view = rtl.within(container);
    const email = view.getByLabelText("邮箱");
    const password = view.getByLabelText("密码");
    const submit = () => rtl.fireEvent.click(view.getByRole("button", { name: "登录" }));

    rtl.act(() => password.focus());
    submit();
    expect(view.getByRole("alert").textContent).toBe("请填写邮箱");
    expect(email.getAttribute("aria-invalid")).toBe("true");
    expect(document.activeElement).toBe(email);

    rtl.fireEvent.change(email, { target: { value: "someone" } });
    expect(view.queryByRole("alert")).toBeNull();
    submit();
    expect(view.getByRole("alert").textContent).toBe("请填写有效的邮箱地址");

    rtl.fireEvent.change(email, { target: { value: "someone@example.com" } });
    submit();
    expect(view.getByRole("alert").textContent).toBe("请填写密码");
    expect(document.activeElement).toBe(password);
    expect(requests).toBe(0);
  });

  test("LoginPage 阻止恶意 redirect 并展示中文登录错误", async () => {
    const { LoginPage } = authMod;
    const navigated: string[] = [];

    globalThis.fetch = (async () =>
      new Response(
        JSON.stringify({ code: "INVALID_EMAIL_OR_PASSWORD", message: "Invalid email or password" }),
        {
          status: 401,
          headers: { "Content-Type": "application/json" },
        },
      )) as unknown as typeof fetch;

    const { container } = renderWithQuery(
      <LoginPage
        authMode="password"
        onNavigate={(target) => navigated.push(target)}
        redirect="//evil.com"
      />,
    );
    const view = rtl.within(container);

    rtl.fireEvent.change(view.getByLabelText("邮箱"), { target: { value: "a@example.com" } });
    rtl.fireEvent.change(view.getByLabelText("密码"), { target: { value: "wrong" } });
    rtl.fireEvent.click(view.getByRole("button", { name: "登录" }));

    await rtl.waitFor(() => {
      expect(view.getByRole("alert").textContent).toContain("邮箱或密码不正确");
    });
    expect(navigated).toEqual([]);

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ user: { id: "u1" } }), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    rtl.fireEvent.click(view.getByRole("button", { name: "登录" }));
    await rtl.waitFor(() => {
      expect(navigated).toEqual(["/boards"]);
    });
  });

  test("LoginPage 与 ConsentPage 对 429 限流和网络异常给出正确的中文恢复提示", async () => {
    const { LoginPage, ConsentPage } = authMod;

    globalThis.fetch = (async () =>
      new Response(JSON.stringify({ message: "Too many requests. Please try again later." }), {
        status: 429,
        headers: { "Content-Type": "application/json" },
      })) as unknown as typeof fetch;

    const login = renderWithQuery(<LoginPage authMode="password" />);
    const loginView = rtl.within(login.container);
    rtl.fireEvent.change(loginView.getByLabelText("邮箱"), { target: { value: "a@example.com" } });
    rtl.fireEvent.change(loginView.getByLabelText("密码"), { target: { value: "secret123" } });
    rtl.fireEvent.click(loginView.getByRole("button", { name: "登录" }));
    await rtl.waitFor(() => {
      expect(loginView.getByRole("alert").textContent).toContain("请求次数过多，请稍后重试");
    });

    globalThis.fetch = (async () => {
      throw new TypeError("Failed to fetch");
    }) as unknown as typeof fetch;
    rtl.fireEvent.click(loginView.getByRole("button", { name: "登录" }));
    await rtl.waitFor(() => {
      const alertText = loginView.getByRole("alert").textContent ?? "";
      expect(alertText).toContain("请检查网络连接后重试");
      expect(alertText).not.toContain("Failed to fetch");
    });
    login.unmount();

    const oauthParams = new URLSearchParams({
      client_id: "mcp_client_01",
      redirect_uri: "https://client.example.test/cb",
      scope: "mcp",
      sig: "valid_sig",
    }).toString();
    const consent = renderWithQuery(<ConsentPage searchStr={`?${oauthParams}`} />);
    const consentView = rtl.within(consent.container);
    await rtl.waitFor(() => {
      expect(consentView.getByRole("heading").textContent).toContain("默认应用");
    });
    rtl.fireEvent.click(consentView.getByRole("button", { name: "允许访问" }));
    await rtl.waitFor(() => {
      const alertText = consentView.getByRole("alert").textContent ?? "";
      expect(alertText).toContain("提交失败，请重试或从客户端重新连接");
      expect(alertText).not.toContain("Failed to fetch");
    });
  });

  test("ConsentPage 展示服务端已校验的 client_id、redirect_uri、claims 与中文权限说明，并提交授权决定", async () => {
    const { ConsentPage } = authMod;
    const verifiedCalls: Array<{ client_id: string; oauth_query: string }> = [];
    principalImpl = MEMBER;
    publicClientImpl = async ({ data }) => {
      verifiedCalls.push(data);
      return {
        client_id: data.client_id,
        client_name: "Claude Desktop",
      };
    };

    const consentPosts: Array<{ accept: boolean; oauth_query: string }> = [];
    const redirected: string[] = [];
    globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
      consentPosts.push(JSON.parse(String(init?.body)) as { accept: boolean; oauth_query: string });
      return new Response(
        JSON.stringify({ url: "https://client.example.test/cb?code=abc&state=s1" }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const oauthParams = new URLSearchParams({
      client_id: "mcp_client_01",
      redirect_uri: "https://client.example.test/cb",
      scope: "openid profile mcp offline_access",
      claims: JSON.stringify({ userinfo: { email: null, department: null } }),
      sig: "valid_sig",
    }).toString();

    const { container } = renderWithQuery(
      <ConsentPage onRedirect={(url) => redirected.push(url)} searchStr={`?${oauthParams}`} />,
    );
    const view = rtl.within(container);

    await rtl.waitFor(() => {
      expect(view.getByRole("heading").textContent).toBe("允许「Claude Desktop」访问 PA？");
    });
    await rtl.waitFor(() => {
      expect(view.getByText(/linqing@example\.com/)).toBeTruthy();
    });
    expect(verifiedCalls).toEqual([{ client_id: "mcp_client_01", oauth_query: oauthParams }]);
    const details = view.getByRole("button", { name: "请求详情" });
    expect(details.getAttribute("aria-expanded")).toBe("false");
    rtl.fireEvent.click(details);
    expect(details.getAttribute("aria-expanded")).toBe("true");
    expect(view.getByText("mcp_client_01")).toBeTruthy();
    expect(view.getByText("https://client.example.test/cb")).toBeTruthy();
    expect(view.getByText("按你的数据权限使用 PA 分析工具")).toBeTruthy();
    expect(view.getByText("在本次会话结束后继续访问")).toBeTruthy();
    expect(view.getByText("确认你的账号身份")).toBeTruthy();
    expect(view.getByText("读取账号资料")).toBeTruthy();
    expect(view.getByText("读取账号信息：邮箱、department")).toBeTruthy();
    expect(view.getByText("client.example.test")).toBeTruthy();

    const allowButton = view.getByRole("button", { name: "允许访问" }) as HTMLButtonElement;
    expect(allowButton.disabled).toBe(false);
    rtl.fireEvent.click(allowButton);

    await rtl.waitFor(() => {
      expect(redirected).toEqual(["https://client.example.test/cb?code=abc&state=s1"]);
    });
    expect(consentPosts).toEqual([{ accept: true, oauth_query: oauthParams }]);
  });

  test("ConsentPage 不显示未签名请求中的任何内容，也不提供授权操作", () => {
    const { ConsentPage } = authMod;
    const { container } = renderWithQuery(
      <ConsentPage searchStr="?client_id=unverified_client&redirect_uri=https://evil.example/cb" />,
    );
    const view = rtl.within(container);

    expect(view.getByText("授权请求无效或已过期")).toBeTruthy();
    expect(container.textContent).not.toContain("unverified_client");
    expect(container.textContent).not.toContain("evil.example");
    expect(view.queryAllByRole("button")).toEqual([]);
  });

  test("ConsentPage 连不上服务时可重试，应用收到结果后本页改为收尾说明", async () => {
    const { ConsentPage } = authMod;
    let reachable = false;
    publicClientImpl = async ({ data }) => {
      if (!reachable) throw Object.assign(new Error("Bad Gateway"), { status: 502 });
      return { client_id: data.client_id, client_name: "桌面应用" };
    };
    globalThis.fetch = (async () =>
      Response.json({ url: "desktop-app://oauth/cb?code=abc" })) as unknown as typeof fetch;

    const oauthParams = new URLSearchParams({
      client_id: "mcp_client_02",
      redirect_uri: "desktop-app://oauth/cb",
      scope: "mcp",
      sig: "valid_sig",
    }).toString();
    const { container } = renderWithQuery(
      <ConsentPage onRedirect={() => {}} searchStr={`?${oauthParams}`} />,
    );
    const view = rtl.within(container);

    const retry = await view.findByRole("button", { name: "重试" });
    expect(view.getByRole("heading").textContent).toBe("暂时无法验证授权请求");
    expect(container.textContent).not.toContain("Bad Gateway");

    reachable = true;
    rtl.fireEvent.click(retry);
    rtl.fireEvent.click(await view.findByRole("button", { name: "允许访问" }));

    expect(await view.findByText("已允许「桌面应用」访问 PA")).toBeTruthy();
    expect(view.queryByRole("button", { name: "允许访问" })).toBeNull();
    expect(view.getByRole("button", { name: "应用没有打开？再试一次" })).toBeTruthy();
  });

  test("ApiKeysDialog 读取失败可重试，没有名称时不提交并指出原因", async () => {
    const { ApiKeysDialog } = authMod;
    let reachable = false;
    let created = 0;
    listApiKeysImpl = async () => {
      if (!reachable) throw Object.assign(new Error("fetch failed"), { status: 503 });
      return [];
    };
    createApiKeyImpl = async () => {
      created += 1;
      throw new Error("不应提交");
    };

    const { baseElement } = renderWithQuery(<ApiKeysDialog onOpenChange={() => {}} open />);
    const view = rtl.within(baseElement);

    const retry = await view.findByRole("button", { name: "重试" });
    expect(view.queryByText("还没有密钥")).toBeNull();
    expect(baseElement.textContent).not.toContain("fetch failed");
    reachable = true;
    rtl.fireEvent.click(retry);
    expect(await view.findByText("还没有密钥")).toBeTruthy();

    rtl.fireEvent.click(view.getByRole("button", { name: "新建密钥" }));
    await view.findByLabelText("名称");
    rtl.fireEvent.click(view.getByRole("button", { name: "创建密钥" }));
    expect(await view.findByText("请填写名称")).toBeTruthy();
    expect(created).toBe(0);
  });

  test("ApiKeysDialog 强制勾选一次性密钥保存确认，并通过 AlertDialog 二次确认吊销", async () => {
    const { ApiKeysDialog } = authMod;
    let storedKeys: ApiKey[] = [
      {
        id: "key_1",
        name: "桌面客户端",
        prefix: "pa_live1",
        created_at: "2026-05-01T08:00:00.000Z",
        last_request: null,
        expires_at: null,
      },
      {
        id: "key_2",
        name: "旧脚本",
        prefix: "pa_old99",
        created_at: "2025-01-01T08:00:00.000Z",
        last_request: "2025-02-01T09:30:00.000Z",
        expires_at: "2025-03-01T00:00:00.000Z",
      },
    ];
    const revokedIds: string[] = [];
    const createdInputs: Array<{ name: string; expires_in_days?: number | null }> = [];

    listApiKeysImpl = async () => storedKeys;
    const issuance = Promise.withResolvers<void>();
    createApiKeyImpl = async ({ data }) => {
      createdInputs.push(data);
      await issuance.promise;
      const created: CreatedApiKey = {
        id: "key_new",
        name: data.name,
        prefix: "pa_new01",
        created_at: "2026-06-01T10:00:00.000Z",
        last_request: null,
        expires_at: "2026-08-30T10:00:00.000Z",
        key: "pa_new01_super_secret_one_time_value",
      };
      storedKeys = [...storedKeys, created];
      return created;
    };
    const revocation = Promise.withResolvers<void>();
    revokeApiKeyImpl = async ({ data }) => {
      revokedIds.push(data.id);
      await revocation.promise;
      storedKeys = storedKeys.filter((item) => item.id !== data.id);
      return { ok: true };
    };

    const changes: boolean[] = [];
    const { baseElement } = renderWithQuery(
      <ApiKeysDialog onOpenChange={(open) => changes.push(open)} open />,
    );
    const view = rtl.within(baseElement);

    await rtl.waitFor(() => {
      expect(view.getByText("桌面客户端")).toBeTruthy();
    });
    const rows = view.getAllByRole("listitem");
    expect(rows).toHaveLength(2);
    expect(rows[0]!.textContent).toContain("未使用");
    expect(rows[0]!.textContent).toContain("永不过期");
    expect(rows[1]!.textContent).toContain("已过期");

    // 新建密钥流程：验证一次性密钥展示与勾选确认锁
    rtl.fireEvent.click(view.getByRole("button", { name: "新建密钥" }));
    const nameInput = await view.findByLabelText("名称");
    rtl.fireEvent.change(nameInput, { target: { value: "自动化脚本" } });
    rtl.fireEvent.click(view.getByRole("button", { name: "创建密钥" }));
    await rtl.waitFor(() => {
      expect((view.getByRole("button", { name: "取消" }) as HTMLButtonElement).disabled).toBe(true);
    });
    rtl.fireEvent.keyDown(document.body, { key: "Escape" });
    expect(changes).toEqual([]);
    issuance.resolve();

    await rtl.waitFor(() => {
      expect(view.getByText("pa_new01_super_secret_one_time_value")).toBeTruthy();
    });
    expect(createdInputs).toEqual([{ name: "自动化脚本", expires_in_days: 90 }]);
    expect(view.getByRole("button", { name: "复制密钥" })).toBeTruthy();

    const doneButton = view.getByRole("button", { name: "完成" }) as HTMLButtonElement;
    expect(doneButton.disabled).toBe(true);

    // 未勾选时尝试按 Escape 不应关闭一次性密钥窗口
    rtl.fireEvent.keyDown(document.body, { key: "Escape" });
    expect(view.getByText("pa_new01_super_secret_one_time_value")).toBeTruthy();

    // 勾选“我已安全保存此密钥”后解锁完成按钮
    const confirmCheckbox = view.getByRole("checkbox", { name: "我已安全保存此密钥" });
    expect(confirmCheckbox.getAttribute("aria-checked")).toBe("false");
    rtl.fireEvent.click(view.getByText("我已安全保存此密钥"));
    expect(confirmCheckbox.getAttribute("aria-checked")).toBe("true");
    expect(doneButton.disabled).toBe(false);

    rtl.fireEvent.click(doneButton);
    await rtl.waitFor(() => {
      expect(view.queryByText("pa_new01_super_secret_one_time_value")).toBeNull();
    });
    // 创建是同一个对话框里的一步，完成后回到列表，新密钥已在其中
    expect(view.getAllByRole("dialog")).toHaveLength(1);
    expect(await view.findByText("自动化脚本")).toBeTruthy();

    // 吊销流程：必须先经 AlertDialog 二次确认
    rtl.fireEvent.click(view.getByRole("button", { name: "吊销 桌面客户端" }));
    await rtl.waitFor(() => {
      expect(view.getByText("吊销「桌面客户端」？")).toBeTruthy();
    });
    expect(revokedIds).toEqual([]);

    // 取消不应触发吊销
    rtl.fireEvent.click(view.getByRole("button", { name: "取消" }));
    expect(revokedIds).toEqual([]);

    // 再次打开并确认吊销
    rtl.fireEvent.click(view.getByRole("button", { name: "吊销 桌面客户端" }));
    const confirmRevokeButton = await view.findByRole("button", { name: "吊销密钥" });
    rtl.fireEvent.click(confirmRevokeButton);
    await rtl.waitFor(() => {
      expect(confirmRevokeButton.getAttribute("aria-disabled")).toBe("true");
    });
    rtl.fireEvent.keyDown(document.body, { key: "Escape" });
    const confirmation = view.getByRole("alertdialog");
    expect(confirmation.hasAttribute("data-open")).toBe(true);
    rtl.fireEvent.click(confirmRevokeButton);
    revocation.resolve();
    await rtl.waitFor(() => expect(confirmation.hasAttribute("data-open")).toBe(false));
    expect(storedKeys.some((key) => key.id === "key_1")).toBe(false);
    expect(revokedIds).toEqual(["key_1"]);
  });

  test("AccountDialog 按实际授权展示角色、组织范围、数据权限包与明细权限", async () => {
    const { AccountDialog } = authMod;
    const fact = (view: ReturnType<typeof rtl.within>, label: string) =>
      view.getByText(label).parentElement?.textContent;

    // 普通用户：仅聚合包、无实名下钻
    const userRender = renderWithQuery(
      <AccountDialog onOpenChange={() => {}} open principal={MEMBER} />,
    );
    const userView = rtl.within(userRender.baseElement);
    await rtl.act(() => Promise.resolve());
    expect(userView.getByText("林清")).toBeTruthy();
    expect(userView.getByText("linqing@example.com")).toBeTruthy();
    expect(fact(userView, "角色")).toBe("角色普通用户");
    expect(fact(userView, "组织范围")).toBe("组织范围研发中心、dept_ai");
    expect(fact(userView, "数据权限包")).toBe("数据权限包基础人事与敬业度");
    expect(fact(userView, "明细权限")).toBe("明细权限未开通");
    userRender.unmount();

    const grantRender = renderWithQuery(
      <AccountDialog
        onOpenChange={() => {}}
        open
        principal={{
          ...MEMBER,
          departmentLabels: { dept_ai: "原智能事业部" },
          fieldGrants: [
            {
              id: "staff",
              title: "在职员工",
              analysis: ["绩效等级"],
              records: ["姓名", "职级"],
              personal: ["姓名"],
            },
          ],
        }}
      />,
    );
    const grantView = rtl.within(grantRender.baseElement);
    await rtl.act(() => Promise.resolve());
    expect(fact(grantView, "组织范围")).toBe("组织范围研发中心、原智能事业部");
    expect(fact(grantView, "明细权限")).toBe("明细权限1 张表可查明细 · 含实名明细");
    expect(grantView.getByText("实名字段 · 姓名")).toBeTruthy();
    expect(grantView.queryByText("绩效等级")).toBeNull();
    rtl.fireEvent.click(grantView.getByRole("button", { name: "在职员工" }));
    expect(fact(grantView, "仅汇总")).toBe("仅汇总绩效等级");
    expect(fact(grantView, "可看明细")).toBe("可看明细姓名、职级");
    grantRender.unmount();

    const emptyRender = renderWithQuery(
      <AccountDialog
        onOpenChange={() => {}}
        open
        principal={{ ...MEMBER, orgScope: { kind: "scoped" } }}
      />,
    );
    expect(fact(rtl.within(emptyRender.baseElement), "组织范围")).toBe(
      "组织范围未开通，请联系管理员",
    );
    emptyRender.unmount();

    // 零数据权限包管理员：不猜测或放大数据权限
    const zeroPackAdmin: PrincipalView = {
      userId: "u_admin",
      name: "系统管理员",
      email: "admin@example.com",
      role: "admin",
      orgScope: { kind: "all" },
      packIds: [],
      packs: [],
      drilldownSources: [],
    };
    const adminRender = renderWithQuery(
      <AccountDialog onOpenChange={() => {}} open principal={zeroPackAdmin} />,
    );
    const adminView = rtl.within(adminRender.baseElement);
    await rtl.act(() => Promise.resolve());
    expect(fact(adminView, "角色")).toBe("角色管理员");
    expect(fact(adminView, "组织范围")).toBe("组织范围全部组织");
    expect(fact(adminView, "数据权限包")).toBe("数据权限包未分配");
    expect(fact(adminView, "明细权限")).toBe("明细权限未开通");
    expect(adminView.getByText(/管理员也需要数据权限包/)).toBeTruthy();
    adminRender.unmount();

    // 开放模式
    const openRender = renderWithQuery(
      <AccountDialog
        onOpenChange={() => {}}
        open
        principal={{ ...zeroPackAdmin, openMode: true }}
      />,
    );
    const openView = rtl.within(openRender.baseElement);
    await rtl.act(() => Promise.resolve());
    expect(fact(openView, "数据权限包")).toBe("数据权限包全部数据（开放模式）");
    expect(fact(openView, "明细权限")).toBe("明细权限全部实体表");
  });
});
