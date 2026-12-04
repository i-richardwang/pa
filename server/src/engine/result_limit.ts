export const AGGREGATE_CARD_ROWS = 2000;

export const AGGREGATE_MODEL_ROWS = 200;

export class ResultLimitExceededError extends Error {
  override name = "ResultLimitExceededError";

  constructor(
    message: string,
    readonly details: { limit: number; row_count?: number },
  ) {
    super(message);
  }
}

export function modelSampleNote(delivered: number): string {
  return (
    `结果共 ${delivered} 行已全部在结果卡向用户展示，rows 仅为前 ${AGGREGATE_MODEL_ROWS} 行样本。` +
    `作答以 row_count 为准，不要把样本内的合计/计数当作总量，也无需向用户逐行复述——卡片已完整呈现。`
  );
}

export type LimitOutcome = {
  rowCount: number;
  hasMore: boolean;
  truncated?: string;
};

// 调用方需按 cap + 1 查询，fetched 含多取的 1 行探测行，用于判定 hasMore。
export function resolveLimitOutcome(fetched: number, cap: number): LimitOutcome {
  const hasMore = fetched > cap;
  return {
    rowCount: Math.min(fetched, cap),
    hasMore,
    ...(hasMore
      ? {
          truncated:
            `结果超过 ${cap} 行，仅交付前 ${cap} 行（总行数未知）——` +
            `完整结果通过导出链接下载，或加过滤缩小范围`,
        }
      : {}),
  };
}

// 达到引擎行上限时无法多取 1 行探测，命中上限视为不完整。
export function isBoundedResultComplete(fetched: number, maxRows: number): boolean {
  return fetched < maxRows;
}
