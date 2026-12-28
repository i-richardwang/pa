import type { CSSProperties } from "react";
import type { CardHost } from "../card_host.ts";
import { type SignedLine, toYaml, type YamlLine, yamlLines } from "../compiler/recipe_yaml.ts";
import { CopyButton } from "./CopyButton.tsx";

export type OpenMetric = (ref: { id: string; version: string; title?: string }) => void;

const SIDE = {
  "+": { side: "after", surface: "bg-positive/10", sign: "text-positive" },
  "−": { side: "before", surface: "bg-negative-surface", sign: "text-negative" },
} as const;

/** One side of a change; the sign says which one to readers who see no color. */
export const Sign = ({ sign }: { sign: "+" | "−" }) => (
  <span className={`w-2 shrink-0 ${SIDE[sign].sign}`}>{sign}</span>
);

/** Where a line broken for width goes on: under its own text, not at the margin. */
export const hanging = ({ indent }: Pick<YamlLine, "indent">): CSSProperties => ({
  paddingLeft: `${indent + 2}ch`,
  textIndent: `-${indent + 2}ch`,
});

const KEYED = /^(\s*(?:- )*)([^\s"'#:[{][^:]*:)(?= |$)(.*)$/;

/** The text of one line, its key set apart from what it holds. */
function LineText({ text, onOpen }: { text: string; onOpen?: () => void }) {
  const [, lead, key, value = ""] = KEYED.exec(text) ?? [];
  if (key === undefined) return text;
  return (
    <>
      {lead}
      <span className="text-secondary">{key}</span>
      {onOpen ? (
        <>
          {" "}
          <button
            type="button"
            className="cursor-pointer break-all rounded-xs text-left text-interactive-strong underline-offset-4 hover:underline pa-focus"
            onClick={onOpen}
          >
            {value.trimStart()}
          </button>
        </>
      ) : (
        value
      )}
    </>
  );
}

/** Lines of a definition exactly as its text has them, so that what is selected is the text. */
export function YamlLines({
  lines,
  metric,
  onOpenMetric,
}: {
  lines: readonly YamlLine[];
  /** The metric the lines call, whose `unit_id` leads to it. */
  metric?: { id: string; version: string };
  onOpenMetric?: OpenMetric;
}) {
  const called = metric && `unit_id: ${metric.id}`;
  return lines.map((line, i) => (
    <span
      // biome-ignore lint/suspicious/noArrayIndexKey: 行序就是定义里的次序，内容可能重复
      key={i}
      className="block"
      style={hanging(line)}
    >
      <LineText
        text={line.text}
        onOpen={
          metric && onOpenMetric && line.text.trimStart() === called
            ? () => onOpenMetric(metric)
            : undefined
        }
      />
      {"\n"}
    </span>
  ));
}

/** What an edit takes out of a definition and what it puts in, each with its sign. */
export const YamlDiff = ({ lines }: { lines: readonly SignedLine[] }) => (
  <div className="whitespace-pre-wrap break-words font-mono">
    {lines.map((line, i) => (
      <p
        // biome-ignore lint/suspicious/noArrayIndexKey: 行序就是定义里的次序，内容可能重复
        key={i}
        data-side={line.sign && SIDE[line.sign].side}
        className={`flex gap-x-2 px-1.5 ${line.sign ? `rounded-xs ${SIDE[line.sign].surface}` : ""}`}
      >
        {line.sign ? <Sign sign={line.sign} /> : <span className="w-2 shrink-0" />}
        <span className="min-w-0 flex-1" style={hanging(line)}>
          <LineText text={line.text} />
        </span>
      </p>
    ))}
  </div>
);

/** Preserve code indentation. Only the code scrolls, keeping format and copy in reach. */
export const definitionBox =
  "m-0 max-w-full overflow-x-auto overscroll-x-contain whitespace-pre rounded-xl p-3 font-mono text-2xs text-primary leading-5 [&>[data-step]]:w-max [&>[data-step]]:min-w-full";

export const yamlBox =
  "m-0 whitespace-pre-wrap break-words rounded-lg bg-surface-secondary p-3 font-mono text-2xs text-primary leading-5";

const CopyDefinition = ({ value, copyText }: { value: unknown; copyText?: CardHost["copyText"] }) =>
  copyText && <CopyButton name="定义" text={() => toYaml(value)} copyText={copyText} />;

/** Any definition as text. */
export function YamlText({ value, copyText }: { value: unknown; copyText?: CardHost["copyText"] }) {
  return (
    <div className="space-y-2">
      <pre className={yamlBox}>
        <YamlLines lines={yamlLines(value)} />
      </pre>
      <CopyDefinition value={value} copyText={copyText} />
    </div>
  );
}
