import type {
  CanonicalHybridUnit,
  MetricSql,
  Definition,
  DefinitionDiff,
} from "@pa/kernel/protocol";
import { DefinitionView, RecipeDiffView, viewOption } from "@pa/result-view";
import {
  boardLayout,
  type BoardTileChange,
  type BoardViewChange,
  type EditableField,
  type ViewFollows,
  type ViewOpening,
  type WriteChange,
} from "@pa/server/console-protocol";
import { type ReactElement, type ReactNode, useState } from "react";
import { copyText } from "#/lib/clipboard";
import { Button, MetaList, ScrollArea, TextMarkdown, Alert } from "#/ui/index";
import { duplicateTitles } from "../catalog";
import { CheckList } from "../CheckList";
import { VISIBILITY_OPTIONS } from "../choice_options";
import { BOARD_LAYOUT_LABELS } from "../labels";
import { PIN_LABELS } from "../saved_view";

type ChangeOf<K extends WriteChange["kind"]> = Extract<WriteChange, { kind: K }>;

const visibilityLabel = (value: "private" | "shared") =>
  VISIBILITY_OPTIONS.find((option) => option.value === value)?.label;

const FOLLOWS_LABELS = { live: "随数据更新", pinned: "固定不变" } as const;

/** How a view keeps up with what it was saved from, pin by pin where no one word covers it. */
function followsOf(follows: ViewFollows): { label: string; value: string }[] {
  if (follows.follows !== "custom")
    return [{ label: "更新方式", value: FOLLOWS_LABELS[follows.follows] }];
  return [
    { label: "口径", value: PIN_LABELS.logic[follows.logic_mode] },
    { label: "数据版本", value: PIN_LABELS.vintage[follows.vintage_mode] },
    { label: "观察时点", value: PIN_LABELS.clock[follows.clock_mode] },
  ];
}

/** What a view opens in, by name; nothing where the result decides. */
const openingOf = (opens?: ViewOpening) => opens && (opens.summary ?? viewOption(opens.view).label);

/** One part of a change under its own name. */
function Part({ title, children }: { title: string; children: ReactNode }): ReactElement {
  return (
    <section aria-label={title} className="flex flex-col gap-2 border-trans-10 border-t-0.5 pt-3">
      <h4 className="font-medium text-primary text-xs">{title}</h4>
      {children}
    </section>
  );
}

function MetricDefinition({
  title,
  head,
  sql,
  reading,
  diffs,
}: {
  title: string;
  head: CanonicalHybridUnit;
  sql?: MetricSql;
  reading: Definition;
  /** What it is compared with, by the name of that comparison. */
  diffs: readonly (readonly [string, DefinitionDiff | undefined])[];
}): ReactElement {
  const shown = diffs.flatMap(([name, diff]) =>
    diff && diff.equivalence !== "identical" ? [[name, diff] as const] : [],
  );
  return (
    <>
      {shown.map(([name, diff]) => (
        <Part key={name} title={name}>
          <RecipeDiffView diff={diff} reading={reading} />
        </Part>
      ))}
      <Part title="计算方式">
        <DefinitionView
          compact
          copyText={copyText}
          diff={shown[0]?.[1]}
          reading={reading}
          recipe={head}
          sql={sql}
          title={title}
        />
      </Part>
    </>
  );
}

type BoardRevision = Extract<ChangeOf<"board.write">, { revision: number }>;

function viewSummary(tile: BoardViewChange): string {
  return [
    openingOf(tile.opens),
    ...followsOf(tile).map(({ label, value }) =>
      tile.follows === "custom" ? `${label}：${value}` : value,
    ),
  ]
    .filter(Boolean)
    .join(" · ");
}

function RevisionView({
  tile,
  identify,
  visibility,
}: {
  tile: BoardViewChange;
  identify: boolean;
  visibility: BoardRevision["visibility"];
}) {
  const id = tile.view_id ?? tile.run_id;
  return (
    <>
      {tile.title}
      <span className="block text-caption text-secondary leading-5">
        {tile.view_id ? "引用已有视图" : `从卡片新建视图（${visibilityLabel(visibility)}）`} ·{" "}
        {viewSummary(tile)}
      </span>
      {identify && id && (
        <span className="block text-caption text-secondary leading-5">
          {tile.view_id ? "视图标识" : "来源运行"}{" "}
          <code className="select-all font-mono">{id}</code>
        </span>
      )}
    </>
  );
}

function RevisionPair({
  title,
  original,
  before,
  after,
}: {
  title: string;
  original: string;
  before: ReactNode;
  after: ReactNode;
}) {
  return (
    <Part title={title}>
      <dl className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-2 wrap-anywhere text-body leading-6">
        <dt className="text-caption text-secondary leading-6">{original}</dt>
        <dd className="whitespace-pre-wrap text-secondary">{before}</dd>
        <dt className="text-caption text-secondary leading-6">改为</dt>
        <dd className="whitespace-pre-wrap">{after}</dd>
      </dl>
    </Part>
  );
}

function BoardRevisions({ change }: { change: BoardRevision }) {
  const { tiles, replacements = [], order = [] } = change;
  const document = boardLayout(change) === "document";
  const duplicates = duplicateTitles(replacements.flatMap(({ before, after }) => [before, after]));
  const original = order.length ? "原" : "";
  const [showAll, setShowAll] = useState(false);
  const moved = order.filter(({ from, to }) => from !== to);
  const subset = order.length > 6 && moved.length < order.length;
  return (
    <>
      <p className="text-caption text-secondary leading-5 empty:hidden">
        {tiles.length > 0 && "正文中的数据未重新核对。"}
        {replacements.length > 0 && `替换仅影响本${document ? "报告" : "看板"}，原视图保持不变。`}
        {order.length > 0 && !document && "按现有格位调整顺序，格位大小不变。"}
        {change.visibility === "shared" &&
          (tiles.length > 0
            ? "共享正文对所有查看者可见，不随数据权限裁剪。"
            : "修改对所有查看者生效，数据仍按各自权限展示。")}
      </p>
      {tiles.map((edit) => (
        <RevisionPair
          key={`${edit.tile_id}:${edit.paragraph}`}
          title={
            document
              ? `${original}正文第 ${edit.position} 段`
              : `${original}第 ${edit.position} 项 · 第 ${edit.paragraph} 段`
          }
          original="原文"
          before={edit.before}
          after={edit.after}
        />
      ))}
      {replacements.map(({ tile_id, position, before, after }) => (
        <RevisionPair
          key={tile_id}
          title={`${original}第 ${position} 项 · 替换视图`}
          original="原视图"
          before={
            <RevisionView
              tile={before}
              identify={duplicates.has(before.title)}
              visibility={change.visibility}
            />
          }
          after={
            <RevisionView
              tile={after}
              identify={duplicates.has(after.title)}
              visibility={change.visibility}
            />
          }
        />
      ))}
      {order.length > 0 && (
        <Part title="调整后顺序">
          <ol className="flex flex-col gap-1.5 text-body tabular-nums leading-5">
            {(subset && !showAll ? moved : order).map(({ tile_id, title, from, to }) => (
              <li key={tile_id} className="grid grid-cols-[auto_minmax(0,1fr)_auto] gap-x-2">
                <span className="text-secondary">{to}.</span>
                <span className="wrap-anywhere">{title}</span>
                {from !== to && <span className="text-caption text-secondary">原第 {from} 项</span>}
              </li>
            ))}
          </ol>
          {subset && (
            <Button
              variant="tertiary-subtle"
              size="xs"
              className="-ml-2 self-start"
              aria-expanded={showAll}
              onClick={() => setShowAll(!showAll)}
            >
              {showAll
                ? "只看位置变化"
                : `另有 ${order.length - moved.length} 项位置不变，查看完整顺序`}
            </Button>
          )}
        </Part>
      )}
    </>
  );
}

function BoardTiles({ tiles }: { tiles: BoardTileChange[] }): ReactElement | null {
  const [showIds, setShowIds] = useState(false);
  if (tiles.length === 0) return null;
  const duplicates = duplicateTitles(tiles.filter((tile) => tile.kind === "view"));
  return (
    <Part title={`内容（${tiles.length} 项）`}>
      <ol className="flex flex-col gap-2">
        {tiles.map((tile, at) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: 次序就是看板上的次序，内容可以重复
          <li className="text-xs leading-5" key={at}>
            {tile.kind === "view" ? (
              <>
                <span className="mr-2 text-secondary">视图</span>
                {tile.title}
                {duplicates.has(tile.title) && (
                  <span className="ml-2 text-secondary">第 {at + 1} 项</span>
                )}
                <span className="ml-2 text-secondary">{viewSummary(tile)}</span>
                <span className="ml-2 text-secondary">{tile.view_id ? "引用" : "新建"}</span>
                {showIds && tile.view_id ? (
                  <code className="block select-all font-mono text-secondary wrap-anywhere">
                    {tile.view_id}
                  </code>
                ) : null}
              </>
            ) : (
              <ScrollArea className="h-auto max-h-64 rounded-lg bg-surface-secondary" scrollFade>
                <TextMarkdown byModel className="px-3 py-2.5" md={tile.content} />
              </ScrollArea>
            )}
          </li>
        ))}
      </ol>
      {tiles.some((tile) => tile.kind === "view" && tile.view_id) ? (
        <Button
          size="xs"
          variant="tertiary-subtle"
          className="self-start"
          aria-expanded={showIds}
          onClick={() => setShowIds((open) => !open)}
        >
          {showIds ? "收起视图标识" : "核对引用的视图标识"}
        </Button>
      ) : null}
    </Part>
  );
}

function Consequences({
  target,
  consequences,
}: {
  target: string;
  consequences: readonly string[];
}): ReactElement {
  return (
    <div className="flex flex-col gap-1.5 text-xs leading-5">
      <p className="font-book text-primary">{target}</p>
      <ul className="flex list-disc flex-col gap-0.5 pl-4">
        {consequences.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    </div>
  );
}

/** The wording a change stores, for the fields its reader may word differently. */
export function wordingOf(change: WriteChange): Record<EditableField, string> {
  const description =
    change.kind === "metric.certify"
      ? change.as.description
      : "description" in change
        ? change.description
        : undefined;
  return { title: change.title, description: description ?? "" };
}

/** What confirming a write stores, in full, so that nothing is approved unseen. */
export function ProposalChange({
  change,
  editing,
}: {
  change: WriteChange;
  /** Its wording is in fields of its own, which take the place of the lines here. */
  editing: boolean;
}): ReactElement {
  const description = {
    label: "说明",
    value:
      editing && change.editable.includes("description") ? null : wordingOf(change).description,
  };
  switch (change.kind) {
    case "metric.define":
      return (
        <>
          <MetaList
            className="empty:hidden"
            items={[{ label: "业务域", value: change.domain }, description]}
          />
          {change.revised && !change.revision_diff ? (
            <p className="text-secondary text-xs">上一版本当前无权查看，以下为新版本的完整定义</p>
          ) : null}
          <MetricDefinition
            diffs={[
              ["与上一版的差异", change.revision_diff],
              ["与原指标的差异", change.parent_diff],
            ]}
            head={change.head}
            sql={change.sql}
            reading={change.reading}
            title={change.title}
          />
        </>
      );
    case "metric.certify":
      return (
        <>
          <MetaList
            items={[
              {
                label: "名称",
                value: editing && change.editable.includes("title") ? null : change.as.title,
              },
              { label: "业务标识", value: <code className="font-mono">{change.as.id}</code> },
              { label: "版本", value: change.as.version },
              { label: "业务域", value: change.as.domain },
              description,
            ]}
          />
          <MetricDefinition
            diffs={[["与原指标的差异", change.diff]]}
            head={change.head}
            sql={change.sql}
            reading={change.reading}
            title={change.title}
          />
          <Part title="核对基准">
            <CheckList
              evidence={change.evidence}
              params={change.head.params ?? []}
              reading={change.reading}
            />
          </Part>
        </>
      );
    case "view.save":
      return (
        <>
          <MetaList
            items={[
              { label: "来自卡片", value: change.source_title },
              { label: "展示方式", value: openingOf(change.opens) },
              ...followsOf(change),
              { label: "谁能看", value: visibilityLabel(change.visibility) },
              description,
            ]}
          />
          {change.comparison_dropped ? (
            <Alert
              tone="warning"
              role="alert"
              title="原卡片的一次性诊断对比无法随视图持久化，保存后仅保留当前侧主结果"
            />
          ) : null}
        </>
      );
    case "board.write":
      if ("revision" in change) return <BoardRevisions change={change} />;
      return (
        <>
          <MetaList
            items={[
              {
                label: "类型",
                value:
                  BOARD_LAYOUT_LABELS[boardLayout(change)] +
                  (change.preset === "report" ? " · 已定稿" : ""),
              },
              { label: "谁能看", value: visibilityLabel(change.visibility) },
              description,
            ]}
          />
          {change.unscoped_text ? (
            <Alert
              tone="warning"
              role="alert"
              title="团队共享看板的标题、说明与文字内容会按原文向所有查看者展示，不随权限裁剪，请确认不含越权数据"
            />
          ) : null}
          <BoardTiles tiles={change.tiles} />
        </>
      );
    case "archive":
      return <Consequences consequences={change.consequences} target={change.target_title} />;
    case "freeze":
      return <Consequences consequences={change.consequences} target={change.board_title} />;
  }
}
