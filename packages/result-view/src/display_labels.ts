import type { Dataset, ValueBasis, ValueFormat } from "@pa/semantic";

export const valueBasisLabels = {
  bucket_end: "期末值",
  whole_bucket: "整个期间",
  ytd: "年初至今",
  rolling: "滚动期间",
} as const satisfies Record<ValueBasis, string>;
export const formatLabels = {
  integer: "整数",
  decimal: "小数",
  percent: "百分比",
  percentage_point: "百分点",
  currency: "金额",
} as const satisfies Record<ValueFormat, string>;
export const dimensionTypeLabels = {
  string: "文本",
  number: "数值",
  boolean: "布尔",
  date: "日期",
} as const satisfies Record<Dataset["dimensions"][number]["type"], string>;
