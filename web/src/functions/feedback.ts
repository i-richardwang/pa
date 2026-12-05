import { createServerFn } from "@tanstack/react-start";
import { feedbackSubmitInputDto, feedbackGroupDto, name } from "@pa/semantic";
import { z } from "zod";
import { access } from "./access";
import { validate } from "./inputs";

export const submitFeedbackFn = createServerFn({ method: "POST" })
  .validator(validate(feedbackSubmitInputDto))
  .handler(async ({ data }) => {
    const { services, principal } = await access();
    return services.feedback.submit(principal, data);
  });

export const listFeedbackFn = createServerFn({ method: "GET" })
  .validator(
    validate(z.strictObject({ status: feedbackGroupDto.shape.status.optional() }).optional()),
  )
  .handler(async ({ data }) => {
    const { services, principal } = await access("admin");
    return feedbackGroupDto.array().parse(services.feedback.listGrouped(principal, data));
  });

export const resolveFeedbackFn = createServerFn({ method: "POST" })
  .validator(
    validate(
      z.strictObject({
        topic_key: name,
        status: z.enum(["accepted", "rejected"]),
        note: z.string().max(8000).default(""),
      }),
    ),
  )
  .handler(async ({ data: { topic_key, ...decision } }) => {
    const { services, principal } = await access("admin");
    return services.feedback.resolve(principal, topic_key, decision);
  });
