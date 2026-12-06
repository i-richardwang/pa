import type { FeedbackListQuery } from "@pa/semantic";
import { queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { listFeedbackFn, resolveFeedbackFn, submitFeedbackFn } from "#/functions";
import { queryKeys } from "./keys_factory";

type SubmitFeedbackInput = Parameters<typeof submitFeedbackFn>[0]["data"];
type ResolveFeedbackInput = Parameters<typeof resolveFeedbackFn>[0]["data"];

export function feedbackQueryOptions(params?: FeedbackListQuery) {
  return queryOptions({
    queryKey: queryKeys.feedback.list(params),
    queryFn: ({ signal }) => listFeedbackFn({ data: params, signal }),
  });
}

export function useSubmitFeedbackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: SubmitFeedbackInput) => submitFeedbackFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.feedback.all });
    },
  });
}

export function useResolveFeedbackMutation() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: (input: ResolveFeedbackInput) => resolveFeedbackFn({ data: input }),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.feedback.all });
    },
  });
}
