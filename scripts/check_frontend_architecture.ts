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
const TEST_FILE_RE = /\.(?:test|spec)\.[cm]?[jt]sx?$/;
const SOURCE_EXTENSIONS = ["ts", "tsx", "mts", "cts", "js", "jsx", "mjs", "cjs"];
const DECL_FILE_RE = /\.d\.[cm]?tsx?$/;
/** A hex color; `url(#fade)` names an SVG definition instead. */
const HEX_COLOR_RE =
  /(?<![0-9a-zA-Z_-]|url\(["']?)#(?:[0-9a-fA-F]{8}|[0-9a-fA-F]{6}|[0-9a-fA-F]{3,4})(?![0-9a-zA-Z_-])/g;

const NODE_BUILTINS = new Set<string>(
  builtinModules.flatMap((mod) => (mod.startsWith("node:") ? [mod, mod.slice(5)] : [mod])),
);

const PROTOCOL_ROUTE_FILES = new Set([
  "web/src/routes/healthz.ts",
  "web/src/routes/readyz.ts",
  "web/src/routes/mcp.ts",
  "web/src/routes/[.]well-known.$.ts",
  "web/src/routes/api.auth.$.ts",
  "web/src/routes/api.agent.$.ts",
  "web/src/routes/api.exports.$ticket.ts",
]);

type WebLayer =
  | "lib"
  | "ui/primitives"
  | "ui/kit"
  | "ui/shell"
  | "ui/barrel"
  | "functions"
  | "queries"
  | "shared"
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
  | "@pa/server/console-protocol"
  | "@pa/server/protocol"
  | "@pa/server/runtime"
  | "@pa/server/*"
  | "@base-ui/react";

const ALLOWED_TARGETS: Record<WebLayer, ReadonlySet<GuardedTarget>> = {
  lib: new Set<GuardedTarget>(["lib", "@pa/kernel/protocol", "@pa/server/console-protocol"]),
  "ui/primitives": new Set<GuardedTarget>([
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
    "@base-ui/react",
  ]),
  "ui/kit": new Set<GuardedTarget>([
    "ui/kit",
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
  ]),
  "ui/shell": new Set<GuardedTarget>([
    "ui/shell",
    "ui/kit",
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
  ]),
  "ui/barrel": new Set<GuardedTarget>([
    "ui/shell",
    "ui/kit",
    "ui/primitives",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
  ]),
  // The kernel itself comes through the server, whose errors are told by class: the console bundle
  // would bring a second copy of it.
  functions: new Set<GuardedTarget>([
    "functions",
    "lib",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
    "@pa/server/protocol",
    "@pa/server/runtime",
    "@pa/server/*",
  ]),
  queries: new Set<GuardedTarget>([
    "queries",
    "functions",
    "lib",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
  ]),
  shared: new Set<GuardedTarget>([
    "shared",
    "ui/barrel",
    "queries",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
  ]),
  features: new Set<GuardedTarget>([
    "features",
    "shared",
    "ui/barrel",
    "queries",
    "lib",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
  ]),
  routes: new Set<GuardedTarget>([
    "routes",
    "features",
    "shared",
    "ui/barrel",
    "queries",
    "lib",
    "styles",
    "@pa/result-view",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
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
    "@pa/server/console-protocol",
    "@pa/kernel",
    "@pa/server/protocol",
    "@pa/server/runtime",
    "@pa/server/*",
  ]),
  router: new Set<GuardedTarget>([
    "queries",
    "lib",
    "routes",
    "route-tree",
    "@pa/kernel/protocol",
    "@pa/server/console-protocol",
  ]),
  styles: new Set<GuardedTarget>(["styles"]),
  "route-tree": new Set<GuardedTarget>(["routes", "routes/protocol"]),
};

/** Web layers that run on the server; every other layer is loaded by the browser. */
const SERVER_LAYERS = new Set<WebLayer>(["functions", "routes/protocol", "server-entry"]);
const PRODUCT_LAYERS = new Set<WebLayer>(["shared", "features", "routes"]);
const STRICT_UI_LAYERS = new Set<WebLayer>([...PRODUCT_LAYERS, "ui/kit", "ui/shell"]);
/** Where a result card is drawn outside the console: its controls are the card's own popups. */
const CARD_SURFACE = "card surface";
const RESULT_VIEW = "packages/result-view/src/";
/** The one file of the card package that may draw a native search box, as `SearchField`. */
const CARD_CONTROL_KIT = `${RESULT_VIEW}components/control_kit.tsx`;
/**
 * Native inputs the design system replaces. `composed` ones may still be drawn by the shared
 * controls of `ui/kit`, `ui/shell` and the card's control kit; the others only by a primitive.
 */
const DESIGN_SYSTEM_INPUTS: Record<string, { console: string; card: string; composed?: true }> = {
  month: { console: "MonthPicker primitive", card: "the card's clock control" },
  date: { console: "MonthPicker primitive", card: "the card's clock control" },
  radio: { console: 'Radio primitive from "#/ui/index"', card: "CheckRow from control_kit" },
  checkbox: {
    console: 'Checkbox primitive from "#/ui/index"',
    card: "CheckRow from control_kit",
    composed: true,
  },
  search: {
    console: 'SearchInput from "#/ui/index"',
    card: "SearchField from control_kit",
    composed: true,
  },
};
/** Native elements the design system replaces, with what to use instead. */
const DESIGN_SYSTEM_ELEMENTS: Record<string, { console: string; card: string }> = {
  select: { console: 'Select primitive from "#/ui/index"', card: "a CardPopup control" },
  details: {
    console: "Sheet, Dialog, or disclosure primitive",
    card: "a disclosure button",
  },
  textarea: { console: 'Textarea primitive from "#/ui/index"', card: "a CardPopup control" },
};
/** JSX props that carry a color, as CSS or as an SVG presentation attribute. */
const COLOR_PROPS = new Set([
  "className",
  "style",
  "fill",
  "stroke",
  "stopColor",
  "floodColor",
  "lightingColor",
]);

type Violation = {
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

/** The feature a path under `web/src/features/` belongs to; null outside it. */
function featureOf(repoRelPath: string): string | null {
  const [root, src, layer, feature = ""] = repoRelPath.split("/");
  return root === "web" && src === "src" && layer === "features" ? feature : null;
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
  if (repoRelPath.startsWith("web/src/shared/") || repoRelPath === "web/src/shared") {
    return "shared";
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
  if (specifier === "@pa/server/console-protocol") return "@pa/server/console-protocol";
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

/** The name a member expression or an object pattern reads; null when only the runtime knows it. */
function memberName(node: { computed: boolean }, key: t.Node): string | null {
  if (!node.computed && key.type === "Identifier") return key.name;
  return staticStringValue(key);
}

/** Whether `node` is the global `name`, read bare or off `window`, `self` or `globalThis`. */
function readsGlobal(node: t.Node | null | undefined, name: string): boolean {
  if (!node) return false;
  if (node.type === "Identifier") return node.name === name;
  if (node.type === "TSAsExpression" || node.type === "TSNonNullExpression") {
    return readsGlobal(node.expression, name);
  }
  return (
    (node.type === "MemberExpression" || node.type === "OptionalMemberExpression") &&
    memberName(node, node.property) === name
  );
}

/** The line where `pattern` takes `member` out of the global `object`, at any depth; or null. */
function destructuredLine(
  pattern: t.Node,
  fromObject: boolean,
  object: string,
  member: string,
): number | null {
  if (pattern.type === "AssignmentPattern") {
    return destructuredLine(pattern.left, fromObject, object, member);
  }
  if (pattern.type !== "ObjectPattern") return null;
  for (const property of pattern.properties) {
    if (property.type !== "ObjectProperty") continue;
    const name = memberName(property, property.key);
    if (fromObject && name === member) return property.loc?.start.line ?? 1;
    const line = destructuredLine(property.value, name === object, object, member);
    if (line !== null) return line;
  }
  return null;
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
  if (/^\.\.?(?:\/|$)/.test(rawSpecifier)) {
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
    // TypeScript lets an import name the emitted file.
    candidateRepoPath.replace(/\.([cm]?)js(x?)$/, ".$1ts$2"),
    ...["", "/index"].flatMap((base) =>
      SOURCE_EXTENSIONS.map((extension) => `${candidateRepoPath}${base}.${extension}`),
    ),
  ];
  for (const candidate of candidates) {
    if (knownFiles.has(candidate)) return candidate;
  }
  return null;
}

function analyzeFile(file: string, code: string): ParsedFile {
  const violations: Violation[] = [];
  const specifiers: SpecifierRef[] = [];

  const isWeb = file.startsWith("web/src/");
  const isBrowserPkg = file.startsWith(RESULT_VIEW);
  const webLayer = isWeb ? classifyWebPath(file) : null;
  const strictUi = webLayer !== null && STRICT_UI_LAYERS.has(webLayer);
  const cardSurface = isBrowserPkg || webLayer === "widgets";
  const controlScope = strictUi ? webLayer : cardSurface ? CARD_SURFACE : null;
  /** Product screens and cards: every input and clipboard write goes through a shared primitive. */
  const productSurface = (webLayer !== null && PRODUCT_LAYERS.has(webLayer)) || cardSurface;
  const browserCode = isBrowserPkg || (webLayer !== null && !SERVER_LAYERS.has(webLayer));
  const closedProtocol = CLOSED_PROTOCOLS.some(({ dir, entry }) =>
    isProtocolFile(file, dir, entry),
  );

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

    // Rule 7: Zero node:* or bun:* imports in code the browser loads
    if (browserCode && isRuntimeBuiltinSpecifier(specifier)) {
      violations.push({
        file,
        line,
        rule: "no-runtime-builtin-in-browser-package",
        message: `Code the browser loads cannot import runtime builtin "${specifier}"`,
      });
    }

    if (isBrowserPkg) {
      const pkgTarget = classifyPackageTarget(specifier);
      if (pkgTarget && pkgTarget !== "@pa/kernel/protocol" && pkgTarget !== "@base-ui/react")
        violations.push({
          file,
          line,
          rule: "layer-dag",
          message: `Browser-safe package cannot import "${pkgTarget}" via "${specifier}"; only "@pa/kernel/protocol" is allowed`,
        });
    }
    const packageRoot = isWeb ? "web/src/" : isBrowserPkg ? RESULT_VIEW : null;
    if (!packageRoot) return;

    // Rule 6: Zero relative cross-package imports into server/ (or escaping the package source)
    const localPath = resolveLocalPath(file, specifier);
    if (localPath !== null) {
      if (!localPath.startsWith(packageRoot)) {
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
            : `Relative import "${specifier}" escapes ${packageRoot} (resolved to "${localPath}")`,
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
            message:
              PRODUCT_LAYERS.has(webLayer) && targetLayer.startsWith("ui/")
                ? `Import from "#/ui/index" instead of the private "${specifier}"`
                : `Layer "${webLayer}" cannot import "${targetLayer}" via "${specifier}"`,
          });
        }
        // The public UI barrel must not expose the compact vendor input beside the PA adapter.
        if (
          /^web\/src\/ui\/primitives\/magpie\/components\/ui\/cromma\/search(?:\.[jt]sx?)?$/.test(
            localPath,
          ) &&
          file !== "web/src/ui/kit/search_input.tsx" &&
          !file.includes("/magpie/components/ui/cromma/")
        ) {
          violations.push({
            file,
            line,
            rule: "no-raw-search",
            message: 'Use SearchInput from "#/ui/index", including in result cards',
          });
        }
        // Rule 10: Features know nothing of each other; what two of them need lives in web/src/shared/
        const feature = featureOf(file);
        const target = featureOf(localPath);
        if (feature !== null && target !== null && feature !== target) {
          violations.push({
            file,
            line,
            rule: "no-cross-feature-import",
            message: `Feature "${feature}" cannot import feature "${target}" via "${specifier}"; move what both need to web/src/shared/`,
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

  const guardedReads = [
    // Rule 4: Zero crypto.randomUUID in browser code except web/src/lib/uuid.ts
    {
      applies: (isWeb || isBrowserPkg) && file !== "web/src/lib/uuid.ts",
      object: "crypto",
      member: "randomUUID",
      rule: "no-crypto-random-uuid",
      message: `Direct crypto.randomUUID() is forbidden in browser code; use randomUuid() from "#/lib/uuid"`,
    },
    // Rule 9: Zero bare navigator.clipboard on product screens and cards
    {
      applies: productSurface,
      object: "navigator",
      member: "clipboard",
      rule: "no-bare-clipboard",
      message: `Bare navigator.clipboard is forbidden in "${controlScope}"; use ${isBrowserPkg ? "the host's copyText capability" : 'copyText() from "#/lib/clipboard"'}`,
    },
  ];

  // Rule 11: Every import of the guarded sources names its target, so that the rules above see it
  const recordCall = (target: t.Node | undefined, line: number): void => {
    const value = staticStringValue(target);
    if (value !== null) recordSpecifier(value, line);
    else if (browserCode || closedProtocol) {
      violations.push({
        file,
        line,
        rule: "no-opaque-import",
        message: "import() and require() take a string literal, so that the target can be checked",
      });
    }
  };
  const reportDestructuring = (pattern: t.Node, source: t.Node | null | undefined): void => {
    for (const { applies, object, member, ...violation } of guardedReads) {
      if (!applies) continue;
      const line = destructuredLine(pattern, readsGlobal(source, object), object, member);
      if (line !== null) violations.push({ file, line, ...violation });
    }
  };

  function checkControlLookup(node: t.CallExpression | t.OptionalCallExpression) {
    if (!webLayer || !PRODUCT_LAYERS.has(webLayer)) return;
    const { callee } = node;
    if (callee.type !== "MemberExpression" && callee.type !== "OptionalMemberExpression") return;
    const method = memberName(callee, callee.property);
    if (method !== "querySelector" && method !== "querySelectorAll" && method !== "closest") return;
    const selector = staticStringValue(node.arguments[0]);
    if (
      selector &&
      /\.cromma-|\[role\s*=\s*["']?combobox\b|\[data-slot\s*=\s*["']?(?:list-search|metric-reader|row-title)\b/.test(
        selector,
      )
    ) {
      violations.push({
        file,
        line: node.loc?.start.line ?? 1,
        rule: "no-control-lookup",
        message: "Address a list control through its ref instead of looking up its rendered markup",
      });
    }
  }

  traverse(ast, {
    ImportDeclaration({ node }: NodePath<t.ImportDeclaration>) {
      if (
        strictUi &&
        file !== "web/src/routes/__root.tsx" &&
        node.source.value === "@pa/result-view" &&
        node.specifiers.some(
          (s) =>
            s.type === "ImportSpecifier" &&
            s.imported.type === "Identifier" &&
            s.imported.name === "CardSearchInput",
        )
      ) {
        violations.push({
          file,
          line: node.loc?.start.line ?? 1,
          rule: "no-local-search-provider",
          message:
            "The console root supplies the result-card search field. Use the shared SearchInput.",
        });
      }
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
    TSExternalModuleReference({ node }: NodePath<t.TSExternalModuleReference>) {
      const line = node.loc?.start.line ?? 1;
      recordSpecifier(node.expression.value, line);
      if (browserCode || closedProtocol) {
        violations.push({
          file,
          line,
          rule: "no-opaque-import",
          message: `"import … = require()" is CommonJS; use an import declaration`,
        });
      }
    },
    OptionalCallExpression({ node }: NodePath<t.OptionalCallExpression>) {
      checkControlLookup(node);
    },
    CallExpression({ node }: NodePath<t.CallExpression>) {
      checkControlLookup(node);
      const { callee, arguments: args } = node;
      const line = node.loc?.start.line ?? 1;
      if (callee.type === "Import") recordCall(args[0], line);
      else if (callee.type === "Identifier" && callee.name === "require") recordCall(args[0], line);
    },
    VariableDeclarator({ node }: NodePath<t.VariableDeclarator>) {
      reportDestructuring(node.id, node.init);
    },
    AssignmentExpression({ node }: NodePath<t.AssignmentExpression>) {
      reportDestructuring(node.left, node.right);
    },
    AssignmentPattern({ node }: NodePath<t.AssignmentPattern>) {
      reportDestructuring(node.left, node.right);
    },
    JSXOpeningElement(path: NodePath<t.JSXOpeningElement>) {
      if (!controlScope) return;

      // Rule 3: Zero native controls the design system replaces, in the console and on every
      // surface a result card is drawn on
      if (path.node.name.type === "JSXIdentifier") {
        const tag = path.node.name.name;
        const line = path.node.loc?.start.line ?? 1;
        const side = cardSurface ? "card" : "console";
        if (strictUi && /^[a-z]/.test(tag)) {
          const customDialog = path.node.attributes.some((attr) => {
            if (attr.type !== "JSXAttribute" || attr.name.name !== "role") return false;
            const role = staticStringValue(
              attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value,
            );
            return role === "dialog" || role === "alertdialog";
          });
          if (tag === "dialog" || customDialog)
            violations.push({
              file,
              line,
              rule: "no-handmade-dialog",
              message:
                "Use a console Dialog or Sheet for focus, dismissal and motion. Shared overlay primitives belong in ui/primitives.",
            });
        }
        const element = DESIGN_SYSTEM_ELEMENTS[tag];
        if (element) {
          violations.push({
            file,
            line,
            rule: "no-native-control",
            message: `Native <${tag}> is forbidden in "${controlScope}"; use ${element[side]}`,
          });
        } else if (tag === "input") {
          for (const attr of path.node.attributes) {
            if (
              attr.type !== "JSXAttribute" ||
              attr.name.type !== "JSXIdentifier" ||
              attr.name.name !== "type"
            ) {
              continue;
            }
            const type = staticStringValue(
              attr.value?.type === "JSXExpressionContainer" ? attr.value.expression : attr.value,
            );
            const input = type ? DESIGN_SYSTEM_INPUTS[type] : undefined;
            if (!input || (input.composed && (!productSurface || file === CARD_CONTROL_KIT))) {
              continue;
            }
            violations.push({
              file,
              line: attr.loc?.start.line ?? line,
              rule: "no-native-control",
              message: `Native <input type="${type}"> is forbidden in "${controlScope}"; use ${input[side]}`,
            });
          }
        }
      }

      // Rule 5: Zero bare #hex color literals in JSX className, style or SVG color props
      for (const attr of path.node.attributes) {
        if (
          attr.type === "JSXAttribute" &&
          attr.name.type === "JSXIdentifier" &&
          COLOR_PROPS.has(attr.name.name)
        ) {
          collectHexLiteralsInAttr(attr.value, attr.name.name, file, violations);
        }
      }
    },
    "MemberExpression|OptionalMemberExpression"(
      path: NodePath<t.MemberExpression | t.OptionalMemberExpression>,
    ) {
      const { node } = path;
      for (const { applies, object, member, ...violation } of guardedReads) {
        if (!applies || memberName(node, node.property) !== member) continue;
        if (readsGlobal(node.object, object))
          violations.push({ file, line: node.loc?.start.line ?? 1, ...violation });
      }
    },
  });

  return { file, specifiers, violations };
}

function detectCycles(parsedSources: readonly ParsedFile[]): Violation[] {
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

/** Every module a bundler would load, tests and declarations aside. */
function isCheckedSource(name: string): boolean {
  return (
    SOURCE_EXTENSIONS.includes(name.slice(name.lastIndexOf(".") + 1)) &&
    !TEST_FILE_RE.test(name) &&
    !DECL_FILE_RE.test(name)
  );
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
    if (!isCheckedSource(name)) continue;
    const rel = toPosix(relative(REPO_ROOT, abs));
    if (rel === "web/src/routeTree.gen.ts") continue;
    results.push(rel);
  }
  return results;
}

const KERNEL = "packages/kernel/src/";
const PROTOCOL_DIR = `${KERNEL}protocol/`;
const PROTOCOL_ENTRY = `${KERNEL}protocol.ts`;
const CONSOLE_PROTOCOL_DIR = "server/src/protocol/";
/**
 * Contracts the browser loads are closed directories: their files, and an entry that re-exports
 * them, import each other and the packages named here, nothing else, not even a type.
 */
const CLOSED_PROTOCOLS = [
  { rule: "kernel-protocol-boundary", dir: PROTOCOL_DIR, entry: PROTOCOL_ENTRY, packages: ["zod"] },
  {
    rule: "console-protocol-boundary",
    dir: CONSOLE_PROTOCOL_DIR,
    entry: null,
    packages: ["zod", "@pa/kernel/protocol"],
  },
] as const;

function isProtocolFile(file: string, dir: string, entry: string | null): boolean {
  return file.startsWith(dir) || file === entry;
}

function protocolViolations(files: readonly ParsedFile[]): Violation[] {
  const known = new Set(files.map((m) => m.file));
  return CLOSED_PROTOCOLS.flatMap(({ rule, dir, entry, packages }) =>
    files
      .filter((m) => isProtocolFile(m.file, dir, entry))
      .flatMap(({ file, specifiers }) =>
        specifiers.flatMap(({ specifier, line }) => {
          const local = resolveLocalPath(file, specifier);
          const target = local && resolveToExistingSourceFile(local, known);
          if (packages.some((name) => name === specifier) || target?.startsWith(dir)) return [];
          return [
            {
              file,
              line,
              rule,
              message: `Files under ${dir} may import only each other and ${packages.join(", ")}, not "${specifier}"`,
            },
          ];
        }),
      ),
  );
}
/**
 * The MCP App ships as one file holding everything its imports reach, so a widget may not reach the
 * console protocol through a layer that is itself allowed to import it.
 */
function widgetReachViolations(files: readonly ParsedFile[]): Violation[] {
  const byFile = new Map(files.map((entry) => [entry.file, entry]));
  const known = new Set(byFile.keys());
  return files
    .filter(({ file }) => classifyWebPath(file) === "widgets")
    .flatMap(({ file }) => {
      const violations: Violation[] = [];
      // Iterating a Set also visits what is added on the way.
      const reached = new Set([file]);
      for (const at of reached)
        for (const { specifier, line, typeOnly } of byFile.get(at)!.specifiers) {
          if (typeOnly) continue;
          const local = resolveLocalPath(at, specifier);
          const target = local && resolveToExistingSourceFile(local, known);
          if (target) reached.add(target);
          else if (at !== file && specifier === "@pa/server/console-protocol")
            violations.push({
              file: at,
              line,
              rule: "widget-reach",
              message: `Widget "${file}" reaches "${specifier}" through this file`,
            });
        }
      return violations;
    });
}

function checkRepository(): { fileCount: number; violations: Violation[] } {
  const scanRoots = [
    resolve(REPO_ROOT, "web/src"),
    resolve(REPO_ROOT, "packages/result-view/src"),
    resolve(REPO_ROOT, KERNEL),
    resolve(REPO_ROOT, CONSOLE_PROTOCOL_DIR),
  ];

  const files = scanRoots.flatMap((dir) => walkSourceFiles(dir));
  const parsedSources: ParsedFile[] = [];
  const violations: Violation[] = [];

  for (const file of files) {
    const code = readFileSync(resolve(REPO_ROOT, file), "utf8");
    const parsed = analyzeFile(file, code);
    violations.push(...parsed.violations);
    parsedSources.push(parsed);
  }

  violations.push(
    ...detectCycles(parsedSources),
    ...protocolViolations(parsedSources),
    ...widgetReachViolations(parsedSources),
  );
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
  const flags = (file: string, code: string, rule: string) =>
    analyzeFile(file, code).violations.some((v) => v.rule === rule);
  const clean = (file: string, code: string) => analyzeFile(file, code).violations.length === 0;

  const screen = "web/src/features/demo/Page.tsx";
  const adapter = "web/src/ui/primitives/filter.tsx";
  const vendor = `import { Select } from "#/ui/primitives/magpie/components/ui/cromma/select";`;
  assertSelfTest(
    flags(screen, vendor, "layer-dag") &&
      flags(
        "web/src/shared/Panel.tsx",
        'import { Button } from "#/ui/primitives/button";',
        "layer-dag",
      ) &&
      flags(
        "web/src/routes/example.tsx",
        'import { SearchInput } from "../ui/kit/search_input";',
        "layer-dag",
      ),
    "screens use the UI entry point",
  );
  assertSelfTest(
    clean(adapter, vendor) && clean(screen, `import { Button } from "#/ui/index";`),
    "UI adapters can use vendor sources",
  );
  for (const code of [
    `row.querySelector('[role="combobox"]')`,
    `box?.querySelector?.("[data-slot=list-search] input")`,
    `node.closest(".cromma-trigger")`,
  ]) {
    assertSelfTest(flags(screen, code, "no-control-lookup"), "product code uses the control's ref");
    assertSelfTest(clean(adapter, code), "UI adapter can inspect its own controls");
  }
  assertSelfTest(
    clean(screen, `prose.querySelectorAll("h1, h2")`),
    "local content navigation is allowed",
  );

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
    analyzeFile("web/src/lib/helper.ts", `import type { ClockSpec } from "@pa/kernel/protocol";`)
      .violations.length === 0,
    "lib -> @pa/kernel/protocol allowed",
  );
  const consoleContract = `import type { AgentEvent } from "@pa/server/console-protocol";`;
  for (const file of [
    "web/src/lib/helper.ts",
    "web/src/ui/primitives/field.tsx",
    "web/src/ui/kit/org_tree.tsx",
    "web/src/ui/shell/Header.tsx",
    "web/src/ui/index.ts",
    "web/src/functions/admin.ts",
    "web/src/queries/admin.ts",
    "web/src/shared/labels.ts",
    "web/src/features/demo/Page.tsx",
    "web/src/routes/login.tsx",
    "web/src/router.tsx",
    "web/src/start.ts",
  ])
    assertSelfTest(
      analyzeFile(file, consoleContract).violations.length === 0,
      `console layer -> @pa/server/console-protocol allowed (${file})`,
    );
  for (const file of ["web/src/widgets/card.tsx", "packages/result-view/src/card.tsx"])
    assertSelfTest(
      analyzeFile(file, consoleContract).violations.some((v) => v.rule === "layer-dag"),
      `card surface -> @pa/server/console-protocol rejected (${file})`,
    );
  const reach = (importKind: string) =>
    widgetReachViolations([
      analyzeFile("web/src/widgets/card.tsx", `import { a } from "#/lib/a";`),
      analyzeFile("web/src/lib/a.ts", `import { b } from "./b"; export const a = b;`),
      analyzeFile(
        "web/src/lib/b.ts",
        `${importKind} { AgentEvent } from "@pa/server/console-protocol"; export const b = 1;`,
      ),
      analyzeFile("web/src/lib/unused.ts", `import { x } from "@pa/server/console-protocol";`),
    ]);
  assertSelfTest(
    reach("import").length === 1 && reach("import")[0]!.file === "web/src/lib/b.ts",
    "widget reaching the console protocol through lib rejected",
  );
  assertSelfTest(
    reach("import type").length === 0,
    "types a widget's helpers name are not shipped with it",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Page.tsx",
      `import { x } from "@pa/server/console-protocol/accounts";`,
    ).violations.some((v) => v.rule === "layer-dag"),
    "console protocol subpath rejected",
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
      "web/src/functions/demo.ts",
      `import { KernelError } from "@pa/kernel";`,
    ).violations.some((v) => v.rule === "layer-dag"),
    "functions -> @pa/kernel root rejected",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/lib/kernel.ts",
      `import { compileGraph } from "@pa/kernel/compiler";`,
    ).violations.some((v) => v.rule === "layer-dag"),
    "lib -> non-protocol @pa/kernel subpath rejected",
  );

  // Rule 1: the shared layer sits below features and routes, above queries and the design system
  for (const target of ["#/shared/drift", "#/queries", "#/ui/index", "#/lib/cn", "@pa/result-view"])
    assertSelfTest(
      clean("web/src/shared/Panel.tsx", `import { x } from "${target}";`),
      `shared -> ${target} allowed`,
    );
  for (const target of ["#/features/explore", "../features/explore/model", "#/routes/login"])
    for (const code of [`import { x } from "${target}";`, `import type { X } from "${target}";`])
      assertSelfTest(
        flags("web/src/shared/Panel.tsx", code, "layer-dag"),
        `shared -> ${target} rejected (${code})`,
      );
  assertSelfTest(
    flags("web/src/shared/api.ts", `import { x } from "#/functions/boards";`, "layer-dag"),
    "shared -> functions rejected",
  );
  for (const file of ["web/src/features/demo/Page.tsx", "web/src/routes/login.tsx"])
    assertSelfTest(
      clean(file, `import { x } from "#/shared/labels";`),
      `${file} -> shared allowed`,
    );
  for (const file of ["web/src/ui/kit/a.tsx", "web/src/queries/a.ts", "web/src/lib/a.ts"])
    assertSelfTest(
      flags(file, `import { x } from "#/shared/labels";`, "layer-dag"),
      `${file} -> shared rejected`,
    );

  // Rule 10: Features import each other only through web/src/shared/
  for (const code of [
    `import { x } from "#/features/boards";`,
    `import { x } from "#/features/boards/board_model";`,
    `import type { X } from "../boards/board_model";`,
    `export * from "../boards";`,
    `export const load = () => import("../boards/BoardPage");`,
    `export const x = require("../boards");`,
    `export type X = import("../boards").X;`,
    `import { x } from "..";`,
  ])
    assertSelfTest(
      flags("web/src/features/explore/Page.tsx", code, "no-cross-feature-import"),
      `cross-feature import rejected: ${code}`,
    );
  for (const specifier of [
    "./chart",
    "..",
    "../explore_model",
    "../../explore/explore_model",
    "#/features/explore/explore_model",
  ])
    assertSelfTest(
      clean("web/src/features/explore/cards/Page.tsx", `import { x } from "${specifier}";`),
      `import within one feature allowed: ${specifier}`,
    );
  assertSelfTest(
    clean("web/src/routes/_app/units.tsx", `import { UnitsPage } from "#/features/units";`),
    "routes -> any feature allowed",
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

  const rawSearch = 'export {SearchInput} from "./cromma/search";';
  assertSelfTest(
    flags("web/src/ui/primitives/magpie/components/ui/index.ts", rawSearch, "no-raw-search"),
    "do not re-export raw search",
  );
  const customSearch = 'import {CardSearchInput as Local} from "@pa/result-view";';
  assertSelfTest(
    flags(screen, customSearch, "no-local-search-provider") &&
      clean("web/src/routes/__root.tsx", customSearch),
    "console owns card search",
  );
  for (const tag of ["<dialog />", '<div role="dialog"/>', '<section role={"alertdialog"}/>']) {
    assertSelfTest(
      flags(screen, `const panel=${tag}`, "no-handmade-dialog") &&
        clean(adapter, `const panel=${tag}`),
      "overlays are primitives",
    );
  }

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
  }
  for (const surface of [
    "web/src/features/demo/Form.tsx",
    "web/src/widgets/Control.tsx",
    "packages/result-view/src/components/Control.tsx",
  ])
    for (const type of ["checkbox", "search"])
      assertSelfTest(
        analyzeFile(surface, `export const A = () => <input type="${type}" />;`).violations.some(
          (v) => v.rule === "no-native-control",
        ),
        `native <input type="${type}"> rejected on a product surface (${surface})`,
      );
  for (const primitive of [CARD_CONTROL_KIT, "web/src/ui/kit/org_tree.tsx"])
    assertSelfTest(
      analyzeFile(primitive, `export const A = () => <input type="search" />;`).violations
        .length === 0,
      `native <input type="search"> allowed inside a shared control (${primitive})`,
    );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Form.tsx",
      `import { Checkbox, Input } from "#/ui/index";\nexport const A = () => <><Checkbox /><Input type="search" /></>;`,
    ).violations.length === 0,
    "design-system Checkbox and Input allowed",
  );
  assertSelfTest(
    analyzeFile("web/src/features/demo/Input.tsx", `export const A = () => <input type="text" />;`)
      .violations.length === 0,
    'native <input type="text"> allowed',
  );

  for (const surface of [
    "web/src/features/demo/Form.tsx",
    "web/src/shared/Form.tsx",
    "web/src/ui/kit/Form.tsx",
    "web/src/ui/shell/Form.tsx",
    "web/src/widgets/Form.tsx",
    CARD_CONTROL_KIT,
  ])
    for (const control of [
      `<input type="radio" />`,
      `<input type="date" />`,
      `<input type={"radio"} />`,
      "<textarea />",
    ])
      assertSelfTest(
        flags(surface, `export const A = () => ${control};`, "no-native-control"),
        `native ${control} rejected (${surface})`,
      );
  for (const control of [`<input type="radio" />`, `<input type="date" />`, "<textarea />"])
    assertSelfTest(
      clean("web/src/ui/primitives/control.tsx", `export const A = () => ${control};`),
      `native ${control} allowed inside a primitive`,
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

  for (const code of [
    `export const { randomUUID } = crypto;`,
    `export const { randomUUID: id } = globalThis.crypto;`,
    `const { crypto: { randomUUID } } = window;`,
    `let randomUUID; ({ randomUUID } = crypto);`,
    `export const id = ({ randomUUID } = crypto) => randomUUID();`,
    `export const id = crypto["randomUUID"];`,
  ]) {
    assertSelfTest(
      flags("web/src/features/demo/id.ts", code, "no-crypto-random-uuid"),
      `destructured crypto.randomUUID rejected: ${code}`,
    );
    assertSelfTest(clean("web/src/lib/uuid.ts", code), `allowed in lib/uuid.ts: ${code}`);
  }
  assertSelfTest(
    clean(
      "web/src/features/demo/id.ts",
      `const { subtle } = crypto; export const { randomUUID } = helpers;`,
    ),
    "other members of crypto, and other objects, allowed",
  );

  // Rule 9: Bare navigator.clipboard
  for (const surface of [
    "web/src/features/demo/Copy.tsx",
    "web/src/widgets/copy.ts",
    "packages/result-view/src/components/Copy.tsx",
  ])
    for (const code of [
      `export const copy = (t: string) => navigator.clipboard.writeText(t);`,
      `export const copy = (t: string) => window.navigator?.clipboard?.writeText(t);`,
      `export const clipboard = navigator["clipboard"];`,
      `const { clipboard } = navigator;`,
      `const { clipboard: board } = window.navigator;`,
      `const { navigator: { clipboard } } = window;`,
      `export const copy = ({ clipboard } = navigator) => clipboard;`,
    ])
      assertSelfTest(
        analyzeFile(surface, code).violations.some((v) => v.rule === "no-bare-clipboard"),
        `bare navigator.clipboard rejected (${surface}: ${code})`,
      );
  assertSelfTest(
    analyzeFile(
      "web/src/lib/clipboard.ts",
      `export const copy = (t: string) => navigator.clipboard.writeText(t);`,
    ).violations.length === 0,
    "navigator.clipboard allowed inside lib/clipboard.ts",
  );
  assertSelfTest(
    analyzeFile(
      "web/src/features/demo/Copy.tsx",
      `import { copyText } from "#/lib/clipboard";\nexport const copy = (t: string) => copyText(t);`,
    ).violations.length === 0,
    "copyText() from lib/clipboard allowed",
  );
  assertSelfTest(
    clean(
      "web/src/features/demo/Copy.tsx",
      `const { userAgent } = navigator; export const { clipboard } = props;`,
    ),
    "other members of navigator, and other objects, allowed",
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

  for (const surface of [
    "web/src/widgets/Chart.tsx",
    "web/src/shared/Chart.tsx",
    "web/src/features/demo/Chart.tsx",
    "packages/result-view/src/components/Chart.tsx",
  ]) {
    for (const prop of ["className", "fill", "stroke", "stopColor"])
      assertSelfTest(
        flags(surface, `export const B = () => <stop ${prop}="#12ab34" />;`, "no-bare-hex-color"),
        `bare hex in ${prop} rejected (${surface})`,
      );
    assertSelfTest(
      flags(
        surface,
        `export const B = (p: { on: boolean }) => <path fill={p.on ? "#fff" : "none"} />;`,
        "no-bare-hex-color",
      ),
      `bare hex in a fill expression rejected (${surface})`,
    );
    assertSelfTest(
      clean(
        surface,
        `export const B = () => <path fill="url(#fade)" id="#abc" stroke="currentColor" />;`,
      ),
      `paint server references and tokens allowed (${surface})`,
    );
  }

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

  for (const file of [
    "web/src/lib/a.ts",
    "web/src/shared/a.ts",
    "web/src/ui/index.ts",
    "web/src/ui/primitives/a.tsx",
    "web/src/ui/kit/a.tsx",
    "web/src/ui/shell/a.tsx",
    "web/src/queries/a.ts",
    "web/src/features/demo/a.ts",
    "web/src/routes/login.tsx",
    "web/src/widgets/a.tsx",
    "web/src/router.tsx",
  ])
    for (const builtin of ["node:crypto", "fs/promises", "bun:sqlite", "bun"])
      assertSelfTest(
        flags(file, `import "${builtin}";`, "no-runtime-builtin-in-browser-package"),
        `${builtin} rejected in ${file}`,
      );
  for (const file of [
    "web/src/functions/a.ts",
    "web/src/routes/mcp.ts",
    "web/src/server.ts",
    "web/src/start.ts",
  ])
    assertSelfTest(clean(file, `import "node:crypto";`), `node:crypto allowed in ${file}`);

  // Rule 11: Imports whose target cannot be read
  const opaque = [
    "export const load = (name: string) => import(name);",
    'export const load = (name: string) => import("./" + name);',
    "export const load = (name: string) => require(name);",
    'import fs = require("fs");',
  ];
  for (const file of [
    "packages/kernel/src/protocol.ts",
    "packages/kernel/src/protocol/a.ts",
    "server/src/protocol/a.ts",
    "packages/result-view/src/a.ts",
    "web/src/lib/a.ts",
    "web/src/shared/a.ts",
    "web/src/features/demo/a.ts",
    "web/src/widgets/a.ts",
  ])
    for (const code of opaque)
      assertSelfTest(flags(file, code, "no-opaque-import"), `${file} rejects ${code}`);
  for (const code of opaque)
    for (const file of ["packages/kernel/src/engine/a.ts", "web/src/functions/a.ts"])
      assertSelfTest(clean(file, code), `${file} accepts ${code}`);
  assertSelfTest(
    clean("web/src/features/demo/a.ts", "export const load = () => import(`./chart`);"),
    "import() of a literal allowed",
  );
  assertSelfTest(
    flags("web/src/functions/a.ts", 'import x = require("../features/demo");', "layer-dag"),
    "import = require() is held to the layer DAG",
  );

  // Every module format is scanned; tests and declarations are not
  for (const extension of SOURCE_EXTENSIONS)
    assertSelfTest(
      isCheckedSource(`module.${extension}`) && !isCheckedSource(`module.test.${extension}`),
      `*.${extension} scanned, its tests skipped`,
    );
  for (const name of ["types.d.ts", "types.d.mts", "types.d.cts", "app.css", "data.json", "README"])
    assertSelfTest(!isCheckedSource(name), `${name} skipped`);
  for (const [specifier, target] of [
    ["./b.js", "web/src/lib/b.ts"],
    ["./b.mjs", "web/src/lib/b.mts"],
    ["./b.jsx", "web/src/lib/b.tsx"],
    ["./b", "web/src/lib/b.cjs"],
    ["./b", "web/src/lib/b/index.mjs"],
  ] as const)
    assertSelfTest(
      resolveToExistingSourceFile(
        resolveLocalPath("web/src/lib/a.ts", specifier)!,
        new Set([target]),
      ) === target,
      `"${specifier}" resolves to ${target}`,
    );

  // Every frontend rule also holds inside packages/result-view/src/
  const cardFile = (code: string) =>
    analyzeFile("packages/result-view/src/components/Card.tsx", code).violations;
  for (const [rule, code] of [
    ["layer-dag", `import { executeUnit } from "@pa/kernel";`],
    ["layer-dag", `import { compileGraph } from "@pa/kernel/compiler";`],
    ["layer-dag", `import { runtime } from "@pa/server/runtime";`],
    ["no-relative-server-import", `import { x } from "../../../../server/src/runtime.ts";`],
    ["no-cross-package-relative-import", `import { cn } from "../../../../web/src/lib/cn.ts";`],
    ["no-bare-hex-color", `export const B = () => <div className="bg-[#ff00aa]" />;`],
    ["no-crypto-random-uuid", `export const id = () => crypto.randomUUID();`],
  ] as const)
    assertSelfTest(
      cardFile(code).some((v) => v.rule === rule),
      `packages/result-view: ${rule} (${code})`,
    );
  assertSelfTest(
    cardFile(
      `import type { CrystalBoxPayload } from "@pa/kernel/protocol";\nimport { pill } from "./control_kit.tsx";`,
    ).length === 0,
    "packages/result-view -> @pa/kernel/protocol and own files allowed",
  );
  assertSelfTest(
    detectCycles([
      analyzeFile(
        "packages/result-view/src/a.ts",
        `import { b } from "./b.ts"; export const a = b;`,
      ),
      analyzeFile(
        "packages/result-view/src/b.ts",
        `import type { a } from "./a.ts"; export const b = 1;`,
      ),
    ]).some((v) => v.rule === "no-circular-imports"),
    "circular import inside packages/result-view detected",
  );

  // Kernel protocol: a closed directory
  const kernelFile = (name: string, code: string) => analyzeFile(`${KERNEL + name}.ts`, code);
  const entry = kernelFile(
    "protocol",
    'import { z } from "zod"; export * from "./protocol/card.ts";',
  );
  const card = kernelFile(
    "protocol/card",
    'import { z } from "zod"; import { a } from "./clock.ts";',
  );
  const clock = kernelFile("protocol/clock", "export const a = 1;");
  const engine = kernelFile(
    "engine/ir",
    'import "node:fs"; import { a } from "../protocol/clock.ts";',
  );
  assertSelfTest(
    !protocolViolations([entry, card, clock, engine]).length,
    "protocol files import each other and zod; the engine may import the protocol",
  );
  for (const code of [
    'import { b } from "../engine/ir.ts"',
    'import type { B } from "../engine/ir.ts"',
    'export type * from "../engine/ir.ts"',
    'import "node:fs"',
    'import("node:crypto")',
    'require("node:path")',
    'import { DuckDBInstance } from "@duckdb/node-api"',
    'import { c } from "./missing.ts"',
    'import { d } from "@pa/kernel"',
  ])
    assertSelfTest(
      protocolViolations([entry, kernelFile("protocol/card", code), clock, engine]).length === 1,
      `protocol file rejected: ${code}`,
    );
  for (const code of ['export * from "./engine/ir.ts"', 'export type * from "./engine/ir.ts"'])
    assertSelfTest(
      protocolViolations([kernelFile("protocol", code), card, clock, engine]).length === 1,
      `protocol entry rejected: ${code}`,
    );
  assertSelfTest(
    detectCycles([entry, kernelFile("protocol/card", 'import type {A} from "../protocol.ts"')])
      .length === 1,
    "kernel type cycles are forbidden",
  );
  assertSelfTest(!detectCycles([entry, card, clock, engine]).length, "acyclic kernel");

  // Console protocol: closed over itself, zod and the kernel protocol
  const serverFile = (name: string, code: string) => analyzeFile(`server/src/${name}.ts`, code);
  const consoleEntry = serverFile("protocol/index", 'export * from "./agent.ts";');
  const agent = serverFile(
    "protocol/agent",
    'import { z } from "zod"; import type { ClockSpec } from "@pa/kernel/protocol"; import { b } from "./boards.ts";',
  );
  const boards = serverFile("protocol/boards", "export const b = 1;");
  const service = serverFile(
    "kernel/boards",
    'import "node:fs"; import { b } from "../protocol/boards.ts";',
  );
  assertSelfTest(
    !protocolViolations([consoleEntry, agent, boards, service]).length,
    "console protocol files import each other, zod and @pa/kernel/protocol",
  );
  for (const code of [
    'import "node:fs"',
    'import("crypto")',
    'import { Database } from "bun:sqlite"',
    'import { typeCheck } from "@pa/kernel"',
    'import type { AnalysisUnit } from "@pa/kernel"',
    'import { betterAuth } from "better-auth"',
    'import { s } from "../kernel/boards.ts"',
    'export type * from "../kernel/boards.ts"',
    'import { r } from "@pa/server/runtime"',
    'import { m } from "./missing.ts"',
  ])
    assertSelfTest(
      protocolViolations([consoleEntry, serverFile("protocol/agent", code), boards, service])
        .length === 1,
      `console protocol file rejected: ${code}`,
    );
  assertSelfTest(
    detectCycles([consoleEntry, serverFile("protocol/agent", 'import type {A} from "./index.ts"')])
      .length === 1,
    "console protocol type cycles are forbidden",
  );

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
