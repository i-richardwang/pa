#!/usr/bin/env bash
set -euo pipefail

data_dir="${PA_DEMO_DATA_DIR:-${PA_SEMANTIC_DATA_DIR:-}}"
: "${data_dir:?Set PA_DEMO_DATA_DIR to disposable Demo data}"
name="pa-smoke-$(node -p 'crypto.randomUUID()')"
image="$name:local"
cleanup() {
  docker rm -f "$name" >/dev/null 2>&1 || true
  docker image rm "$image" >/dev/null 2>&1 || true
}
trap cleanup EXIT
docker build -t "$image" -f server/Dockerfile .
export PA_AUTH_SECRET="$(node -p 'crypto.randomBytes(32).toString("hex")')"
docker run -d --name "$name" --env PA_AUTH_SECRET \
  --env PA_SERVER_DATA_DIR=/state --env PA_SEMANTIC_PACKAGE_DIR=/semantic-package \
  --env PA_SEMANTIC_DATA_DIR=/semantic --tmpfs /state \
  --mount "type=bind,src=$PWD/demo,dst=/semantic-package,readonly" \
  --mount "type=bind,src=$data_dir,dst=/semantic,readonly" "$image"
export PA_USER_PASSWORD="$(node -p 'crypto.randomBytes(24).toString("hex")')"
docker exec --env PA_USER_PASSWORD "$name" node server/dist/cli/create_user.js smoke@example.test Smoke admin
docker exec "$name" node --input-type=module -e '
  import { setTimeout } from "node:timers/promises";
  const deadline=Date.now()+30000;
  for (;;) {
    const r=await fetch("http://127.0.0.1:8788/readyz").catch(()=>null);
    if (r?.ok && (await r.json()).ok) break;
    if (Date.now()>deadline) throw new Error("Readiness deadline exceeded");
    await setTimeout(150);
  }
  const login = await fetch("http://127.0.0.1:8788/login");
  const html = await login.text();
  const styles = [...html.matchAll(/<link\b[^>]*>/gi)]
    .map(([tag]) => tag)
    .filter(tag => /\brel="stylesheet"/i.test(tag))
    .map(tag => tag.match(/\bhref="([^"]+)"/i)?.[1]);
  if (!login.ok || !styles.length) throw new Error("Login page is missing its stylesheets");
  for (const href of styles) {
    if (!href) throw new Error("Stylesheet link has no href");
    const style = await fetch(new URL(href, login.url), { redirect: "manual" });
    if (style.status !== 200 || !style.headers.get("content-type")?.startsWith("text/css")) {
      throw new Error(`Stylesheet ${href} returned ${style.status} ${style.headers.get("content-type")}`);
    }
  }'
docker stop --timeout 15 "$name"
test "$(docker inspect --format '{{.State.ExitCode}}' "$name")" = 0
