import { pendingCommand } from "./slash";
import { autoUpdate, flip, offset, shift, size, useFloating } from "@floating-ui/react-dom";
import type { Editor, ChainedCommands, Range, EditorEvents } from "@tiptap/core";
import { DragHandle } from "@tiptap/extension-drag-handle-react";
import type { Node } from "@tiptap/pm/model";
import { TextSelection } from "@tiptap/pm/state";
import { EditorContent, useEditorState } from "@tiptap/react";
import { BubbleMenu } from "@tiptap/react/menus";
import {
  BoldIcon,
  ChartColumnIcon,
  CodeIcon,
  GripVerticalIcon,
  Heading1Icon,
  Heading2Icon,
  ItalicIcon,
  ListIcon,
  ListOrderedIcon,
  MinusIcon,
  PlusIcon,
  QuoteIcon,
  StrikethroughIcon,
  TypeIcon,
  type LucideIcon,
} from "lucide-react";
import { Fragment, type KeyboardEvent, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {
  isComposingKey,
  CaretMenuItem,
  CaretMenu,
  Button,
  Menu,
  MenuItem,
  MenuPopup,
  MenuTrigger,
  MenuSeparator,
  Toolbar,
  ToolbarButton,
} from "#/ui/index";

type Command = {
  name: string;
  keywords: string;
  icon: LucideIcon;
  apply?: (chain: ChainedCommands) => ChainedCommands;
};
const textCommands: Command[] = [
  { name: "正文", keywords: "text paragraph", icon: TypeIcon, apply: (c) => c.setParagraph() },
  {
    name: "标题",
    keywords: "h1 heading",
    icon: Heading1Icon,
    apply: (c) => c.setHeading({ level: 1 }),
  },
  {
    name: "小标题",
    keywords: "h2 heading",
    icon: Heading2Icon,
    apply: (c) => c.setHeading({ level: 2 }),
  },
  { name: "列表", keywords: "bullet list", icon: ListIcon, apply: (c) => c.toggleBulletList() },
  {
    name: "编号列表",
    keywords: "ordered list",
    icon: ListOrderedIcon,
    apply: (c) => c.toggleOrderedList(),
  },
  { name: "引用", keywords: "quote", icon: QuoteIcon, apply: (c) => c.toggleBlockquote() },
  { name: "分隔线", keywords: "divider hr", icon: MinusIcon, apply: (c) => c.setHorizontalRule() },
];
const withView: Command[] = [
  { name: "数据视图", keywords: "chart view 图表 指标", icon: ChartColumnIcon },
  ...textCommands,
];
const marks = [
  ["bold", "加粗", BoldIcon],
  ["italic", "斜体", ItalicIcon],
  ["strike", "删除线", StrikethroughIcon],
  ["code", "行内代码", CodeIcon],
] as const;
type Props = { editor: Editor; onView?: (after?: number) => void };

function commands(editor: Editor, views: boolean) {
  const match = pendingCommand(editor);
  if (!match) return null;
  const items = (views ? withView : textCommands).filter((c) =>
    `${c.name} ${c.keywords}`.includes(match.query),
  );
  return items.length ? { match, items } : null;
}

/** The unfinished query belongs to the menu. Neither autosave nor conflict copies publish it. */
export function documentContent(editor: Editor, views = true) {
  const active = commands(editor, views);
  if (!active) return editor.state.doc;
  const { from, to } = active.match;
  return editor.state.tr.delete(from, to).doc;
}

export function dismissCommand(editor: Editor, views = true) {
  const active = commands(editor, views);
  if (active) editor.chain().deleteRange(active.match).setMeta("addToHistory", false).run();
}

// Moving the caret out of a partial command can commit literal text without changing
// the ProseMirror document. Observe that same projection in both editors.
export function useProseUpdate(views: boolean, publish: (editor: Editor, doc: Node) => void) {
  const previous = useRef<Node | null>(null);
  return ({ editor, transaction }: EditorEvents["transaction"]) => {
    const before = previous.current ?? transaction.before;
    const doc = documentContent(editor, views);
    previous.current = doc;
    if (!transaction.getMeta("preventUpdate") && !doc.eq(before)) publish(editor, doc);
  };
}

function SlashMenu({
  editor,
  items,
  range,
  selected,
  choose,
  highlight,
}: {
  editor: Editor;
  items: Command[];
  range: Range;
  selected: number;
  highlight: (index: number) => void;
  choose: (command: Command) => void;
}) {
  const { refs, floatingStyles } = useFloating({
    strategy: "fixed",
    placement: "bottom-start",
    middleware: [
      offset(8),
      flip({ padding: 12 }),
      size({
        padding: 12,
        apply({ availableHeight, availableWidth, elements }) {
          elements.floating.style.setProperty(
            "--available-height",
            `${Math.max(0, availableHeight)}px`,
          );
          elements.floating.style.setProperty(
            "--available-width",
            `${Math.max(0, availableWidth)}px`,
          );
        },
      }),
      // Fit on the chosen side first. During keyboard scrolling the caret can leave the viewport.
      shift({ padding: 12, crossAxis: true }),
    ],
    whileElementsMounted: autoUpdate,
  });
  const { from } = range;
  const { setReference, setFloating } = refs;
  useLayoutEffect(() => {
    setReference({
      contextElement: editor.view.dom,
      getBoundingClientRect() {
        if (editor.isDestroyed || from > editor.state.doc.content.size) return new window.DOMRect();
        const { left, top, bottom } = editor.view.coordsAtPos(from);
        return new window.DOMRect(left, top, 0, bottom - top);
      },
    });
  }, [editor, from, setReference]);
  return createPortal(
    <CaretMenu ref={setFloating} label="插入内容" style={floatingStyles}>
      {items.map((item, i) => (
        <CaretMenuItem
          key={item.name}
          label={item.name}
          icon={<item.icon aria-hidden />}
          divider={i > 0 && !items[i - 1]?.apply}
          active={i === selected}
          onHighlight={() => highlight(i)}
          onPick={() => choose(item)}
        />
      ))}
    </CaretMenu>,
    document.body,
  );
}

// The clipping parent can be a resizable side panel. Keep the grip available
// in a narrow gutter and leave the plus command accessible through /.
const handlePosition = {
  placement: "left-start" as const,
  middleware: [
    size({
      apply({ availableWidth, elements }) {
        const grip = elements.floating;
        grip.classList.toggle("compact-grip", availableWidth < 48);
        grip.style.maxWidth = `${Math.max(0, availableWidth)}px`;
      },
    }),
  ],
};

function BlockHandle({ editor, onView }: Props) {
  const after = useRef<number>(0);
  const target = useRef<number>(0);
  function insert(command: Command) {
    const pos = target.current;
    if (pos > editor.state.doc.content.size) return;
    if (!command.apply) return onView?.(pos);
    const chain = editor
      .chain()
      .focus()
      .insertContentAt(pos, { type: "paragraph" })
      .setTextSelection(pos + 1);
    command.apply(chain).run();
  }
  return (
    <DragHandle
      editor={editor}
      computePositionConfig={handlePosition}
      className="flex w-max items-center gap-0.5 pr-1 pt-0.5 text-tertiary [&.compact-grip]:pr-0 [&.compact-grip>button]:hidden"
      onNodeChange={({ node, pos }) => {
        if (node) after.current = pos + node.nodeSize;
      }}
    >
      <Menu
        onOpenChange={(open) => {
          if (open) target.current = after.current;
          editor.commands.setMeta("lockDragHandle", open);
        }}
      >
        <MenuTrigger
          render={
            <Button
              size="icon-xs"
              variant="tertiary-subtle"
              title="在下方插入"
              aria-label="在下方插入"
            />
          }
        >
          <PlusIcon aria-hidden="true" />
        </MenuTrigger>
        <MenuPopup align="start" finalFocus={false}>
          {(onView ? withView : textCommands).map((command) => (
            <Fragment key={command.name}>
              <MenuItem icon={<command.icon />} onClick={() => insert(command)}>
                {command.name}
              </MenuItem>
              {!command.apply && <MenuSeparator />}
            </Fragment>
          ))}
        </MenuPopup>
      </Menu>
      <span
        aria-label="拖动区块"
        role="img"
        className="inline-flex h-6 w-5 cursor-grab items-center justify-center rounded-md hover:bg-trans-5 active:cursor-grabbing"
        title="拖动位置"
      >
        <GripVerticalIcon aria-hidden="true" className="size-4" />
      </span>
    </DragHandle>
  );
}

function FormatBar({ editor }: Props) {
  const active = useEditorState({
    editor,
    selector: ({ editor }) => marks.map(([name]) => editor.isActive(name)),
  });
  return (
    <BubbleMenu
      editor={editor}
      updateDelay={100}
      shouldShow={({ editor, state }) =>
        editor.isEditable &&
        editor.isFocused &&
        state.selection instanceof TextSelection &&
        !state.selection.empty
      }
      options={{ offset: 8, flip: { padding: 12 }, shift: { padding: 12 } }}
      className="z-20"
    >
      <Toolbar aria-label="文字格式">
        {marks.map(([mark, label, Icon], i) => (
          <ToolbarButton
            key={mark}
            label={label}
            icon={<Icon aria-hidden />}
            aria-pressed={active[i]}
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => editor.chain().focus().toggleMark(mark).run()}
          />
        ))}
      </Toolbar>
    </BubbleMenu>
  );
}

export function ProseSurface({ editor, onView }: Props) {
  const active = useEditorState({
    editor,
    selector: ({ editor }) =>
      editor.isFocused && editor.isEditable ? commands(editor, !!onView) : null,
  });
  const match = active?.match;
  const items = active?.items ?? [];
  const [focus, setFocus] = useState({ index: 0, query: "" });
  const from = match?.from;
  const query = match?.query ?? "";
  useLayoutEffect(() => {
    if (from === undefined) {
      setFocus({ index: 0, query: "" });
    }
  }, [from]);

  const index = focus.query === query && focus.index < items.length ? focus.index : 0;
  function choose(command: Command) {
    if (!match) return;
    dismissCommand(editor, !!onView);
    if (command.apply) command.apply(editor.chain().focus()).run();
    else onView?.();
  }
  function onKey(event: KeyboardEvent) {
    // Safari can report the final IME key after compositionend. Leave its native
    // action intact, but don't let the editor keymap split a paragraph on Enter.
    if (isComposingKey(event)) {
      event.stopPropagation();
      return;
    }
    if (!items.length || editor.view.composing) return;
    switch (event.key) {
      case "ArrowDown":
        setFocus({ index: (index + 1) % items.length, query });
        break;
      case "ArrowUp":
        setFocus({ index: (index + items.length - 1) % items.length, query });
        break;
      case "Enter":
        choose(items[index] ?? items[0]!);
        break;
      case "Escape":
        dismissCommand(editor, !!onView);
        break;
      default:
        return;
    }
    event.stopPropagation();
    event.preventDefault();
  }
  return (
    <div className="relative min-w-0" onKeyDownCapture={onKey}>
      <EditorContent editor={editor} />
      {editor.schema.nodes.viewBlock ? <BlockHandle editor={editor} onView={onView} /> : null}
      <FormatBar editor={editor} />
      {match && items.length > 0 ? (
        <SlashMenu
          editor={editor}
          range={match}
          items={items}
          selected={index}
          choose={choose}
          highlight={(index) => setFocus({ index, query })}
        />
      ) : null}
    </div>
  );
}
