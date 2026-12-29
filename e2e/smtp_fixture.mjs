import { execFileSync } from "node:child_process";
import { once } from "node:events";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { join } from "node:path";
import { text } from "node:stream/consumers";

const { SMTPServer } = createRequire(new URL("../server/package.json", import.meta.url))(
  "smtp-server",
);

/** The server child trusts this run's temporary certificate only via NODE_EXTRA_CA_CERTS. */
export async function startSmtpFixture(tmpdir) {
  const key = join(tmpdir, "smtp-key.pem");
  const cert = join(tmpdir, "smtp-cert.pem");
  execFileSync(
    "openssl",
    [
      "req",
      "-x509",
      "-newkey",
      "rsa:2048",
      "-nodes",
      "-days",
      "1",
      "-subj",
      "/CN=localhost",
      "-addext",
      "subjectAltName=IP:127.0.0.1,DNS:localhost",
      "-keyout",
      key,
      "-out",
      cert,
    ],
    { stdio: "pipe" },
  );
  const messages = [];
  const server = new SMTPServer({
    key: readFileSync(key),
    cert: readFileSync(cert),
    disabledCommands: ["AUTH"],
    disableReverseLookup: true,
    onData(stream, session, done) {
      text(stream).then((message) => {
        const [, body] = message.split("\r\n\r\n", 2);
        const content = body && Buffer.from(body, "base64").toString();
        if (!session.secure || !content || !/^\d{6}$/m.test(content)) {
          return done(new Error("Expected a code in the TLS-protected mail body only"));
        }
        messages.push(content);
        server.emit("code");
        done();
      }, done);
    },
  });
  const listener = server.listen(0, "127.0.0.1");
  await once(listener, "listening");
  return {
    env: {
      PA_SMTP_HOST: "127.0.0.1",
      PA_SMTP_PORT: String(listener.address().port),
      PA_SMTP_FROM: "pa@example.test",
      PA_SMTP_USER: "",
      PA_SMTP_PASSWORD: "",
      NODE_EXTRA_CA_CERTS: cert,
    },
    async nextMessage() {
      if (!messages.length) await once(server, "code", { signal: AbortSignal.timeout(10_000) });
      return messages.shift();
    },
    close: () => new Promise((resolve) => server.close(resolve)),
  };
}
