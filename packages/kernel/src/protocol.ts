import { z } from "zod";
// 服务端、Web 控制台与 MCP 卡片都经由本模块加载内核协议，zod 校验报错在此统一使用中文。
z.config(z.locales.zhCN());

export { unwrapJsonInput } from "./json_input.ts";
export * from "./types.ts";
export * from "./schema_primitives.ts";
export * from "./view_spec.ts";
export * from "./view_filter.ts";
export * from "./card.ts";
export { HybridUnitSchema } from "./hybrid_shape.ts";
export type * from "./view.ts";
export * from "./frame.ts";
export * from "./comparison.ts";
export type * from "./metric_revision.ts";
export * from "./catalog.ts";
export * from "./temporal.ts";
export * from "./ir.ts";
export type * from "./type_checker.ts";
export * from "./policy.ts";
export type * from "./lifecycle.ts";
export type * from "./narrator.ts";
export type * from "./expr_parser.ts";
export type * from "./hybrid.ts";
export type * from "./instructions.ts";
export * from "./platform.ts";
export * from "./console.ts";
export { encodeCsv } from "./csv.ts";
