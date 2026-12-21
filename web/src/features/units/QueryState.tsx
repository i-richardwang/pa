import { LoadingMark } from "@pa/result-view";
import type { ReactElement } from "react";
import { errorText } from "#/lib/errors";
import { Alert, AlertTitle } from "#/ui/index";

/** What a list or sheet shows until its query has data. */
export function QueryState({
  error,
  pending,
}: {
  error: unknown;
  pending: boolean;
}): ReactElement | null {
  const message = errorText(error);
  if (message) {
    return (
      <Alert variant="error">
        <AlertTitle>{message}</AlertTitle>
      </Alert>
    );
  }
  return pending ? <LoadingMark className="py-16" /> : null;
}
