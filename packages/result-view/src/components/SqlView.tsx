import type { MetricSql, SqlBlock } from "@pa/kernel/protocol";
import type { ReactNode } from "react";
import { CodeStep } from "./CodeStep.tsx";
import { hanging, type OpenMetric, definitionBox } from "./YamlText.tsx";

const keyword =
  /^(?:WITH|SELECT|FROM|WHERE|AND|OR|AS|INNER|FULL|OUTER|LEFT|JOIN|ON|IS|NOT|EXISTS|DISTINCT|BETWEEN|IN|LIKE|CASE|WHEN|THEN|ELSE|END|GROUP|BY|HAVING|ORDER|ASC|DESC|NULLS|FIRST|LAST|UNION|ALL|OVER|PARTITION|ROWS|UNBOUNDED|PRECEDING|FOLLOWING|CURRENT|ROW|LIMIT|FETCH|ONLY|INTERVAL|DATE|TIMESTAMP|DOUBLE|BIGINT|VARCHAR|CAST|EXTRACT|NULL|TRUE|FALSE|WITHIN)$/i;
const tokens =
  /--[^\n\r]*|'(?:''|[^'])*'|"(?:""|[^"])*"|:[a-z_]\w*|[a-z_]\w*|\d+(?:\.\d+)?|\s+|./gi;

function color(value: string) {
  if (value.startsWith("--")) return "text-secondary";
  if (value.startsWith("'")) return "text-positive";
  if (value.startsWith('"')) return "text-primary";
  if (value.startsWith(":")) return "font-medium text-yellow-strong";
  if (keyword.test(value)) return "font-medium text-highlight";
  if (/^\d/.test(value)) return "text-secondary";
}

/** Tokenize before breaking lines so a newline or a comment marker inside a literal stays data. */
function SqlLines({
  block,
  onOpenMetric,
  last,
}: {
  block: SqlBlock;
  onOpenMetric?: OpenMetric;
  last: boolean;
}) {
  const { text, metric } = block;
  const lines: ReactNode[][] = [[]];
  let link = metric;
  for (const match of text.matchAll(tokens)) {
    const value = match[0];
    const style = color(value);
    for (const [i, part] of value.split("\n").entries()) {
      if (i) lines.push([]);
      if (!part) continue;
      const prefix = link && /^-- [^ ]+ · /.exec(part)?.[0];
      if (link && prefix && onOpenMetric) {
        const target = link;
        link = undefined;
        lines.at(-1)!.push(
          <span key={`call-${match.index}`} className="text-secondary">
            {prefix}
          </span>,
          <button
            type="button"
            key={match.index}
            className="cursor-pointer rounded-xs text-left text-interactive-strong underline decoration-dotted decoration-trans-25 underline-offset-4 hover:text-primary hover:decoration-current pa-focus"
            onClick={() => onOpenMetric(target)}
          >
            {part.slice(prefix.length)}
          </button>,
        );
        continue;
      }
      lines.at(-1)!.push(
        style ? (
          <span key={match.index} className={style}>
            {part}
          </span>
        ) : (
          part
        ),
      );
    }
  }
  const raw = text.split("\n");
  return lines.map((line, i) => (
    <span
      // biome-ignore lint/suspicious/noArrayIndexKey: SQL 原文可有多行相同
      key={i}
      className="block"
      style={hanging({ indent: Math.max(0, raw[i]!.search(/\S/)) })}
    >
      {line}
      {!last || i + 1 < lines.length ? "\n" : null}
    </span>
  ));
}

export function SqlView({
  sql,
  at,
  changed,
  onOpenMetric,
}: {
  sql: MetricSql;
  at?: { step: string };
  changed?: ReadonlySet<string>;
  onOpenMetric?: OpenMetric;
}) {
  const steps = sql.blocks.map((b) => b.sites?.map((site) => site.via?.[0] ?? site.step) ?? []);
  const matches = steps.map((ids) => !!at && ids.includes(at.step));
  const first = matches.indexOf(true);
  return (
    <pre data-sql className={definitionBox}>
      {sql.blocks.map((block, i) => {
        const ids = steps[i]!;
        return (
          <CodeStep
            // biome-ignore lint/suspicious/noArrayIndexKey: 同一个调用可以展开为多个步骤
            key={i}
            step={ids[0] ?? ""}
            marked={ids.some((id) => changed?.has(id))}
            focus={first === i}
            sent={matches[i] ? at : undefined}
          >
            <SqlLines
              block={block}
              onOpenMetric={onOpenMetric}
              last={i === sql.blocks.length - 1}
            />
          </CodeStep>
        );
      })}
    </pre>
  );
}
