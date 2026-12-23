import { z } from "zod";
import type { Clarification } from "../protocol/agent.ts";
import type { ProviderTool } from "./provider.ts";

const text = (max: number) => z.string().trim().min(1).max(max);
const clarificationInput = z.strictObject({
  question: text(500),
  options: z
    .array(
      z.strictObject({
        label: text(40),
        prompt: text(500).describe("用户选择该项后作为提问发出的完整句子"),
      }),
    )
    .min(2)
    .max(6),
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
    "口径、范围或时间存在会改变结论的歧义，且工具结果无法消除时，向用户提出一个问题并给出 2–6 个可直接选择的选项。须单独调用，调用后本轮结束。",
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
