import { z } from "zod";

// 服务端、Web 控制台与 MCP 卡片共同加载本包，zod 校验报错在此统一使用中文。
z.config(z.locales.zhCN());

export * from "./package_schema.ts";
export * from "./query_ir.ts";
export * from "./presentation.ts";
export * from "./time_contract.ts";
export * from "./query_result.ts";
export {
  TIME_BUCKET_KEY,
  name,
  names,
  orgScope,
  orgSelection,
  type OrgScope,
  type OrgSelection,
  valueFormat,
  type ValueFormat,
  resolveDecimals,
  formatRoundedNumber,
  decimals,
} from "./primitives.ts";
export * from "./api_contracts.ts";
export * from "./auth_errors.ts";
export { publicationManifest } from "./publication.ts";
