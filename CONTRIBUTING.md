# Contributing to PA

PA keeps one public product mainline. Contributions should improve the generic core or the fictional Demo; organization-specific mappings, schemas, terminology, evaluation cases, and deployment overlays belong in an external private semantic package.

## Development setup

Use uv and the Bun version pinned by `packageManager` in the root [package.json](package.json). Bun runs the CLI, tests and HTTP server directly from TypeScript.

```sh
cp .env.example .env
bun ci
PA_DEMO_AS_OF_MONTH=2026-11 uv run demo/generate_demo_data.py
bun run validate-package demo --data-dir data/demo_semantic_data
bun run check
```

The fixed month matches the Demo regression fixtures in CI. Omit `PA_DEMO_AS_OF_MONTH` to explore data through the previous month.

The complete check verifies formatting, lint rules, types, architecture and the open-source boundary. It runs the Bun and Python tests and builds the browser, SSR and widget assets in `web/dist`.

## Before opening a change

```sh
bun run check
```

By submitting a contribution, you agree that it is licensed under the repository's Apache License 2.0.
