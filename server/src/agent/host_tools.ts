import { z } from "zod";
import type { Clarification } from "../protocol/agent.ts";
import type { ProviderTool } from "./provider.ts";

const text = (max: number) => z.string().trim().min(1).max(max);
const clarificationInput = z.strictObject({
  question: text(500).describe("向用户提出的问题，简明说明需要确认的歧义点"),
  options: z
    .array(
      z.strictObject({
        label: text(40).describe("选项按钮上展示的简短名称"),
        prompt: text(500).describe("用户点选该项后，代其发出的完整提问句子"),
      }),
    )
    .min(2)
    .max(6)
    .describe("供用户直接点选的 2–6 个明确选项"),
});

const { $schema: _, ...parameters } = z.toJSONSchema(clarificationInput, {
  io: "input",
  target: "draft-2020-12",
});

/**
 * The one tool the host adds to those of the kernel. It reads and changes nothing: calling it ends
 * the turn with a question.
 */
export const ASK_USER: ProviderTool = {
  name: "ask_user",
  description:
    "当口径、分析范围或时间存在会影响结论的歧义，且无法通过查询工具自行确认时，向用户提出一个澄清问题并提供 2–6 个可点选的选项。不要用于简单确认或可直接查出的信息；必须单独调用（不能与其他工具并行），调用后本轮结束。",
  parameters,
};

/** Malformed JSON is passed through, for whoever checks the input to report as its own error. */
export function toolArguments(raw: string): unknown {
  if (raw.trim() === "") return {};
  try {
    return JSON.parse(raw);
  } catch {
    return raw;
  }
}

/** The question of an `ask_user` call, or what is wrong with it. */
export function parseClarification(
  input: unknown,
): { ok: true; clarification: Clarification } | { ok: false; message: string } {
  const parsed = clarificationInput.safeParse(input);
  return parsed.success
    ? { ok: true, clarification: parsed.data }
    : { ok: false, message: `ask_user 参数无效：${z.prettifyError(parsed.error)}` };
}
