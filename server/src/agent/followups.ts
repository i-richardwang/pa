import {
  cardGrouping,
  type AttributionPayload,
  type CrystalBoxPayload,
  explainable,
  explainedTitle,
  pinnedDimensions,
  regroupable,
  requiredGroupBy,
} from "@pa/kernel/protocol";
import type { LegalFollowup } from "../protocol/agent.ts";

const MAX_FOLLOWUPS = 4;
const MAX_GROUPINGS = 2;
const MAX_EXPLAINED = 3;

/**
 * Next steps `payload` admits, read off its own shape and the sources its viewer can read: groupings
 * it does not use yet, in catalog order, an attribution unless it was `explained` already, and
 * comparisons it does not show. A card that admits fewer offers fewer.
 */
export function legalFollowups(payload: CrystalBoxPayload, explained = false): LegalFollowup[] {
  const { run_id, title } = payload;
  const kind = payload.comparison?.kind;
  const { axes, required } = cardGrouping(payload);
  const pinned = pinnedDimensions(payload.view_spec);
  const context = payload.controls ?? { dimensions: [] };
  const groupings: LegalFollowup[] = regroupable(payload)
    ? context.dimensions
        .filter((d) => d.groupable && !axes.includes(d.key) && !pinned.has(d.key))
        .slice(0, MAX_GROUPINGS)
        .map((d) => ({
          kind: "group_by",
          run_id,
          label: `按${d.title}拆分`,
          prompt: `把「${title}」改为按${d.title}拆分`,
          group_by: [...required, d.key],
        }))
    : [];
  const attribution: LegalFollowup[] =
    !explained && explainable(payload, context)
      ? [
          {
            kind: "explain",
            run_id,
            label: "归因拆解",
            prompt: `拆解「${title}」${kind ? "的变化由哪些维度驱动" : "由哪些维度构成"}`,
          },
        ]
      : [];
  const comparisons: LegalFollowup[] = [];
  if (payload.trust_badge === "derived" && kind !== "baseline")
    comparisons.push({
      kind: "baseline",
      run_id,
      label: "对比官方指标",
      prompt: `把「${title}」与官方口径对比`,
    });
  for (const [compare_to, label, prompt] of [
    ["yoy", "看同比", `「${title}」与去年同期相比变化如何`],
    ["mom", "看环比", `「${title}」与上一期相比变化如何`],
  ] as const)
    if (kind !== compare_to)
      comparisons.push({ kind: "compare_to", run_id, label, prompt, compare_to });
  return [...groupings, ...attribution, ...comparisons].slice(0, MAX_FOLLOWUPS);
}

/** Next steps of an attribution: the card it explains, split by the dimensions that tell most. */
export function attributionFollowups(
  payload: AttributionPayload,
  base?: CrystalBoxPayload,
): LegalFollowup[] {
  if (base && !regroupable(base)) return [];
  const required = base ? requiredGroupBy(base) : [];
  const allowed = base?.controls
    ? new Set(base.controls.dimensions.filter((d) => d.groupable).map((d) => d.key))
    : undefined;
  return payload.dimensions
    .filter(
      (d) =>
        d.status === "explained" && !required.includes(d.key) && (!allowed || allowed.has(d.key)),
    )
    .slice(0, MAX_EXPLAINED)
    .map((d) => ({
      kind: "group_by",
      run_id: payload.base_run_id,
      label: `按${d.title}拆分`,
      prompt: `把「${explainedTitle(payload)}」按${d.title}拆分查看`,
      group_by: [...required, d.key],
    }));
}
