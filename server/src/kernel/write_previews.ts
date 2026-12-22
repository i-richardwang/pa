import { isSyntheticMetricId } from "@pa/kernel/protocol";
import type { Principal } from "../platform/principal.ts";
import type { ProposalDetail } from "../protocol/agent.ts";
import { boardChange } from "./board_actions.ts";
import type { KernelBoardService } from "./boards.ts";
import { kernelErrors } from "./errors.ts";
import type { KernelService } from "./service.ts";

/**
 * What a write would do, for the person who must approve it. A preview reads what the write would
 * read, under the same permissions, so a request the write would refuse outright never reaches the
 * user as a proposal.
 */
export interface WritePreview {
  title: string;
  details: ProposalDetail[];
}

const detail = (label: string, value: string | undefined): ProposalDetail[] =>
  value ? [{ label, value }] : [];
const VISIBILITY = { private: "仅自己可见", shared: "共享给有权限的成员" };
const PRESET = { dashboard: "实时看板", report: "定稿报告" };

export async function previewDefinition(
  kernel: KernelService,
  p: Principal,
  input: { metric_id?: string },
): Promise<WritePreview> {
  const { result, unit, revised } = await kernel.metrics.previewMetric(p, input);
  return {
    title: `${revised ? "修订" : "新建"}个人指标「${result.title}」`,
    details: [
      ...detail("业务域", result.domain),
      ...detail("说明", unit.description),
      ...result.caliber_preview.metrics.flatMap((m) => detail(m.title, m.formula)),
      ...detail("时间与组织", result.caliber_preview.time_and_org),
      ...detail("相对官方口径", result.diff?.changes.map((c) => c.description).join("；")),
    ],
  };
}

export async function previewView(
  kernel: KernelService,
  p: Principal,
  input: unknown,
): Promise<WritePreview> {
  const change = kernel.views.viewChange(p, input);
  if (change.action === "archive") {
    const view = await kernel.views.getArtifact(p, change.view_id);
    if (view.owner !== "self") throw kernelErrors.forbidden("只有视图所有者可以归档该视图");
    return { title: `归档视图「${view.title}」`, details: [] };
  }
  const { input: save } = change;
  await kernel.views.prepareSave(p, save);
  const payload = await kernel.cards.getCrystalPayload(p, save.run_id);
  const title = save.title ?? payload.title;
  const live = save.vintage_mode === "latest" && save.clock_mode === "relative";
  return {
    title: `保存视图「${title}」`,
    details: [
      ...detail("来源卡片", payload.title),
      ...detail("数据与时间", live ? "跟随最新发布" : "固定在当前结果"),
      ...detail("可见范围", VISIBILITY[save.visibility]),
      ...detail("说明", save.description),
      ...(payload.view_spec.metrics.some((m) => isSyntheticMetricId(m.unit_id))
        ? detail("附带登记", "临时配方将登记为个人指标")
        : []),
    ],
  };
}

export async function previewBoard(
  kernel: KernelService,
  p: Principal,
  boards: KernelBoardService,
  raw: unknown,
): Promise<WritePreview> {
  const input = boardChange(raw);
  const board = input.action === "create" ? undefined : await boards.get(p, input.board_id!);
  if (board && board.owner !== "self") throw kernelErrors.forbidden("只有看板所有者可以修改看板");
  if (input.action === "archive") return { title: `归档看板「${board!.title}」`, details: [] };
  if (input.action === "freeze_report")
    return { title: `将看板「${board!.title}」定稿为报告`, details: [] };
  const preset = board?.preset ?? input.preset ?? "dashboard";
  const visibility = board?.visibility ?? input.visibility ?? "private";
  const tiles: string[] = [];
  for (const tile of input.tiles ?? []) {
    if (tile.run_id) {
      await kernel.views.prepareTile(p, tile.run_id, visibility, preset);
      tiles.push((await kernel.cards.getCrystalPayload(p, tile.run_id)).title);
    } else if (tile.view_id) {
      const view = await kernel.views.getArtifact(p, tile.view_id);
      boards.checkArtifact(view, visibility, preset);
      tiles.push(view.title);
    } else tiles.push("文字说明");
  }
  return {
    title: board ? `向看板「${board.title}」添加 ${tiles.length} 项` : `新建看板「${input.title}」`,
    details: [
      ...detail("类型", PRESET[preset]),
      ...detail("可见范围", VISIBILITY[visibility]),
      ...detail("说明", input.description),
      ...detail("内容", tiles.join("、")),
    ],
  };
}

export async function previewCertification(
  kernel: KernelService,
  p: Principal,
  raw: unknown,
): Promise<WritePreview> {
  const { unit, input } = await kernel.metrics.certifiable(p, raw);
  return {
    title: `认证官方指标「${input.title}」`,
    details: [
      ...detail("指标标识", `${input.id}@${input.version}`),
      ...detail("来源个人指标", `${unit.title}（${unit.id}@${unit.version}）`),
      ...detail("业务域", input.domain),
      ...detail("回归断言", input.assertions.map((a) => a.description).join("；")),
    ],
  };
}
