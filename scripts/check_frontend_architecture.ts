import { readdirSync, readFileSync, statSync } from "node:fs";
import { builtinModules } from "node:module";
import { dirname, posix, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "@babel/parser";
import traverseModule, { type NodePath } from "@babel/traverse";
import type * as t from "@babel/types";

const traverse =
  typeof traverseModule === "function"
    ? traverseModule
    : (traverseModule as unknown as { default: typeof traverseModule }).default;

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const TEST_FILE_RE = /\.(?:test|spec)\.tsx?$/;
const DECL_FILE_RE = /\.d\.tsx?$/;
const HEX_COLOR_RE =
  /(?<![0-9a-zA-Z_-])#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g;

const NODE_BUILTINS = new Set<string>(
  builtinModules.flatMap((mod) => (mod.startsWith("node:") ? [mod, mod.slice(5)] : [mod])),
);

const PROTOCOL_ROUTE_FILES = new Set([
  "web/src/routes/healthz.ts",
  "web/src/routes/readyz.ts",
  "web/src/routes/mcp.ts",
  "web/src/routes/[.]well-known.$.ts",
  "web/src/routes/api.auth.$.ts",
  "web/src/routes/api.agent.stream.ts",
]);

type WebLayer =
  | "lib"
  | "ui/primitives"
  | "ui/kit"
  | "ui/shell"
  | "ui/barrel"
  | "functions"
  | "queries"
  | "features"
  | "routes"
  | "routes/protocol"
  | "widgets"
  | "server-entry"
  | "router"
  | "styles"
  | "route-tree";

type GuardedTarget =
  | WebLayer
  | "@pa/result-view"
  | "@pa/kernel/protocol"
  | "@pa/kernel"
  | "@pa/server/protocol"
  | "@pa/server/runtime"
  | "@pa/server/*"
  | "@base-ui/react";

const ALLOWED_TARGETS: Record<WebLayer, ReadonlySet<GuardedTarget>> = {
  lib: new Set<GuardedTarget>(["lib", "@pa/kernel/protocol"]),
  "ui/primitives": new Set<GuardedTarget>([
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@base-ui/react",
  ]),
  "ui/kit": new Set<GuardedTarget>([
    "ui/kit",
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
  ]),
  "ui/shell": new Set<GuardedTarget>([
    "ui/shell",
    "ui/kit",
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
  ]),
  "ui/barrel": new Set<GuardedTarget>([
    "ui/shell",
    "ui/kit",
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
  ]),
  functions: new Set<GuardedTarget>([
    "functions",
    "lib",
    "@pa/kernel/protocol",
    "@pa/kernel",
    "@pa/server/protocol",
    "@pa/server/runtime",
    "@pa/server/*",
  ]),
  queries: new Set<GuardedTarget>(["queries", "functions", "lib", "@pa/kernel/protocol"]),
  features: new Set<GuardedTarget>([
    "features",
    "ui/barrel",
    "ui/shell",
    "ui/kit",
    "ui/primitives",
    "queries",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
  ]),
  routes: new Set<GuardedTarget>([
    "routes",
    "features",
    "ui/barrel",
    "ui/shell",
    "ui/kit",
    "ui/primitives",
    "queries",
    "lib",
    "styles",
    "@pa/result-view",
    "@pa/kernel/protocol",
  ]),
  "routes/protocol": new Set<GuardedTarget>([
    "routes/protocol",
    "lib",
    "@pa/server/protocol",
    "@pa/server/runtime",
  ]),
  widgets: new Set<GuardedTarget>(["widgets", "lib", "@pa/result-view", "@pa/kernel/protocol"]),
  "server-entry": new Set<GuardedTarget>([
    "functions",
    "lib",
    "@pa/kernel/protocol",
    "@pa/kernel",
    "@pa/server/protocol",
    "@pa/server/runtime",
    "@pa/server/*",
  ]),
  router: new Set<GuardedTarget>(["queries", "lib", "routes", "route-tree", "@pa/kernel/protocol"]),
  styles: new Set<GuardedTarget>(["styles"]),
  "route-tree": new Set<GuardedTarget>(["routes", "routes/protocol"]),
};

const STRICT_UI_LAYERS = new Set<WebLayer>(["features", "routes", "ui/kit", "ui/shell"]);
/** Where a result card is drawn outside the console: its controls are the card's own popups. */
const CARD_SURFACE = "card surface";

export type Violation = {
  file: string;
  line: number;
  rule: string;
  message: string;
};

type SpecifierRef = {
  typeOnly: boolean;
  specifier: string;
  line: number;
};

type ParsedFile = {
  file: string;
  specifiers: SpecifierRef[];
  violations: Violation[];
};

function toPosix(filePath: string): string {
  return filePath.replace(/\\/g, "/");
}

function stripSpecifierQuery(specifier: string): string {
  const queryIdx = specifier.indexOf("?");
  const hashIdx = specifier.indexOf("#");
  const cut =
    queryIdx >= 0 && hashIdx >= 0
      ? Math.min(queryIdx, hashIdx)
      : queryIdx >= 0
        ? queryIdx
        : hashIdx;
  return cut >= 0 ? specifier.slice(0, cut) : specifier;
}

function classifyWebPath(repoRelPath: string): WebLayer | null {
  if (
    repoRelPath === "web/src/server.ts" ||
    repoRelPath === "web/src/server" ||
    repoRelPath === "web/src/start.ts" ||
    repoRelPath === "web/src/start"
  ) {
    return "server-entry";
  }
  if (repoRelPath === "web/src/router.tsx" || repoRelPath === "web/src/router") return "router";
  if (repoRelPath === "web/src/routeTree.gen.ts" || repoRelPath === "web/src/routeTree.gen") {
    return "route-tree";
  }
  if (
    repoRelPath === "web/src/ui/index.ts" ||
    repoRelPath === "web/src/ui/index" ||
    repoRelPath === "web/src/ui"
  ) {
    return "ui/barrel";
  }
  if (repoRelPath.startsWith("web/src/lib/") || repoRelPath === "web/src/lib") return "lib";
  if (repoRelPath.startsWith("web/src/ui/primitives/") || repoRelPath === "web/src/ui/primitives") {
    return "ui/primitives";
  }
  if (repoRelPath.startsWith("web/src/ui/kit/") || repoRelPath === "web/src/ui/kit") {
    return "ui/kit";
  }
  if (repoRelPath.startsWith("web/src/ui/shell/") || repoRelPath === "web/src/ui/shell") {
    return "ui/shell";
  }
  if (repoRelPath.startsWith("web/src/functions/") || repoRelPath === "web/src/functions") {
    return "functions";
  }
  if (repoRelPath.startsWith("web/src/queries/") || repoRelPath === "web/src/queries") {
    return "queries";
  }
  if (repoRelPath.startsWith("web/src/features/") || repoRelPath === "web/src/features") {
    return "features";
  }
  if (PROTOCOL_ROUTE_FILES.has(repoRelPath) || PROTOCOL_ROUTE_FILES.has(`${repoRelPath}.ts`)) {
    return "routes/protocol";
  }
  if (repoRelPath.startsWith("web/src/routes/") || repoRelPath === "web/src/routes") {
    return "routes";
  }
  if (repoRelPath.startsWith("web/src/widgets/") || repoRelPath === "web/src/widgets") {
    return "widgets";
  }
  if (repoRelPath.startsWith("web/src/styles/") || repoRelPath === "web/src/styles") {
    return "styles";
  }
  return null;
}

function classifyPackageTarget(specifier: string): GuardedTarget | null {
  if (specifier === "@pa/result-view" || specifier.startsWith("@pa/result-view/")) {
    return "@pa/result-view";
  }
  if (specifier === "@pa/kernel/protocol") return "@pa/kernel/protocol";
  if (specifier === "@pa/kernel" || specifier.startsWith("@pa/kernel/")) return "@pa/kernel";
  if (specifier === "@pa/server/protocol") return "@pa/server/protocol";
  if (specifier === "@pa/server/runtime") return "@pa/server/runtime";
  if (specifier === "@pa/server" || specifier.startsWith("@pa/server/")) {
    return "@pa/server/*";
  }
  if (specifier === "@base-ui/react" || specifier.startsWith("@base-ui/react/")) {
    return "@base-ui/react";
  }
  return null;
}

function isRuntimeBuiltinSpecifier(specifier: string): boolean {
  return (
    specifier.startsWith("node:") ||
    specifier.startsWith("bun:") ||
    specifier === "bun" ||
    NODE_BUILTINS.has(specifier)
  );
}

function isBaseUiSpecifier(specifier: string): boolean {
  return specifier === "@base-ui/react" || specifier.startsWith("@base-ui/react/");
}

function staticStringValue(node: t.Node | null | undefined): string | null {
  if (!node) return null;
  if (node.type === "StringLiteral") return node.value;
  if (node.type === "TemplateLiteral" && node.expressions.length === 0) {
    return node.quasis[0]?.value.cooked ?? node.quasis[0]?.value.raw ?? null;
  }
  return null;
}

function isCryptoObject(node: t.Expression | t.V8IntrinsicIdentifier): boolean {
  if (node.type === "Identifier") return node.name === "crypto";
  if (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") {
    if (!node.computed && node.property.type === "Identifier" && node.property.name === "crypto") {
      return true;
    }
    if (
      node.computed &&
      node.property.type === "StringLiteral" &&
      node.property.value === "crypto"
    ) {
      return true;
    }
  }
  return false;
}

function isRandomUuidProperty(node: t.MemberExpression | t.OptionalMemberExpression): boolean {
  if (
    !node.computed &&
    node.property.type === "Identifier" &&
    node.property.name === "randomUUID"
  ) {
    return true;
  }
  if (
    node.computed &&
    node.property.type === "StringLiteral" &&
    node.property.value === "randomUUID"
  ) {
    return true;
  }
  return false;
}

function collectHexLiteralsInAttr(
  node: t.Node | null | undefined,
  propName: string,
  file: string,
  violations: Violation[],
): void {
  if (!node) return;
  if (node.type === "StringLiteral") {
    const matches = node.value.match(HEX_COLOR_RE);
    if (matches) {
      for (const hex of matches) {
        violations.push({
          file,
          line: node.loc?.start.line ?? 1,
          rule: "no-bare-hex-color",
          message: `Bare hex color "${hex}" in JSX ${propName} prop; use design tokens instead`,
        });
      }
    }
    return;
  }
  if (node.type === "TemplateElement") {
    const text = node.value.cooked ?? node.value.raw;
    const matches = text.match(HEX_COLOR_RE);
    if (matches) {
      for (const hex of matches) {
        violations.push({
          file,
          line: node.loc?.start.line ?? 1,
          rule: "no-bare-hex-color",
          message: `Bare hex color "${hex}" in JSX ${propName} prop; use design tokens instead`,
        });
      }
    }
    return;
  }
  if (
    node.type === "TSAsExpression" ||
    node.type === "TSSatisfiesExpression" ||
    node.type === "TSNonNullExpression" ||
    node.type === "TSTypeAssertion"
  ) {
    collectHexLiteralsInAttr(node.expression, propName, file, violations);
    return;
  }
  if (node.type.startsWith("TS")) return;

  for (const [key, value] of Object.entries(node)) {
    if (
      key === "loc" ||
      key === "start" ||
      key === "end" ||
      key === "typeAnnotation" ||
      key === "typeParameters" ||
      key === "leadingComments" ||
      key === "trailingComments" ||
      key === "innerComments"
    ) {
      continue;
    }
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && "type" in item) {
          collectHexLiteralsInAttr(item as t.Node, propName, file, violations);
        }
      }
    } else if (value && typeof value === "object" && "type" in value) {
      collectHexLiteralsInAttr(value as t.Node, propName, file, violations);
    }
  }
}

function resolveLocalPath(fromFile: string, rawSpecifier: string): string | null {
  if (fromFile.startsWith(KERNEL)) {
    if (rawSpecifier === "@pa/kernel") return `${KERNEL}index.ts`;
    if (rawSpecifier === "@pa/kernel/protocol") return `${KERNEL}protocol.ts`;
  }
  if (rawSpecifier.startsWith("#/")) {
    const clean = stripSpecifierQuery(rawSpecifier.slice(2));
    return posix.normalize(`web/src/${clean}`);
  }
  if (rawSpecifier.startsWith("./") || rawSpecifier.startsWith("../")) {
    const clean = stripSpecifierQuery(rawSpecifier);
    return posix.normalize(posix.join(posix.dirname(fromFile), clean));
  }
  return null;
}

function resolveToExistingSourceFile(
  candidateRepoPath: string,
  knownFiles: ReadonlySet<string>,
): string | null {
  if (knownFiles.has(candidateRepoPath)) return candidateRepoPath;
  const candidates = [
    candidateRepoPath.replace(/\.js$/, ".ts"),
    `${candidateRepoPath}.ts`,
    `${candidateRepoPath}.tsx`,
    `${candidateRepoPath}/index.ts`,
    `${candidateRepoPath}/index.tsx`,
  ];
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

export function analyzeFile(file: string, code: string): ParsedFile {
  const violations: Violation[] = [];
  const specifiers: SpecifierRef[] = [];

  const isWeb = file.startsWith("web/src/");
  const isBrowserPkg = file.startsWith("packages/result-view/src/");
  const webLayer = isWeb ? classifyWebPath(file) : null;
  const strictUi = webLayer !== null && STRICT_UI_LAYERS.has(webLayer);
  const cardSurface = isBrowserPkg || webLayer === "widgets";
  const controlScope = strictUi ? webLayer : cardSurface ? CARD_SURFACE : null;

  if (isWeb && !webLayer) {
    violations.push({
      file,
      line: 1,
      rule: "web-layer-classification",
      message: `Unclassified file under web/src/; place it inside a declared architecture layer`,
    });
  }

  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(code, {
      sourceType: "module",
      plugins: ["typescript", "jsx"],
      errorRecovery: false,
    });
  } catch (error) {
    const line =
      typeof error === "object" &&
      error !== null &&
      "loc" in error &&
      typeof (error as { loc?: { line?: number } }).loc?.line === "number"
        ? (error as { loc: { line: number } }).loc.line
        : 1;
    violations.push({
      file,
      line,
      rule: "parse-error",
      message: `Failed to parse AST: ${error instanceof Error ? error.message : String(error)}`,
    });
    return { file, specifiers, violations };
  }

  const recordSpecifier = (specifier: string, line: number, typeOnly = false): void => {
    specifiers.push({ specifier, line, typeOnly });

    // Rule 2: Zero direct @base-ui/react imports outside web/src/ui/primitives/
    if (isBaseUiSpecifier(specifier) && webLayer !== "ui/primitives") {
      violations.push({
        file,
        line,
        rule: "no-direct-base-ui",
        message: `Direct "${specifier}" import is only allowed inside web/src/ui/primitives/`,
      });
    }

    // Rule 7: Zero node:* or bun:* imports in packages/result-view/src/
    if (isBrowserPkg && isRuntimeBuiltinSpecifier(specifier)) {
      violations.push({
        file,
        line,
        rule: "no-runtime-builtin-in-browser-package",
        message: `Browser-safe package cannot import runtime builtin "${specifier}"`,
      });
    }

    if (!isWeb) return;

    // Rule 6: Zero relative cross-package imports into server/ (or escaping web/src/)
    const localPath = resolveLocalPath(file, specifier);
    if (localPath !== null) {
      if (!localPath.startsWith("web/src/")) {
        const isServerRel =
          localPath === "server" ||
          localPath.startsWith("server/") ||
          specifier.includes("../server/");
        violations.push({
          file,
          line,
          rule: isServerRel ? "no-relative-server-import" : "no-cross-package-relative-import",
          message: isServerRel
            ? `Relative cross-package import "${specifier}" into server/ is forbidden; use "@pa/server/*"`
            : `Relative import "${specifier}" escapes web/src/ (resolved to "${localPath}")`,
        });
        return;
      }

      // Rule 1: Unidirectional layer DAG inside web/src/
      if (webLayer) {
        const targetLayer = classifyWebPath(localPath);
        if (!targetLayer) {
          violations.push({
            file,
            line,
            rule: "layer-dag",
            message: `Import "${specifier}" resolves to unclassified path "${localPath}"`,
          });
          return;
        }
        if (!ALLOWED_TARGETS[webLayer].has(targetLayer)) {
          violations.push({
            file,
            line,
            rule: "layer-dag",
            message: `Layer "${webLayer}" cannot import "${targetLayer}" via "${specifier}"`,
          });
        }
      }
      return;
    }

    // Rule 1 for workspace & guarded external packages inside web/src/
    if (webLayer) {
      const pkgTarget = classifyPackageTarget(specifier);
      if (pkgTarget && !ALLOWED_TARGETS[webLayer].has(pkgTarget)) {
        // Skip duplicate error when Rule 2 already flagged @base-ui/react
        if (pkgTarget !== "@base-ui/react") {
          violations.push({
            file,
            line,
            rule: "layer-dag",
            message: `Layer "${webLayer}" cannot import "${pkgTarget}" via "${specifier}"`,
          });
        }
      }
    }
  };

  traverse(ast, {
    ImportDeclaration({ node }: NodePath<t.ImportDeclaration>) {
      recordSpecifier(
        node.source.value,
        node.source.loc?.start.line ?? 1,
        node.importKind === "type" ||
          (node.specifiers.length > 0 &&
            node.specifiers.every((s) => s.type === "ImportSpecifier" && s.importKind === "type")),
      );
    },
    ExportNamedDeclaration({ node }: NodePath<t.ExportNamedDeclaration>) {
      if (node.source)
        recordSpecifier(
          node.source.value,
          node.source.loc?.start.line ?? 1,
          node.exportKind === "type" ||
            (node.specifiers.length > 0 &&
              node.specifiers.every(
                (s) => s.type === "ExportSpecifier" && s.exportKind === "type",
              )),
        );
    },
    ExportAllDeclaration({ node }: NodePath<t.ExportAllDeclaration>) {
      recordSpecifier(
        node.source.value,
        node.source.loc?.start.line ?? 1,
        node.exportKind === "type",
      );
    },
    TSImportType({ node }: NodePath<t.TSImportType>) {
      recordSpecifier(node.argument.value, node.loc?.start.line ?? 1, true);
    },
    CallExpression(path: NodePath<t.CallExpression>) {
      const { callee, arguments: args } = path.node;
      if (callee.type === "Import") {
        const value = staticStringValue(args[0]);
        if (value) recordSpecifier(value, path.node.loc?.start.line ?? 1);
      } else if (callee.type === "Identifier" && callee.name === "require") {
        const value = staticStringValue(args[0]);
        if (value) recordSpecifier(value, path.node.loc?.start.line ?? 1);
      }
    },
    JSXOpeningElement(path: NodePath<t.JSXOpeningElement>) {
      if (!controlScope) return;

      // Rule 3: Zero native <select>, <details>, or <input type="month">, in the console and on
      // every surface a result card is drawn on
      if (path.node.name.type === "JSXIdentifier") {
        const tag = path.node.name.name;
        const line = path.node.loc?.start.line ?? 1;
        if (tag === "select") {
          violations.push({
            file,
            line,
            rule: "no-native-control",
            message: `Native <select> is forbidden in "${controlScope}"; use ${cardSurface ? "a CardPopup control" : 'Select primitive from "#/ui/primitives"'}`,
          });
        } else if (tag === "details") {
          violations.push({
            file,
            line,
            rule: "no-native-control",
            message: `Native <details> is forbidden in "${controlScope}"; use ${cardSurface ? "a disclosure button" : "Sheet, Dialog, or disclosure primitive"}`,
          });
        } else if (tag === "input") {
          for (const attr of path.node.attributes) {
            if (
              attr.type === "JSXAttribute" &&
              attr.name.type === "JSXIdentifier" &&
              attr.name.name === "type"
            ) {
              const typeVal =
                attr.value?.type === "StringLiteral"
                  ? attr.value.value
                  : attr.value?.type === "JSXExpressionContainer"
                    ? staticStringValue(attr.value.expression)
                    : null;
              if (typeVal === "month") {
                violations.push({
                  file,
                  line: attr.loc?.start.line ?? line,
                  rule: "no-native-control",
                  message: `Native <input type="month"> is forbidden in "${controlScope}"; use ${cardSurface ? "the card's clock control" : "MonthPicker primitive"}`,
                });
              }
            }
          }
        }
      }

      // Rule 5: Zero bare #hex color literals in JSX className or style props
      if (!strictUi) return;
      for (const attr of path.node.attributes) {
        if (
          attr.type === "JSXAttribute" &&
          attr.name.type === "JSXIdentifier" &&
          (attr.name.name === "className" || attr.name.name === "style")
        ) {
          collectHexLiteralsInAttr(attr.value, attr.name.name, file, violations);
        }
      }
    },
    MemberExpression(path: NodePath<t.MemberExpression>) {
      // Rule 4: Zero crypto.randomUUID() calls in web/src/ except web/src/lib/uuid.ts
      if (!isWeb || file === "web/src/lib/uuid.ts") return;
      if (isRandomUuidProperty(path.node) && isCryptoObject(path.node.object)) {
        violations.push({
          file,
          line: path.node.loc?.start.line ?? 1,
          rule: "no-crypto-random-uuid",
          message: `Direct crypto.randomUUID() is forbidden in web/src/; use randomUuid() from "#/lib/uuid"`,
        });
      }
    },
    OptionalMemberExpression(path: NodePath<t.OptionalMemberExpression>) {
      if (!isWeb || file === "web/src/lib/uuid.ts") return;
      if (isRandomUuidProperty(path.node) && isCryptoObject(path.node.object)) {
        violations.push({
          file,
          line: path.node.loc?.start.line ?? 1,
          rule: "no-crypto-random-uuid",
          message: `Direct crypto.randomUUID() is forbidden in web/src/; use randomUuid() from "#/lib/uuid"`,
        });
      }
    },
  });

  return { file, specifiers, violations };
}

export function detectCycles(parsedSources: readonly ParsedFile[]): Violation[] {
  const knownFiles = new Set(parsedSources.map((entry) => entry.file));
  const adjacency = new Map<string, { target: string; line: number }[]>();

  for (const entry of parsedSources) {
    const edges: { target: string; line: number }[] = [];
    const seenTargets = new Set<string>();
    for (const ref of entry.specifiers) {
      const localPath = resolveLocalPath(entry.file, ref.specifier);
      if (!localPath) continue;
      const target = resolveToExistingSourceFile(localPath, knownFiles);
      if (!target || seenTargets.has(target)) continue;
      seenTargets.add(target);
      edges.push({ target, line: ref.line });
    }
    edges.sort((a, b) => a.target.localeCompare(b.target));
    adjacency.set(entry.file, edges);
  }

  // Tarjan's strongly connected components algorithm for deterministic cycle detection
  let index = 0;
  const indices = new Map<string, number>();
  const lowlink = new Map<string, number>();
  const onStack = new Set<string>();
  const stack: string[] = [];
  const sccs: string[][] = [];

  function strongConnect(node: string): void {
    indices.set(node, index);
    lowlink.set(node, index);
    index += 1;
    stack.push(node);
    onStack.add(node);

    for (const edge of adjacency.get(node) ?? []) {
      if (!indices.has(edge.target)) {
        strongConnect(edge.target);
        lowlink.set(node, Math.min(lowlink.get(node)!, lowlink.get(edge.target)!));
      } else if (onStack.has(edge.target)) {
        lowlink.set(node, Math.min(lowlink.get(node)!, indices.get(edge.target)!));
      }
    }

    if (lowlink.get(node) === indices.get(node)) {
      const component: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        component.push(member);
      } while (member !== node);
      sccs.push(component);
    }
  }

  const sortedNodes = [...knownFiles].sort();
  for (const node of sortedNodes) {
    if (!indices.has(node)) strongConnect(node);
  }

  const violations: Violation[] = [];
  for (const component of sccs) {
    component.sort();
    const members = new Set(component);
    if (component.length === 1) {
      const single = component[0]!;
      const selfEdge = (adjacency.get(single) ?? []).find((e) => e.target === single);
      if (selfEdge) {
        violations.push({
          file: single,
          line: selfEdge.line,
          rule: "no-circular-imports",
          message: `Circular import detected: ${single} -> ${single}`,
        });
      }
      continue;
    }

    // BFS shortest cycle starting from the lexicographically smallest member
    const start = component[0]!;
    const queue: { node: string; path: string[]; firstLine: number }[] = [];
    const visited = new Set<string>();
    for (const edge of adjacency.get(start) ?? []) {
      if (!members.has(edge.target)) continue;
      if (edge.target === start) {
        queue.push({ node: start, path: [start, start], firstLine: edge.line });
        break;
      }
      visited.add(edge.target);
      queue.push({ node: edge.target, path: [start, edge.target], firstLine: edge.line });
    }

    let foundPath: string[] | null = null;
    let foundLine = 1;
    while (queue.length > 0 && !foundPath) {
      const current = queue.shift()!;
      if (current.path.length > 1 && current.node === start) {
        foundPath = current.path;
        foundLine = current.firstLine;
        break;
      }
      for (const edge of adjacency.get(current.node) ?? []) {
        if (!members.has(edge.target)) continue;
        if (edge.target === start) {
          foundPath = [...current.path, start];
          foundLine = current.firstLine;
          break;
        }
        if (!visited.has(edge.target)) {
          visited.add(edge.target);
          queue.push({
            node: edge.target,
            path: [...current.path, edge.target],
            firstLine: current.firstLine,
          });
        }
      }
    }

    const cycleChain = foundPath ?? [...component, start];
    violations.push({
      file: start,
      line: foundLine,
      rule: "no-circular-imports",
      message: `Circular import detected: ${cycleChain.join(" -> ")}`,
    });
  }

  return violations;
}

function walkSourceFiles(rootDir: string): string[] {
  const results: string[] = [];
  let entries: string[];
  try {
    entries = readdirSync(rootDir);
  } catch {
    return results;
  }
  entries.sort();
  for (const name of entries) {
    const abs = resolve(rootDir, name);
    const stat = statSync(abs);
    if (stat.isDirectory()) {
      results.push(...walkSourceFiles(abs));
      continue;
    }
    if (!name.endsWith(".ts") && !name.endsWith(".tsx")) continue;
    if (TEST_FILE_RE.test(name) || DECL_FILE_RE.test(name)) continue;
    const rel = toPosix(relative(REPO_ROOT, abs));
    if (rel === "web/src/routeTree.gen.ts") continue;
    results.push(rel);
  }
  return results;
}

const KERNEL = "packages/kernel/src/";
const SERVER_MODULES = new Set(
  [
    "compiler",
    "executor",
    "type_checker",
    "narrator",
    "expr_parser",
    "hybrid",
    "instructions",
    "digest",
    "lifecycle",
    "metric_revision",
    "view",
  ].map((name) => `${KERNEL + name}.ts`),
);
export function protocolViolations(files: readonly ParsedFile[]): Violation[] {
  const modules = new Map(files.map((m) => [m.file, m]));
  const known = new Set(modules.keys());
  const visited = new Set<string>();
  const violations: Violation[] = [];
  function visit(file: string, path: string[]) {
    if (visited.has(file)) return;
    visited.add(file);
    for (const { specifier, line, typeOnly } of modules.get(file)?.specifiers ?? []) {
      if (typeOnly) continue;
      const local = resolveLocalPath(file, specifier);
      const target = local && resolveToExistingSourceFile(local, known);
      if (
        isRuntimeBuiltinSpecifier(specifier) ||
        specifier.startsWith("@duckdb/") ||
        (target && SERVER_MODULES.has(target)) ||
        (local && !target)
      ) {
        violations.push({
          file,
          line,
          rule: "kernel-protocol-boundary",
          message: `Browser protocol reaches forbidden or unresolved runtime dependency: ${[...path, file, target ?? specifier].join(" -> ")}`,
        });
      } else if (target) visit(target, [...path, file]);
    }
  }
  visit(`${KERNEL}protocol.ts`, []);
  return violations;
}
function checkRepository(): { fileCount: number; violations: Violation[] } {
  const scanRoots = [
    resolve(REPO_ROOT, "web/src"),
    resolve(REPO_ROOT, "packages/result-view/src"),
    resolve(REPO_ROOT, KERNEL),
  ];

  const files = scanRoots.flatMap((dir) => walkSourceFiles(dir));
  const parsedSources: ParsedFile[] = [];
  const violations: Violation[] = [];

  for (const file of files) {
    const code = readFileSync(resolve(REPO_ROOT, file), "utf8");
    const parsed = analyzeFile(file, code);
    violations.push(...parsed.violations);
    if (file.startsWith("web/src/") || file.startsWith(KERNEL)) {
      parsedSources.push(parsed);
    }
  }

  violations.push(...detectCycles(parsedSources), ...protocolViolations(parsedSources));
  violations.sort(
    (a, b) => a.file.localeCompare(b.file) || a.line - b.line || a.rule.localeCompare(b.rule),
  );
  return { fileCount: files.length, violations };
}

function assertSelfTest(condition: boolean, label: string): void {
  if (!condition) {
    throw new Error(`Self-test failed: ${label}`);
  }
}

function runSelfTest(): void {
  // Rule 1: Layer DAG positive & negative
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Page.tsx",
      `import { getSession } from "#/functions/session";`,
    ).violations.some((v) => v.rule === "layer-dag"),
    "features -> functions rejected",
  );
  assertSelfTest(
    analyzeFile("web/src/widgets/card.tsx", `import "#/styles/app.css";`).violations.some(
      (v) => v.rule === "layer-dag",
    ),
    "widgets -> styles/app.css rejected",
  );
  assertSelfTest(
    analyzeFile("web/src/lib/helper.ts", `import type { AgentEvent } from "@pa/kernel/protocol";`)
      .violations.length === 0,
    "lib -> @pa/kernel/protocol allowed",
  );
  assertSelfTest(
    analyzeFile("web/src/routes/healthz.ts", `import { handleHealthz } from "@pa/server/protocol";`)
      .violations.length === 0,
    "protocol route -> @pa/server/protocol allowed",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/routes/login.tsx",
      `import { handleHealthz } from "@pa/server/protocol";`,
    ).violations.some((v) => v.rule === "layer-dag"),
    "UI route -> @pa/server/protocol rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/widgets/card.tsx",
      `import type { CrystalBoxPayload } from "@pa/kernel/protocol";`,
    ).violations.length === 0,
    "widgets -> @pa/kernel/protocol allowed",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Card.tsx",
      `import { executeUnit } from "@pa/kernel";`,
    ).violations.some((v) => v.rule === "layer-dag"),
    "features -> @pa/kernel root rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/lib/kernel.ts",
      `import { compileGraph } from "@pa/kernel/compiler";`,
    ).violations.some((v) => v.rule === "layer-dag"),
    "lib -> non-protocol @pa/kernel subpath rejected",
  );

  // Rule 2: Direct @base-ui/react imports
  assertSelfTest(
    analyzeFile(
      "web/src/ui/kit/foo.tsx",
      `import { Dialog } from "@base-ui/react/dialog";`,
    ).violations.some((v) => v.rule === "no-direct-base-ui"),
    "ui/kit -> @base-ui/react rejected",
  );
  assertSelfTest(
    analyzeFile("web/src/ui/primitives/foo.tsx", `import { Dialog } from "@base-ui/react/dialog";`)
      .violations.length === 0,
    "ui/primitives -> @base-ui/react allowed",
  );

  // Rule 3: Native controls
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Form.tsx",
      `export const A = () => <select><option /></select>;`,
    ).violations.some((v) => v.rule === "no-native-control"),
    "native <select> rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/ui/kit/Disclosure.tsx",
      `export const A = () => <details><summary>x</summary></details>;`,
    ).violations.some((v) => v.rule === "no-native-control"),
    "native <details> rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Picker.tsx",
      `export const A = () => <input type="month" />;`,
    ).violations.some((v) => v.rule === "no-native-control"),
    'native <input type="month"> rejected',
  );
  for (const surface of [
    "packages/result-view/src/components/Control.tsx",
    "web/src/widgets/Control.tsx",
  ]) {
    for (const [control, source] of [
      ["<select>", `<select><option /></select>`],
      ['<input type="month">', `<input type="month" />`],
      ["<details>", `<details><summary>x</summary></details>`],
    ] as const)
      assertSelfTest(
        analyzeFile(surface, `export const A = () => ${source};`).violations.some(
          (v) => v.rule === "no-native-control",
        ),
        `native ${control} rejected on a card surface (${surface})`,
      );
    assertSelfTest(
      analyzeFile(surface, `export const A = () => <input type="search" />;`).violations.length ===
        0,
      `native <input type="search"> allowed on a card surface (${surface})`,
    );
  }
  assertSelfTest(
    analyzeFile("web/src/features/demo/Input.tsx", `export const A = () => <input type="text" />;`)
      .violations.length === 0,
    'native <input type="text"> allowed',
  );

  // Rule 4: crypto.randomUUID()
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/id.ts",
      `export const id = () => crypto.randomUUID();`,
    ).violations.some((v) => v.rule === "no-crypto-random-uuid"),
    "crypto.randomUUID() in features rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/opt.ts",
      `export const id = () => window.crypto?.randomUUID?.();`,
    ).violations.some((v) => v.rule === "no-crypto-random-uuid"),
    "window.crypto?.randomUUID?.() rejected",
  );
  assertSelfTest(
    analyzeFile("web/src/lib/uuid.ts", `export const id = () => globalThis.crypto.randomUUID();`)
      .violations.length === 0,
    "crypto.randomUUID() in lib/uuid.ts allowed",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/dyn.ts",
      `export const load = () => import("@base-ui/react/dialog");`,
    ).violations.some((v) => v.rule === "no-direct-base-ui"),
    "dynamic import of @base-ui/react rejected",
  );

  // Rule 5: Bare #hex in JSX className/style
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Box.tsx",
      `export const B = () => <div className="bg-[#ff00aa]" />;`,
    ).violations.some((v) => v.rule === "no-bare-hex-color"),
    "bare hex in className rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/ui/shell/Header.tsx",
      `export const B = () => <div style={{ color: "#123456" }} />;`,
    ).violations.some((v) => v.rule === "no-bare-hex-color"),
    "bare hex in style rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Safe.tsx",
      `// #ffffff in comment\ntype Color = "#123456";\nexport const B = () => <div className="bg-trans-5" style={{ color: "var(--primary)" as Color }} />;`,
    ).violations.length === 0,
    "hex in comment/type ignored and token classes allowed",
  );

  // Rule 6: Relative server/ imports
  assertSelfTest(
    analyzeFile(
      "web/src/functions/bad.ts",
      `import { x } from "../../../server/src/runtime.ts";`,
    ).violations.some((v) => v.rule === "no-relative-server-import"),
    "relative server/ import rejected",
  );

  // Rule 7: node:* / bun:* in browser packages
  assertSelfTest(
    analyzeFile(
      "packages/result-view/src/bad.ts",
      `import { readFile } from "node:fs";`,
    ).violations.some((v) => v.rule === "no-runtime-builtin-in-browser-package"),
    "node:* in packages/result-view rejected",
  );
  assertSelfTest(
    analyzeFile(
      "packages/result-view/src/bad.ts",
      `import { Database } from "bun:sqlite";`,
    ).violations.some((v) => v.rule === "no-runtime-builtin-in-browser-package"),
    "bun:* in packages/result-view rejected",
  );

  const kernelFile = (name: string, code: string) => analyzeFile(`${KERNEL + name}.ts`, code);
  const protocol = kernelFile(
    "protocol",
    'export * from "./card.ts"; export type * from "./compiler.ts";',
  );
  const compiler = kernelFile("compiler", 'import "node:fs"');
  const leaf = kernelFile(
    "card",
    'import {type A} from "./compiler.ts";export {type B} from "./compiler.ts";',
  );
  assertSelfTest(
    !protocolViolations([protocol, leaf, compiler]).length,
    "type-only imports have no runtime edges",
  );
  for (const code of [
    'export * from "./compiler.ts"',
    'import {type A,b} from "./compiler.ts"',
    'import "fs/promises"',
    'import("node:crypto")',
    'require("node:path")',
  ]) {
    assertSelfTest(
      protocolViolations([protocol, kernelFile("card", code), compiler]).length === 1,
      code,
    );
  }
  assertSelfTest(
    detectCycles([protocol, kernelFile("card", 'import type {A} from "./protocol.ts"')]).length ===
      1,
    "kernel type cycles are forbidden",
  );
  assertSelfTest(!detectCycles([protocol, leaf, compiler]).length, "acyclic kernel");
  // Rule 8: Circular imports
  const cyclic = [
    analyzeFile("web/src/lib/a.ts", `import { b } from "./b"; export const a = b;`),
    analyzeFile("web/src/lib/b.ts", `import { a } from "./a"; export const b = a;`),
  ];
  assertSelfTest(
    detectCycles(cyclic).some((v) => v.rule === "no-circular-imports"),
    "circular import detected",
  );
  const acyclic = [
    analyzeFile("web/src/lib/a.ts", `import { b } from "./b"; export const a = b;`),
    analyzeFile("web/src/lib/b.ts", `export const b = 1;`),
  ];
  assertSelfTest(detectCycles(acyclic).length === 0, "acyclic graph passes");
}

function main(): number {
  runSelfTest();
  if (process.argv.includes("--self-test")) {
    console.log("frontend architecture guard self-test passed");
    return 0;
  }

  const { fileCount, violations } = checkRepository();
  if (violations.length > 0) {
    console.error(`frontend architecture check failed (${violations.length} violations):`);
    for (const v of violations) {
      console.error(`- ${v.file}:${v.line} [${v.rule}] ${v.message}`);
    }
    return 1;
  }

  console.log(`frontend architecture check passed (${fileCount} files checked)`);
  return 0;
}

if (import.meta.main) {
  process.exitCode = main();
}
