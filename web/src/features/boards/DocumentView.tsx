import type { BoardView } from "@pa/server/console-protocol";
import { Extension, Node } from "@tiptap/core";
import { Plugin, Selection } from "@tiptap/pm/state";
import {
  NodeViewWrapper,
  ReactNodeViewRenderer,
  useEditorState,
  type NodeViewProps,
} from "@tiptap/react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  Columns2Icon,
  Columns3Icon,
  MaximizeIcon,
  RectangleHorizontalIcon,
  Trash2Icon,
} from "lucide-react";
import { createContext, useContext } from "react";
import { cn } from "#/lib/cn";
import { MenuChoice, MenuItem, PopupSection, RowMenu, MenuRadioGroup } from "#/ui/index";
import { BoardTile } from "./BoardTile";
import type { BoardViewport } from "./board_model";
import { documentSpan } from "./document_layout";
import type { DocumentSession } from "./document_session";

export const DocumentContext = createContext<{
  session: DocumentSession;
  viewport: BoardViewport;
  board: BoardView;
} | null>(null);

function Figure({ node, editor, getPos, selected, updateAttributes, deleteNode }: NodeViewProps) {
  const { session, viewport, board } = useContext(DocumentContext)!;
  const tile = session.tile(node.attrs.localKey, board);
  const visible = tile?.kind === "artifact" && tile.available;
  const title = visible ? tile.artifact.title : "视图";
  const bounds = useEditorState({
    editor,
    selector: ({ editor }) => {
      const pos = getPos();
      const doc = editor.state.doc;
      if (pos === undefined || pos >= doc.content.size) return { up: false, down: false };
      const end = pos + node.nodeSize;
      const next = doc.resolve(end).nodeAfter;
      return {
        up: pos > 0,
        down:
          !!next &&
          !(next === doc.lastChild && next.type.name === "paragraph" && !next.content.size),
      };
    },
  });
  const move = (direction: -1 | 1) => {
    const pos = getPos();
    if (pos === undefined) return;
    const { doc, tr } = editor.state;
    const adjacent =
      direction < 0 ? doc.resolve(pos).nodeBefore : doc.resolve(pos + node.nodeSize).nodeAfter;
    if (!adjacent) return;
    const to = pos + adjacent.nodeSize * direction;
    tr.delete(pos, pos + node.nodeSize).insert(to, node);
    editor.view.dispatch(tr.setSelection(Selection.near(tr.doc.resolve(to))).scrollIntoView());
    editor.view.focus();
  };
  return (
    <NodeViewWrapper
      contentEditable={false}
      className={cn("group/figure relative rounded-xl", selected && "[&>section]:border-ink-2")}
    >
      {tile ? (
        <BoardTile
          tile={tile}
          boardId={session.base.id}
          viewport={viewport}
          preview
          flow
          editing={null}
          publication={undefined}
          presenting={false}
        />
      ) : (
        <div
          className="flex min-h-48 items-center justify-center rounded-xl bg-trough text-secondary text-caption"
          role="status"
        >
          正在恢复视图…
        </div>
      )}
      <div className="absolute top-2 right-2 z-10 rounded-lg bg-page opacity-0 focus-within:opacity-100 has-data-popup-open:opacity-100 group-hover/figure:opacity-100 pointer-coarse:opacity-100">
        <RowMenu label={`${title} 排版`} reveal="always">
          <MenuRadioGroup
            aria-label="图幅"
            value={node.attrs.span ?? "full"}
            onValueChange={(value) => updateAttributes({ span: value === "full" ? null : value })}
          >
            {(
              [
                ["通栏", "full", RectangleHorizontalIcon],
                ["宽幅", "wide", MaximizeIcon],
                ["二分之一宽", "half", Columns2Icon],
                ["三分之一宽", "third", Columns3Icon],
              ] as const
            ).map(([label, span, Icon]) => (
              <MenuChoice key={label} icon={<Icon />} value={span} closeOnClick>
                {label}
              </MenuChoice>
            ))}
          </MenuRadioGroup>
          <PopupSection>
            <MenuItem disabled={!bounds.up} icon={<ArrowUpIcon />} onClick={() => move(-1)}>
              上移
            </MenuItem>
            <MenuItem disabled={!bounds.down} icon={<ArrowDownIcon />} onClick={() => move(1)}>
              下移
            </MenuItem>
            {visible && (
              <MenuItem icon={<Trash2Icon />} onClick={deleteNode}>
                移出视图
              </MenuItem>
            )}
          </PopupSection>
        </RowMenu>
      </div>
    </NodeViewWrapper>
  );
}

export function documentNodes(session: DocumentSession, rejected: (reason: string) => void) {
  return [
    Extension.create({
      name: "documentSources",
      addGlobalAttributes() {
        return [
          {
            types: [
              "paragraph",
              "heading",
              "bulletList",
              "orderedList",
              "blockquote",
              "codeBlock",
              "horizontalRule",
              "table",
              "taskList",
            ],
            attributes: { origin: { default: null, rendered: false } },
          },
        ];
      },
      addProseMirrorPlugins() {
        return [
          new Plugin({
            appendTransaction(transactions, _previous, { doc, tr }) {
              if (
                doc.lastChild?.type.name === "viewBlock" &&
                transactions.some((t) => t.docChanged)
              )
                return tr.insert(doc.content.size, tr.doc.type.schema.nodes.paragraph!.create());
              return null;
            },
            filterTransaction(tr) {
              const issue = tr.docChanged && session.issue(tr.doc);
              if (!issue) return true;
              rejected(issue);
              return false;
            },
          }),
        ];
      },
    }),
    Node.create({
      name: "viewBlock",
      group: "view",
      atom: true,
      selectable: true,
      draggable: true,
      addAttributes() {
        return {
          localKey: { default: null, rendered: false },
          span: { default: null, rendered: false },
        };
      },
      // Clipboard HTML intentionally contains no data, reference, title, or live card markup.
      renderHTML() {
        return ["div", {}, "[数据视图]"];
      },
      addNodeView() {
        return ReactNodeViewRenderer(Figure, {
          attrs: ({ node }) => ({
            class: `node-viewBlock min-w-0 ${documentSpan(node.attrs.span)}`,
          }),
        });
      },
    }),
  ];
}

/** Stage the transaction without changing the editor until the server accepts the insertion. */
export function stageView(
  editor: import("@tiptap/core").Editor,
  session: DocumentSession,
  key: string,
  after?: number,
) {
  const { tr, schema, selection } = editor.state;
  const view = schema.nodes.viewBlock!.create({ localKey: key });
  if (after !== undefined) tr.insert(after, view);
  else {
    const { $from } = selection;
    if ($from.depth === 1 && $from.parent.isTextblock) {
      const from = $from.before(1);
      if (!$from.parent.content.size) tr.replaceWith(from, $from.after(1), view);
      else if ($from.parentOffset === 0) tr.insert(from, view);
      else if ($from.parentOffset === $from.parent.content.size) tr.insert($from.after(1), view);
      else tr.split($from.pos).insert($from.pos + 1, view);
    } else tr.insert($from.depth ? $from.after(1) : selection.from, view);
  }
  let end = -1;
  tr.doc.forEach((node, offset) => {
    if (node.attrs.localKey === key) end = offset + node.nodeSize;
  });
  if (end < 0) throw new Error("无法在此位置插入视图");
  session.stageSplit(editor, tr, key, end);
  if (!tr.doc.resolve(end).nodeAfter) tr.insert(end, schema.nodes.paragraph!.create());
  return tr.setSelection(Selection.near(tr.doc.resolve(end)));
}
