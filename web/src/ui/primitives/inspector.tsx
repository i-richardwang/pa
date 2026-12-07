import { PlusIcon } from "lucide-react";
import type * as React from "react";
import { useState } from "react";
import { cn } from "#/lib/cn";
import { BlockedHint } from "#/ui/primitives/hint";

const INSPECTOR_SECTION_CLASS =
  "border-trans-10 md:border-b-0.5 md:border-trans-10 border-b px-3 py-2.5 md:px-2.5 md:py-2 " +
  "group-data-[face=profile]/inspector:border-none group-data-[face=profile]/inspector:p-4 " +
  "group-data-[face=profile]/inspector:pb-0";

const SECTION_HEADER_ROW =
  "flex h-11 items-center justify-between pr-1 pl-2.5 md:h-8 md:pr-0 md:pl-2";
const SECTION_HEADER_TRIGGER = cn(
  SECTION_HEADER_ROW,
  "w-full cursor-pointer rounded-lg text-left md:rounded-md focus-visible:border-transparent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive-base",
);
const SECTION_HEADING =
  "flex h-full flex-1 items-center gap-2.5 font-book group-data-[face=profile]/inspector:font-medium";
const SECTION_ADD =
  "inline-flex size-8 items-center justify-center rounded-xl text-tertiary transition-colors hover:bg-trans-5 md:size-7 md:rounded-md md:hover:text-primary";
const SECTION_CONTENT = "mr-1.5 ml-8 md:mr-0 group-data-[face=profile]/inspector:mx-0";
const SECTION_RULE =
  "mx-2 hidden border-trans-10 border-b pt-4 md:border-b-0.5 md:border-trans-10 " +
  "group-data-[face=profile]/inspector:group-[&:not(:last-child)]/section:block";

// 6.5 = InspectorRow 图标宽 4 + 间距 2.5，用于子行与名称列对齐。
export const INSPECTOR_ROW_INDENT_CLASS = "ml-6.5";

function DisclosureTriangle({ expanded }: { expanded: boolean }): React.ReactElement {
  return (
    <svg
      aria-hidden="true"
      className={cn(
        "-ml-1.5 size-4 text-tertiary transition-transform duration-150 md:size-3 md:group-hover/panel-section-header:text-primary",
        expanded && "rotate-90",
      )}
      fill="currentColor"
      viewBox="0 0 12 12"
    >
      <path d="M4.5 2.75v6.5L9 6z" />
    </svg>
  );
}

/**
 * 右栏分节。传入 trigger 时整行标题就是选择器的触发按钮（尾部显示加号），
 * 由调用方把按钮交给弹层组件作为 render 元素；按钮以分节标题为可访问名称。
 */
export function InspectorSection({
  title,
  icon,
  blocked,
  actions,
  trigger,
  collapsible = false,
  defaultExpanded = true,
  children,
  contentClassName,
}: {
  title: string;
  icon?: React.ReactNode;
  blocked?: React.ReactNode;
  actions?: React.ReactNode;
  trigger?: (button: React.ReactElement) => React.ReactNode;
  collapsible?: boolean;
  defaultExpanded?: boolean;
  children?: React.ReactNode;
  contentClassName?: string;
}): React.ReactElement {
  const [expanded, setExpanded] = useState(defaultExpanded);
  const open = !collapsible || expanded;
  const iconSlot = icon ? (
    <span
      aria-hidden="true"
      className="flex shrink-0 items-center text-tertiary [&_svg]:size-5 md:[&_svg]:size-4"
      data-slot="inspector-section-icon"
    >
      {icon}
    </span>
  ) : null;
  const label = (
    <span className="flex min-w-0 items-center gap-1 pb-px">
      <span className="truncate">{title}</span>
      {blocked ? <BlockedHint reason={blocked} /> : null}
    </span>
  );
  const actionSlot = actions ? (
    <div className="flex gap-1 md:gap-0.5" data-slot="inspector-section-actions">
      {actions}
    </div>
  ) : null;

  let header: React.ReactNode;
  // 受限时不渲染触发按钮，改用静态标题行，原因提示按钮才可悬停与聚焦。
  if (trigger && !blocked) {
    const triggerNode = trigger(
      <button
        aria-label={title}
        className={SECTION_HEADER_TRIGGER}
        data-slot="inspector-section-trigger"
        type="button"
      >
        <span className={SECTION_HEADING}>
          {iconSlot}
          <span className="truncate pb-px">{title}</span>
        </span>
        <span aria-hidden="true" className={SECTION_ADD}>
          <PlusIcon className="size-5 md:size-4" />
        </span>
      </button>,
    );
    header = actionSlot ? (
      <div className="flex items-center" data-slot="inspector-section-header">
        {triggerNode}
        {actionSlot}
      </div>
    ) : (
      triggerNode
    );
  } else {
    header = (
      <div
        className={cn("group/panel-section-header", SECTION_HEADER_ROW)}
        data-slot="inspector-section-header"
      >
        {collapsible ? (
          <button
            aria-expanded={expanded}
            className={cn(
              SECTION_HEADING,
              "group -ml-1 cursor-pointer rounded-md pl-1 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-interactive-base",
              blocked && "text-tertiary",
            )}
            onClick={() => setExpanded((value) => !value)}
            type="button"
          >
            {iconSlot}
            {label}
            <DisclosureTriangle expanded={expanded} />
          </button>
        ) : (
          <div className={cn("group", SECTION_HEADING, blocked && "text-tertiary")}>
            {iconSlot}
            {label}
          </div>
        )}
        {actionSlot}
      </div>
    );
  }

  return (
    <section className={cn("group/section", INSPECTOR_SECTION_CLASS)} data-slot="inspector-section">
      {header}
      {children ? (
        <div
          className={cn(SECTION_CONTENT, contentClassName)}
          data-slot="inspector-section-content"
          hidden={!open}
        >
          {children}
        </div>
      ) : null}
      <div aria-hidden="true" className={SECTION_RULE} data-slot="inspector-section-rule" />
    </section>
  );
}

export type InspectorFace = "settings" | "profile";

export function InspectorBody({
  face = "settings",
  children,
  className,
}: {
  face?: InspectorFace;
  children: React.ReactNode;
  className?: string;
}): React.ReactElement {
  return (
    <div
      className={cn(
        "group/inspector flex min-h-0 min-w-0 flex-1 flex-col overflow-y-auto pb-8",
        className,
      )}
      data-face={face}
      data-slot="inspector-body"
    >
      {children}
    </div>
  );
}

export function InspectorProfileCard({
  icon,
  title,
  description,
  action,
  children,
}: {
  icon?: React.ReactNode;
  title: React.ReactNode;
  description?: React.ReactNode;
  action?: React.ReactNode;
  children?: React.ReactNode;
}): React.ReactElement {
  return (
    <section className="mx-4 rounded-xl bg-surface-tertiary" data-slot="inspector-profile-card">
      <div className="p-5 pb-3">
        {icon || action ? (
          <div className="flex h-8 items-center justify-between gap-2">
            <span aria-hidden="true" className="flex items-center text-secondary [&_svg]:size-5">
              {icon}
            </span>
            {action}
          </div>
        ) : null}
        <h2 className="break-words font-medium text-lg text-primary">{title}</h2>
        {description !== undefined ? (
          <p className="pt-1 text-secondary text-xs leading-5">{description || "—"}</p>
        ) : null}
      </div>
      {children ? (
        <div className="flex flex-col pr-5 pb-3 pl-3" data-slot="inspector-profile-facts">
          {children}
        </div>
      ) : null}
    </section>
  );
}

export function InspectorRow({
  icon,
  label,
  blocked,
  actions,
  onClick,
  actionLabel,
  children,
}: {
  icon?: React.ReactNode;
  label: React.ReactNode;
  blocked?: React.ReactNode;
  actions?: React.ReactNode;
  onClick?: () => void;
  /** 行可点击时按钮的可访问名称，说明点击做什么，如「编辑 在职人数」；默认读行内文字。 */
  actionLabel?: string;
  children?: React.ReactNode;
}): React.ReactElement {
  const box = cn(
    "flex min-h-11 min-w-0 grow items-center justify-between gap-3 rounded-md px-2 text-left text-xs md:min-h-8",
    onClick && "pa-focus cursor-pointer hover:bg-trans-5",
  );
  const name = (
    <span className="flex min-w-0 grow items-center gap-2.5">
      {icon ? (
        <span
          className="flex shrink-0 items-center text-tertiary [&_svg]:size-4"
          data-slot="inspector-row-icon"
        >
          {icon}
        </span>
      ) : null}
      <span
        className={cn(
          "min-w-0 truncate leading-5",
          blocked ? "text-tertiary" : "group-data-[face=settings]/inspector:text-secondary",
        )}
        title={typeof label === "string" ? label : undefined}
      >
        {label}
      </span>
      {blocked ? <BlockedHint reason={blocked} /> : null}
    </span>
  );
  const value = children ? (
    <span
      className={cn(
        "flex max-w-3/5 min-w-0 items-center justify-end gap-1 py-1",
        typeof children !== "string" && "shrink-0",
      )}
    >
      {typeof children === "string" ? (
        <span className="min-w-0 truncate text-secondary text-2xs" title={children}>
          {children}
        </span>
      ) : (
        children
      )}
    </span>
  ) : null;
  const inner = onClick ? (
    <button
      aria-label={actionLabel}
      className={box}
      data-slot="inspector-row-box"
      onClick={onClick}
      type="button"
    >
      {name}
      {value}
    </button>
  ) : (
    <div className={box} data-slot="inspector-row-box">
      {name}
      {value}
    </div>
  );
  return (
    <div
      className="flex min-w-0 items-center gap-0.5 group-data-[face=profile]/inspector:py-0.5"
      data-slot="inspector-row"
    >
      {inner}
      {actions ? <div className="flex shrink-0 items-center gap-0.5">{actions}</div> : null}
    </div>
  );
}

// 右栏顶栏：左侧放文字页签或标题，右侧放收起等图标按钮；无底部分隔线。
export function InspectorHeader({
  children,
  actions,
}: {
  children: React.ReactNode;
  actions?: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className="flex h-16 shrink-0 items-center px-3.5 text-primary md:h-titlebar md:pr-3 md:pl-2.5"
      data-slot="inspector-header"
    >
      <div className="min-w-0 flex-1 truncate px-2 pb-0.5 font-medium text-lg md:text-sm">
        {children}
      </div>
      {actions}
    </div>
  );
}

// 右栏无标题的整行区块，如图型分段条与图型回退提示；首个区块紧贴顶栏。
export function InspectorStrip({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <section
      className="border-trans-10 border-b p-3 first:pt-0 md:border-b-0.5"
      data-slot="inspector-strip"
    >
      {children}
    </section>
  );
}

// 轴框：描边框内逐行列出轴名与就地选择，如透视表的行与列。
export function InspectorAxisBox({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div
      className="grow divide-y divide-trans-10 rounded-xl border border-trans-10 bg-surface-primary px-3 md:rounded-lg"
      data-slot="inspector-axis-box"
    >
      {children}
    </div>
  );
}

export function InspectorAxisRow({
  label,
  children,
}: {
  label: string;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div className="flex justify-between py-1.5 md:py-1" data-slot="inspector-axis-row">
      <div className="mt-1.75 mb-0.5 w-[27%] pl-1 text-secondary md:mt-1.25 md:pl-0">{label}</div>
      <div className="-mr-1.5 max-w-[72%] flex-1 md:-mr-2 md:max-w-41.5 lg:max-w-45">
        {children}
      </div>
    </div>
  );
}

// 条件行：描边框住由多个就地控件组成的一条条件，如按结果数值筛选。
export function InspectorRuleRow({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div
      className="flex items-center gap-1 rounded-md border border-trans-10 p-1.5"
      data-slot="inspector-rule-row"
    >
      {children}
    </div>
  );
}

// 选项区：两列字段网格，字段标签在上、控件在下。
export function InspectorOptions({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div
      className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)] gap-x-4 gap-y-5 pt-2 pr-2 pb-3"
      data-slot="inspector-options"
    >
      {children}
    </div>
  );
}

export function InspectorField({
  label,
  blocked,
  wide = false,
  children,
}: {
  label: React.ReactNode;
  blocked?: React.ReactNode;
  wide?: boolean;
  children: React.ReactNode;
}): React.ReactElement {
  return (
    <div
      className={cn("flex min-w-0 flex-col gap-2", wide && "col-span-2")}
      data-slot="inspector-field"
    >
      <div className="flex min-w-0 items-center gap-1 text-tertiary text-xs md:text-2xs">
        <span className="truncate">{label}</span>
        {blocked ? <BlockedHint reason={blocked} /> : null}
      </div>
      {children}
    </div>
  );
}

// 选项区里的勾选组，换行排列。
export function InspectorChoices({ children }: { children: React.ReactNode }): React.ReactElement {
  return (
    <div className="flex flex-wrap gap-x-3 gap-y-2.5" data-slot="inspector-choices">
      {children}
    </div>
  );
}
