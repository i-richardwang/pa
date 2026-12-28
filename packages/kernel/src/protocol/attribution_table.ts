import {
  type AttributionDimension,
  type AttributionPayload,
  type AttributionSlice,
  DIFFERENCE,
  isSameSign,
  type ExplainedDimension,
} from "./attribution.ts";
import { formatContribution, formatMeasureValue, isPercent, type Sign } from "./format.ts";
import type { Scalar } from "./types.ts";
import { scalarLabel } from "./view_filter.ts";

export type AttributionColumnRole = "share" | "values" | "working";
export interface AttributionTable {
  figure: string;
  signed: boolean;
  columns: { title: string; role: AttributionColumnRole }[];
  rows: {
    key: string;
    value: Scalar;
    label: string;
    badge?: string;
    size: number;
    figure: string;
    sign: Sign;
    cells: string[];
  }[];
}
const percent = (n: number | null) => formatMeasureValue(n, { quantity: "rate" });
const span = (a: string, b: string) => `${a} → ${b}`;
export function attributionHeadline({
  measure,
  current_total,
  reference_total,
  delta,
}: AttributionPayload) {
  const current = formatMeasureValue(current_total, measure);
  return delta === undefined
    ? { total: current }
    : {
        total: span(formatMeasureValue(reference_total, measure), current),
        change: formatContribution(delta, measure),
      };
}

export function attributionBadge(
  slice: AttributionSlice,
  kind: AttributionPayload["comparison_kind"],
) {
  if (!("status" in slice) || slice.status === "active") return undefined;
  if (slice.status === "new") return kind === "time" ? "新增" : "仅当前有";
  return kind === "time" ? "消失" : "仅对照有";
}

export function attributionTable(
  { measure, comparison_kind }: Pick<AttributionPayload, "measure" | "comparison_kind">,
  d: ExplainedDimension,
): AttributionTable {
  const time = comparison_kind === "time";
  const structure = d.kind === "additive_structure";
  const deviation = d.kind === "weighted_deviation";
  const signed = !structure || d.negative_total < 0;
  const value = (n: number | null) => formatMeasureValue(n, measure);
  const part = (n: number) => formatContribution(n, measure).text;
  const share = !deviation && isSameSign(d) && d.slices.some((s) => s.share !== null);
  const columns: AttributionTable["columns"] = [];
  if (share)
    columns.push({ title: structure ? "占总量" : time ? "占总变化" : "占总差异", role: "share" });
  if (deviation)
    columns.push({ title: "本组数值", role: "values" }, { title: "体量占比", role: "values" });
  else if (!structure) columns.push({ title: "对照 → 当前", role: "values" });
  if (d.kind === "weighted_change")
    columns.push(
      { title: "自身贡献", role: "working" },
      { title: "构成贡献", role: "working" },
      { title: "体量占比", role: "working" },
    );
  return {
    figure: structure ? "分组数值" : deviation ? "加权偏离" : "整体贡献",
    signed,
    columns,
    rows: d.slices.map((s) => {
      const size = "deviation" in s ? s.deviation : s.contribution;
      const drawn = signed
        ? formatContribution(size, measure)
        : { text: value(size), sign: Math.sign(size) as Sign };
      const cells: string[] = [];
      if (share && "share" in s) cells.push(percent(s.share));
      if ("deviation" in s) cells.push(value(s.current), percent(s.weight));
      if ("reference" in s) cells.push(span(value(s.reference), value(s.current)));
      if ("rate_effect" in s)
        cells.push(
          part(s.rate_effect),
          part(s.mix_effect),
          span(percent(s.reference_weight), percent(s.weight)),
        );
      return {
        key: JSON.stringify(s.key),
        value: s.key,
        label: scalarLabel(s.key),
        badge: attributionBadge(s, comparison_kind),
        size,
        figure: drawn.text,
        sign: drawn.sign,
        cells,
      };
    }),
  };
}

const STATUS_CLUE = {
  protected: "受保护",
  unconserved: "无法加总",
  skipped: "已跳过",
} as const;

export function attributionInsight(
  p: AttributionPayload,
  d: AttributionDimension,
): { summary: string; clue: string } {
  if (d.status !== "explained") return { summary: d.reason, clue: STATUS_CLUE[d.status] };
  if (!d.slices.length) return { summary: "没有可展示的分组。", clue: "无分组" };

  const total = p.delta ?? p.current_total;
  const change = p.comparison_kind ? DIFFERENCE[p.comparison_kind] : "变化";
  const part = (n: number) => formatContribution(n, p.measure);
  const magnitude = (n: number) => {
    const formatted = part(Math.abs(n));
    return { text: formatted.text.replace(/^\+/, ""), sign: formatted.sign };
  };

  if (d.kind === "weighted_deviation") {
    const lead = d.slices[0]!;
    const leadFmt = part(lead.deviation);
    if (!leadFmt.sign) return { summary: "各组加权偏离接近零。", clue: "偏离接近零" };
    const absText = magnitude(lead.deviation).text;
    const tied = d.slices.length > 1 && magnitude(d.slices[1]!.deviation).text === absText;
    return tied
      ? {
          summary: `有多个分组的加权偏离幅度并列最大（${absText}）。`,
          clue: `最大偏离幅度 ${absText}`,
        }
      : {
          summary: `「${scalarLabel(lead.key)}」的加权偏离幅度最大（${leadFmt.text}）。`,
          clue: `最大加权偏离 ${leadFmt.text}`,
        };
  }

  const net = part(total);

  if (d.kind === "weighted_change") {
    const own = part(d.rate_effect_total);
    const mix = part(d.mix_effect_total);
    const compact = (text: string) =>
      isPercent(p.measure) ? text.replace(/ 个百分点$/, "") : text;
    const clue = `${compact(own.text)} / ${compact(mix.text)}`;
    if (!own.sign && !mix.sign)
      return {
        summary: net.sign ? "自身贡献和构成贡献都较小。" : `整体${change}接近零。`,
        clue,
      };
    if (!mix.sign) return { summary: `整体${change}主要来自各组自身。`, clue };
    if (!own.sign) return { summary: `整体${change}主要来自体量构成。`, clue };
    const ownAbs = Math.abs(d.rate_effect_total);
    const mixAbs = Math.abs(d.mix_effect_total);
    const big = Math.max(ownAbs, mixAbs);
    const small = Math.min(ownAbs, mixAbs);
    if (small < big / 2)
      return {
        summary: `整体${change}主要来自${ownAbs >= mixAbs ? "各组自身" : "体量构成"}。`,
        clue,
      };
    if (own.sign === mix.sign)
      return {
        summary:
          p.comparison_kind === "time"
            ? `各组自身和体量构成共同${own.sign > 0 ? "推高" : "拉低"}了整体。`
            : `各组自身和体量构成共同形成了整体${change}。`,
        clue,
      };
    if (!net.sign) return { summary: "各组自身与体量构成方向相反，几乎相互抵消。", clue };
    return {
      summary:
        ownAbs >= mixAbs ? "体量构成抵消了大部分自身贡献。" : "各组自身抵消了大部分构成贡献。",
      clue,
    };
  }

  const structure = d.kind === "additive_structure";
  if (isSameSign(d)) {
    if (!net.sign)
      return {
        summary: structure ? "整体数值接近零。" : `整体${change}接近零。`,
        clue: "接近零",
      };
    const lead = d.slices[0]!;
    if (lead.share === null)
      return {
        summary: "各组贡献同向。",
        clue:
          structure && d.negative_total === 0
            ? formatMeasureValue(lead.contribution, p.measure)
            : part(lead.contribution).text,
      };
    const leadShare = percent(lead.share);
    const clue = `最大组占 ${leadShare}`;
    const whole = structure ? "总量" : `总${change}`;
    if (leadShare === percent(0.5)) return { summary: `最大组约占${whole}的一半。`, clue };
    if (lead.share > 0.5)
      return {
        summary: `「${scalarLabel(lead.key)}」占${whole}的 ${leadShare}。`,
        clue,
      };
    return {
      summary: structure
        ? d.negative_total < 0
          ? "各组构成同向，没有单组超过一半。"
          : "各组分布较分散，没有单组超过一半。"
        : "各组贡献同向，没有单组超过一半。",
      clue,
    };
  }

  const pos = part(d.positive_total);
  const neg = part(d.negative_total);
  const clue = `${pos.text} / ${neg.text}`;
  if (!net.sign)
    return {
      summary:
        pos.sign && neg.sign
          ? structure
            ? "正负分组几乎相互抵消，净额接近零。"
            : `各组正负贡献几乎相互抵消，整体几乎没有${change}。`
          : structure
            ? "按当前显示精度，整体净额接近零。"
            : `按当前显示精度，整体${change}接近零。`,
      clue,
    };
  const posAbs = d.positive_total;
  const negAbs = Math.abs(d.negative_total);
  const big = Math.max(posAbs, negAbs);
  const small = Math.min(posAbs, negAbs);
  const time = p.comparison_kind === "time";
  if (small < big / 2) {
    const offset = magnitude(small);
    const tail = offset.sign ? `合计抵消了 ${offset.text}。` : "的抵消幅度极小。";
    if (structure)
      return {
        summary: `整体以${posAbs >= negAbs ? "正项" : "负项"}为主，反向分组${tail}`,
        clue,
      };
    if (time) {
      const major = posAbs >= negAbs ? "增加" : "减少";
      const minor = posAbs >= negAbs ? "减少" : "增加";
      return {
        summary: offset.sign
          ? `整体以${major}为主，${minor}的分组合计抵消了 ${offset.text}。`
          : `整体以${major}为主，反向分组的抵消幅度极小。`,
        clue,
      };
    }
    return {
      summary: `整体以${posAbs >= negAbs ? "正向" : "负向"}${change}为主，反向分组${tail}`,
      clue,
    };
  }
  if (structure) return { summary: `各组正负项大幅抵消，净额 ${net.text}。`, clue };
  if (time)
    return {
      summary: `各组增减大幅抵消，净${net.sign > 0 ? "增加" : "减少"} ${magnitude(total).text}。`,
      clue,
    };
  return { summary: `各组正负${change}大幅抵消，净${change} ${net.text}。`, clue };
}
