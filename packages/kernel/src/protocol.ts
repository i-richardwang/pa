import { z } from "zod";
// Every consumer of the wire protocol reports zod validation errors in Chinese.
z.config(z.locales.zhCN());

export * from "./protocol/schema_primitives.ts";
export * from "./protocol/types.ts";
export * from "./protocol/clock.ts";
export * from "./protocol/diff.ts";
export * from "./protocol/view_filter.ts";
export * from "./protocol/view_spec.ts";
export * from "./protocol/hybrid_shape.ts";
export * from "./protocol/card.ts";
export * from "./protocol/comparison.ts";
export * from "./protocol/platform.ts";
export * from "./protocol/console.ts";
export * from "./protocol/csv.ts";
