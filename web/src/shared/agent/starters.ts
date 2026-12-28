import type { AgentCopilot } from "./copilot_context";

/** How a conversation opens before anything is asked: what about, and the first questions to pick. */
export interface Opening {
  heading: string;
  questions: string[];
}

/** Questions about whatever the next one will carry with it, else about the official views. */
export function openingOf(
  { mentions }: Pick<AgentCopilot, "mentions">,
  viewTitles: readonly string[],
): Opening {
  if (mentions.some((m) => m.kind === "card"))
    return {
      heading: "想了解这张卡片的什么？",
      questions: ["这张卡片说明了什么？", "和去年同期相比有什么变化？", "换成按部门看"],
    };
  if (mentions.some((m) => m.kind === "board"))
    return {
      heading: "想了解这个看板的什么？",
      questions: [
        "这个看板现在说明了什么？",
        "和上个月相比，哪些数字变化最大？",
        "这些指标分别是怎么计算的？",
      ],
    };
  if (mentions.some((m) => m.kind === "metric"))
    return {
      heading: "想了解这个指标的什么？",
      questions: ["这个指标是怎么计算的？", "它最近六个月有什么变化？", "各组织之间差别有多大？"],
    };
  const [a, b, c] = [...new Set(viewTitles)];
  return {
    heading: "想了解哪方面的人员情况？",
    questions: [
      a ? `请解读「${a}」的最新结果` : "有哪些可以查看的人员指标？",
      b ? `「${b}」近半年如何变化？` : "近半年人员规模如何变化？",
      c ? `请按组织对比「${c}」` : "各组织的人员结构有什么差异？",
    ],
  };
}
