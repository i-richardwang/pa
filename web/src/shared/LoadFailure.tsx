import type { ReactElement } from "react";
import { errorText, normalizeAppError } from "#/lib/errors";
import { Alert, AlertTitle, Button } from "#/ui/index";

/** Whether the same request may succeed later: not while the request itself or its rights are wrong. */
export const mayPass = (error: unknown): boolean => {
  const { status } = normalizeAppError(error);
  return status >= 500 || status === 429;
};

/** Something that did not load, with a way to ask again whenever that can help. */
export function LoadFailure({
  error,
  retry,
}: {
  error: unknown;
  retry: () => void;
}): ReactElement | null {
  const message = errorText(error);
  if (!message) return null;
  return (
    <Alert variant="error">
      <AlertTitle>{message}</AlertTitle>
      {mayPass(error) ? (
        <div className="-my-1 max-sm:col-start-2 max-sm:-ml-3" data-slot="alert-action">
          <Button onClick={retry} size="xs" variant="tertiary">
            重试
          </Button>
        </div>
      ) : null}
    </Alert>
  );
}
