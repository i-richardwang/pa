import { toolSignal } from "@pa/server/kernel";
import { createMiddleware } from "@tanstack/react-start";
import { getRequest } from "@tanstack/react-start/server";

/**
 * Runs every server function under its request signal, so a browser that cancels or disconnects
 * interrupts the kernel query still in flight.
 */
export const bindRequestSignal = createMiddleware({ type: "function" }).server(({ next }) =>
  toolSignal.run(getRequest().signal, next),
);
