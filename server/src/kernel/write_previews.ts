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
const VISIBILITY = { private: "仅自己", shared: "团队共享" };
const PRESET = { dashboard: "经营看板", report: "定稿汇报" };

export async function previewDefinition(
  kernel: KernelService,
  p: Principal,
  input: { metric_id?: string },
): Promise<WritePreview> {
  const { result, unit, revised } = await kernel.metrics.previewMetric(p, input);
  const { metrics } = result.caliber_preview;
  return {
    title: `${revised ? "修订" : "新建"}个人指标「${result.title}」`,
    details: [
      ...detail("业务域", result.domain),
      ...detail("说明", unit.description),
      ...detail(
        "计算方式",
        metrics
          .map((m) => (metrics.length > 1 ? `${m.title}：${m.formula}` : m.formula))
          .join("\n"),
      ),
      ...detail(
        "与官方的差别",
        result.diff?.changes.map((c) => c.description.replace(/^[+~-] /, "")).join("\n"),
      ),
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
    return {
      title: `归档视图「${view.title}」`,
      details: detail("影响", "不再出现在列表里，也不能再添加到看板。"),
    };
  }
  const { input: save } = change;
  await kernel.views.prepareSave(p, save);
  const payload = await kernel.cards.getCrystalPayload(p, save.run_id);
  const title = save.title ?? payload.title;
  const live = save.vintage_mode === "latest" && save.clock_mode === "relative";
  return {
    title: `存为视图「${title}」`,
    details: [
      ...(payload.title === title ? [] : detail("来自卡片", payload.title)),
      ...detail("更新方式", live ? "随数据更新" : "固定不变"),
      ...detail("谁能看", VISIBILITY[save.visibility]),
      ...detail("说明", save.description),
      ...(payload.view_spec.metrics.some((m) => isSyntheticMetricId(m.unit_id))
        ? detail("同时", "把这张卡片的计算方法存为我的指标")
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
  if (input.action === "archive")
    return {
      title: `归档看板「${board!.title}」`,
      details: detail(
        "影响",
        "从列表中消失，共享成员也打不开，且无法在控制台恢复。其中的视图不受影响。",
      ),
    };
  if (input.action === "freeze_report")
    return {
      title: `把看板「${board!.title}」冻结为定稿汇报`,
      details: detail("影响", "口径、数据和时点都不再变化，且无法改回经营看板。"),
    };
  const preset = board?.preset ?? input.preset ?? "dashboard";
  const visibility = board?.visibility ?? input.visibility ?? "private";
  const tiles: string[] = [];
  for (const tile of input.tiles ?? []) {
    if (tile.run_id) {
      await kernel.views.prepareTile(p, { run_id: tile.run_id, visibility }, preset);
      tiles.push((await kernel.cards.getCrystalPayload(p, tile.run_id)).title);
    } else if (tile.view_id) {
      const view = await kernel.views.getArtifact(p, tile.view_id);
      boards.checkArtifact(view, visibility, preset);
      tiles.push(view.title);
    } else tiles.push("文字说明");
  }
  // A view is run again for each viewer; text is not, so whoever approves it answers for its reach.
  const sharesText = visibility === "shared" && (!board || input.tiles?.some((t) => t.markdown));
  return {
    title: board ? `向看板「${board.title}」添加 ${tiles.length} 项` : `新建看板「${input.title}」`,
    details: [
      ...detail("类型", PRESET[preset]),
      ...detail("谁能看", VISIBILITY[visibility]),
      ...detail("说明", input.description),
      ...detail("内容", tiles.join("、")),
      ...(sharesText
        ? detail(
            "注意",
            "看板中的文字会按原文向所有查看者展示，不会按查看者的组织或敏感域权限重新裁剪，请确认不含越权数据。",
          )
        : []),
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
    title: `存为官方指标「${input.title}」`,
    details: [
      ...detail("业务标识", input.id),
      ...detail("来自我的指标", unit.title),
      ...detail("业务域", input.domain),
      ...detail("校验用例", input.assertions.map((a) => a.description).join("\n")),
    ],
  };
}
