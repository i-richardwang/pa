import { strict as assert } from "node:assert";
import { once } from "node:events";
import { createServer } from "node:net";
import { test } from "bun:test";
import { createLoginMailer, readLoginMailConfig } from "../src/core/login_mail.ts";

const relay = { PA_SMTP_HOST: "smtp.example.test", PA_SMTP_FROM: "pa@example.test" };
const recipient = "user@example.test";
const otp = "035947";

test("SMTP requires a host, one sender and either both credentials or neither", () => {
  assert.deepEqual(readLoginMailConfig(relay), {
    host: relay.PA_SMTP_HOST,
    from: relay.PA_SMTP_FROM,
    port: 587,
    auth: undefined,
  });
  const secure = readLoginMailConfig({
    ...relay,
    PA_SMTP_PORT: "465",
    PA_SMTP_USER: "pa",
    PA_SMTP_PASSWORD: " pass ",
  });
  assert.equal(secure.port, 465);
  assert.deepEqual(secure.auth, { user: "pa", pass: " pass " });
  for (const invalid of [
    { PA_SMTP_HOST: "" },
    { PA_SMTP_HOST: "smtp://example.test" },
    { PA_SMTP_FROM: "" },
    { PA_SMTP_FROM: "a@example.test,b@example.test" },
    { PA_SMTP_USER: "pa" },
    { PA_SMTP_PASSWORD: "pass" },
    ...["0", "1.5", "65536", "1e2"].map((PA_SMTP_PORT) => ({ PA_SMTP_PORT })),
  ]) {
    assert.throws(() => readLoginMailConfig({ ...relay, ...invalid }), /PA_SMTP_/);
  }
});

test("login mail only puts the code in the body, with issuance time and validity", async () => {
  const messages: { to: string; subject: string; text: string }[] = [];
  const mailer = createLoginMailer(readLoginMailConfig(relay), {
    verify: async () => true,
    deliver: async (message) => messages.push(message),
  });
  await mailer.send(recipient, otp);
  assert.equal(messages.length, 1);
  assert.equal(messages[0].to, recipient);
  assert.equal(messages[0].subject, "PA Studio 登录验证码");
  assert.match(messages[0].text, /^035947$/m);
  assert.match(messages[0].text, /\d{2}:\d{2}:\d{2} UTC，5 分钟内有效/);
  assert.doesNotMatch(messages[0].text, /https?:/);
});

test("gateway failures temporarily pause login mail, recipient rejections stay private", async () => {
  const saved = console.warn;
  const logs: unknown[][] = [];
  console.warn = (...args) => logs.push(args);
  try {
    for (const code of ["EENVELOPE", "EAUTH", "ETLS", "ETIMEDOUT"]) {
      const mailer = createLoginMailer(readLoginMailConfig(relay), {
        verify: async () => true,
        deliver: async () => {
          throw Object.assign(new Error(`SMTP echo ${otp} ${recipient}`), { code });
        },
      });
      assert.equal(await mailer.available(), true);
      await mailer.send(recipient, otp);
      assert.equal(await mailer.available(), code === "EENVELOPE");
    }
  } finally {
    console.warn = saved;
  }
  assert.equal(logs.length, 4);
  const output = JSON.stringify(logs);
  assert.match(output, /EAUTH/);
  assert.match(output, /durationMs/);
  assert.doesNotMatch(output, /035947|user@example|SMTP echo/);
});

test("an anonymous relay must support STARTTLS before it receives any mail", async () => {
  const commands: string[] = [];
  const server = createServer((socket) => {
    socket.write("220 smtp.example.test ready\r\n");
    socket.on("data", (chunk) => {
      const command = chunk.toString().split(/\s/)[0];
      commands.push(command);
      if (command === "EHLO") socket.write("250 smtp.example.test\r\n");
      else socket.end("502 Not supported\r\n");
    });
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  try {
    const address = server.address();
    assert.ok(address && typeof address !== "string");
    const mailer = createLoginMailer({
      ...readLoginMailConfig(relay),
      host: address.address,
      port: address.port,
    });
    await mailer.send(recipient, otp);
    assert.equal(await mailer.available(), false);
    assert.deepEqual(commands, ["EHLO", "STARTTLS"]);
  } finally {
    server.close();
  }
});
