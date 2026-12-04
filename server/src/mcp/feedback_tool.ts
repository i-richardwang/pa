import { z } from "zod";
import type { FeedbackInput } from "../contracts/feedback_input.js";
import { FEEDBACK_LIMITS } from "../contracts/feedback_contract.js";
import type { McpRegistrationContext } from "./context.js";
import type { FeedbackService } from "../application/feedback_service.js";
import type { UsageService } from "../application/usage_service.js";
import { safeMcpToolHandler } from "./errors.js";
import { OAUTH_SECURITY_SCHEMES, TOOL_DESCRIPTIONS, WRITE_ANNOTATIONS } from "./contracts.js";

export function registerFeedbackTool(
  context: McpRegistrationContext & {
    feedback: Pick<FeedbackService, "submit">;
    usage: Pick<UsageService, "wrap">;
  },
): void {
  const { server, principal, logger, feedback, usage } = context;
  const caller = principal.email;
  server.registerTool(
    "feedback",
    {
      title: "反馈数据能力缺口",
      description: TOOL_DESCRIPTIONS.feedback,
      inputSchema: z.strictObject({
        ask: z
          .string()
          .min(1)
          .max(FEEDBACK_LIMITS.ask)
          .describe("用户问题原文，不含姓名、工号等逐人信息"),
        detail: z.string().min(1).max(FEEDBACK_LIMITS.detail).describe("缺失能力与已尝试路径"),
      }),
      outputSchema: z.strictObject({
        id: z.int().positive(),
        topic_key: z.string(),
        status: z.literal("open"),
        message: z.string(),
      }),
      annotations: WRITE_ANNOTATIONS,
      _meta: { securitySchemes: OAUTH_SECURITY_SCHEMES },
    },
    safeMcpToolHandler(
      logger,
      "feedback",
      usage.wrap({ tool: "feedback", caller }, async (input: FeedbackInput) => {
        const payload = await feedback.submit(principal, input);
        return {
          content: [{ type: "text" as const, text: JSON.stringify(payload, null, 2) }],
          structuredContent: payload,
        };
      }),
    ),
  );
}
