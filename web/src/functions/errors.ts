import { setResponseStatus } from "@tanstack/react-start/server";
import { describeError } from "@pa/server/contracts";
import { createMiddleware, createServerOnlyFn } from "@tanstack/react-start";

export const serializeBusinessError = createServerOnlyFn((error: unknown) => {
  const failure = describeError(error);
  return Object.assign(new Error(JSON.stringify(failure.error)), { status: failure.status });
});

export const mapBusinessErrors = createMiddleware({ type: "function" }).server(async ({ next }) => {
  try {
    return await next();
  } catch (error) {
    const failure = serializeBusinessError(error);
    setResponseStatus(failure.status);
    throw failure;
  }
});
