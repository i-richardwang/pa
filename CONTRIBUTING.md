# Contributing to PA

PA keeps one public product mainline. Contributions should improve the generic core or the fictional Demo; organization-specific mappings, schemas, terminology, evaluation cases, and deployment overlays belong in an external private semantic package.

## Development setup

```sh
cp .env.example .env
bun ci
uv run demo/generate_demo_data.py
bun run validate-package demo --data-dir data/demo_semantic_data
bun run check
```

The complete check formats and lints TypeScript and Python sources; type-checks all packages and tests; runs unit and Demo data tests; builds the browser and server artifacts; and checks the open-source boundary.

## Before opening a change

```sh
bun run check
```

By submitting a contribution, you agree that it is licensed under the repository's Apache License 2.0.
