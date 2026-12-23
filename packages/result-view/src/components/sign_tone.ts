import type { Sign } from "@pa/kernel/protocol";

/** Text color of a difference by its direction. */
export const SIGN_TONE: Record<Sign, string> = {
  [-1]: "text-chart-negative",
  0: "text-primary",
  1: "text-chart-positive",
};
