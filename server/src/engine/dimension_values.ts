import type { CubeMember, CubeQuery, CubeView } from "../ports/cube_gateway.js";
import { memberDisplayTitle } from "./member_presentation.js";
import { isSearchableDimension } from "./model_contract.js";

export const DIMENSION_VALUES_CAP = 200;
// 多取 3 行：distinct 最多含 1 个 null 和 1 个空串，加 1 行用于判断截断。
export const DIMENSION_VALUES_SCAN_LIMIT = DIMENSION_VALUES_CAP + 3;

export function findSearchableDimension(
  views: CubeView[],
  member: string,
): CubeMember & { displayTitle: string } {
  for (const v of views) {
    const d = v.dimensions.find((x) => x.name === member);
    if (!d) continue;
    const displayTitle = memberDisplayTitle(views, member, d.title);
    if (!isSearchableDimension(d)) {
      throw new Error(`「${displayTitle}」不是可搜索的分类维度；数值和时间维度不提供候选值清单`);
    }
    return { ...d, displayTitle };
  }
  throw new Error(
    `维度「${member}」不在当前可搜索目录中；values_of 只接受 catalog 返回的语义维度 id`,
  );
}

export function dimensionValuesQuery(member: string, contains?: string): CubeQuery {
  return {
    dimensions: [member],
    ...(contains ? { filters: [{ member, operator: "contains", values: [contains] }] } : {}),
    order: [[member, "asc"]],
    limit: DIMENSION_VALUES_SCAN_LIMIT,
  };
}
