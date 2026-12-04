import type { CubeMember, CubeView } from "../ports/cube_gateway.js";
import { dimensionKind } from "./model_contract.js";

// Cube 默认在 member.title 前拼接 view.title，优先用 shortTitle 或剥离精确前缀。
export function memberDisplayTitle(
  views: CubeView[],
  memberName: string,
  fallback: string,
): string {
  const view = views.find((v) => v.name === memberName.split(".")[0]);
  const member = view
    ? [...view.measures, ...view.dimensions].find((m) => m.name === memberName)
    : undefined;
  if (member?.shortTitle) return member.shortTitle;
  const title = member?.title ?? fallback;
  const prefix = view ? `${view.title} ` : "";
  return prefix && title.startsWith(prefix) ? title.slice(prefix.length) : title;
}

export function showDimensionNote(member: CubeMember | undefined): boolean {
  return (
    member?.meta?.user_note === true || (member ? dimensionKind(member) === "overlapping" : false)
  );
}
