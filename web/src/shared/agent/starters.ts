import type { AgentCopilot } from "./copilot_context";

export interface Opening {
  heading: string;
  questions: string[];
}

const openings: Record<AgentCopilot["mentions"][number]["kind"], Opening> = {
  card: {
    heading: "解读这张卡片",
    questions: ["这张卡片说明了什么？", "哪些数字最值得关注？", "这张卡片统计了哪些人？"],
  },
  board: {
    heading: "分析这个看板",
    questions: [
      "这个看板现在说明了什么？",
      "哪些指标值得放在一起看？",
      "这些指标分别是怎么计算的？",
    ],
  },
  metric: {
    heading: "了解这个指标",
    questions: ["这个指标是怎么计算的？", "它适合回答哪些问题？", "可以从哪些维度分析它？"],
  },
  view: {
    heading: "解读这个视图",
    questions: ["这个视图反映了什么？", "它用了哪些筛选条件？", "如何理解这里的指标口径？"],
  },
  term: {
    heading: "理解这个术语",
    questions: ["这个术语是什么意思？", "它和哪些指标有关？", "举个例子说明它的用法"],
  },
  source: {
    heading: "了解这个数据源",
    questions: ["可以用它分析什么？", "这里有哪些可用的指标？", "数据覆盖哪些时间范围？"],
  },
};

/** Ask about the actual attachments without assuming a shared scope, period or dimension. */
export function openingOf(
  { mentions }: Pick<AgentCopilot, "mentions">,
  viewTitles: readonly string[],
): Opening {
  if (mentions.length > 1)
    return {
      heading: `一起看这 ${mentions.length} 项引用`,
      questions: ["它们分别说明了什么？", "它们之间有什么联系？", "哪些口径需要先核对？"],
    };
  if (mentions[0]) return openings[mentions[0].kind];
  const [a, b, c] = [...new Set(viewTitles)];
  return {
    heading: "今天想分析什么？",
    questions: [
      a ? `请解读「${a}」的结果` : "有哪些可以查看的指标和视图？",
      b ? `「${b}」有哪些值得关注的数字？` : "最近有哪些值得关注的趋势变化？",
      c ? `「${c}」的统计口径是什么？` : "支持按哪些维度做拆解和对比？",
    ],
  };
}
