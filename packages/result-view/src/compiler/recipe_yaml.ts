import type { CanonicalHybridStep, CanonicalHybridUnit, DefinitionDiff } from "@pa/kernel/protocol";
import { Document, isScalar, visit } from "yaml";

/** A definition as its author would write it; parsed back, it is the same object. */
export function toYaml(value: unknown): string {
  const doc = new Document(value, { aliasDuplicateObjects: false });
  visit(doc, {
    Seq: (_, seq) => {
      if (seq.items.every(isScalar)) seq.flow = true;
    },
  });
  return doc.toString({ lineWidth: 0, flowCollectionPadding: false });
}

/** One line of the text `toYaml` gives, without its line break. */
export interface YamlLine {
  text: string;
  /** Columns before the line's first character. */
  indent: number;
}

export const yamlLines = (value: unknown): YamlLine[] =>
  toYaml(value)
    .replace(/\n$/, "")
    .split("\n")
    .map((text) => ({ text, indent: text.search(/\S|$/) }));

/** Lines that belong together: those of one step, or what stands before or after all of them. */
export interface YamlBlock {
  step?: CanonicalHybridStep;
  lines: YamlLine[];
}

/** The text of a recipe, cut at its steps. */
export function recipeBlocks(recipe: CanonicalHybridUnit): YamlBlock[] {
  const blocks: YamlBlock[] = [{ lines: [] }];
  const steps = recipe.steps.values();
  let within = false;
  for (const line of yamlLines(recipe)) {
    if (line.indent === 0 && line.text) {
      if (within) blocks.push({ lines: [] });
      within = line.text === "steps:";
    } else if (within && line.indent === 2) {
      blocks.push({ step: steps.next().value, lines: [] });
    }
    blocks.at(-1)!.lines.push(line);
  }
  return blocks;
}

export type SignedLine = YamlLine & { sign?: "+" | "−" };

/**
 * What it takes to turn `before` into `after`: lines taken out, lines put in, and of those that stay
 * only the ones a changed line stands under. A side that has nothing there is left out.
 */
export function diffYaml(before: unknown, after: unknown): SignedLine[] {
  const [was, is] = [before, after].map((side) => (side === undefined ? [] : yamlLines(side)));
  return changedLines(was!, is!);
}

function changedLines(before: readonly YamlLine[], after: readonly YamlLine[]): SignedLine[] {
  const common = Array.from({ length: before.length + 1 }, () =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i = before.length - 1; i >= 0; i--)
    for (let j = after.length - 1; j >= 0; j--)
      common[i]![j] =
        before[i]!.text === after[j]!.text
          ? common[i + 1]![j + 1]! + 1
          : Math.max(common[i + 1]![j]!, common[i]![j + 1]!);
  const merged: SignedLine[] = [];
  let [i, j] = [0, 0];
  while (i < before.length || j < after.length) {
    const [a, b] = [before[i], after[j]];
    if (a && a.text === b?.text) {
      merged.push(a);
      [i, j] = [i + 1, j + 1];
    } else if (a && (!b || common[i + 1]![j]! >= common[i]![j + 1]!)) {
      merged.push({ ...a, sign: "−" });
      i++;
    } else {
      merged.push({ ...b!, sign: "+" });
      j++;
    }
  }
  const above: SignedLine[] = [];
  const kept = new Set<SignedLine>();
  for (const line of merged) {
    while (above.length && above.at(-1)!.indent >= line.indent) above.pop();
    above.push(line);
    if (line.sign) for (const held of above) kept.add(held);
  }
  return merged.filter((line) => kept.has(line));
}

/** Steps of the edited recipe that no longer read as the base has them. */
export const changedSteps = ({ steps, pins }: DefinitionDiff): ReadonlySet<string> =>
  new Set([
    ...steps.flatMap(({ site, after }) => site.via?.[0] ?? after?.id ?? []),
    ...pins.map(({ step_id }) => step_id),
  ]);

/** Keys of the figures and measures that go by the name they had, though they changed. */
export const keptNames = ({ changes }: DefinitionDiff): ReadonlySet<string> =>
  new Set(
    changes.flatMap(({ affects }) =>
      affects.flatMap(({ measure, figure, name_kept }) => (name_kept ? (figure ?? measure) : [])),
    ),
  );
