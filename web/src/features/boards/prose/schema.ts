import { Extension, type Editor, type Extensions, type JSONContent } from "@tiptap/core";
import { Document } from "@tiptap/extension-document";
import { Heading } from "@tiptap/extension-heading";
import { Paragraph } from "@tiptap/extension-paragraph";
import { Link } from "@tiptap/extension-link";
import { Placeholder } from "@tiptap/extension-placeholder";
import { TableKit } from "@tiptap/extension-table";
import { TaskItem } from "@tiptap/extension-task-item";
import { TaskList } from "@tiptap/extension-task-list";
import { Markdown } from "@tiptap/markdown";
import { Fragment, type Node } from "@tiptap/pm/model";
import { Plugin } from "@tiptap/pm/state";
import { StarterKit } from "@tiptap/starter-kit";
import { Tokenizer } from "marked";
import { sanitizeMarkdownUrl } from "#/ui/kit/text_markdown";
import { SlashCommand } from "./slash";
import { proseType } from "./typography";

// The reader treats raw HTML as text. Keep it out of Tiptap's HTML parser as well.
class PlainHTML extends Tokenizer {
  override html() {
    return undefined;
  }
  override tag() {
    return undefined;
  }
}

// Links are only actionable in the reader, which knows the provenance of each passage.
const TextLink = Link.extend({
  renderHTML() {
    return ["span", { class: "underline underline-offset-2" }, 0];
  },
  parseMarkdown(token, helpers) {
    const href = sanitizeMarkdownUrl(token.href ?? "");
    const content = helpers.parseInline(token.tokens ?? []);
    return href
      ? helpers.applyMark("link", content, { href, title: token.title ?? null })
      : content;
  },
}).configure({
  autolink: false,
  openOnClick: false,
  linkOnPaste: false,
  isAllowedUri: (href) => !!sanitizeMarkdownUrl(href),
});

const Writing = Extension.create({
  name: "writing",
  markdownTokenName: "image",
  parseMarkdown(token) {
    return { type: "text", text: token.text ? `[图片：${token.text}]` : "[图片]" };
  },
  addProseMirrorPlugins() {
    return [
      new Plugin({
        props: {
          handlePaste: (view, event) => {
            const data = event.clipboardData;
            if (
              !data ||
              data.getData("text/html") ||
              view.state.selection.$from.parent.type.spec.code
            )
              return false;
            const text = data.getData("text/plain");
            if (!text) return false;
            const nodes = parseProse(this.editor, text);
            // Keep normal text pastes native, including whitespace and inherited marks.
            if (
              nodes.every((n) => n.type === "paragraph" && !n.content?.some((c) => c.marks?.length))
            )
              return false;
            return this.editor.commands.insertContent(nodes);
          },
          attributes: {
            role: "textbox",
            "aria-label": "内容（支持 Markdown）",
            "aria-multiline": "true",
            class: `${proseType} min-h-12 outline-none [&>.tableWrapper]:overflow-x-auto [&_.is-empty[data-placeholder]]:before:pointer-events-none [&_.is-empty[data-placeholder]]:before:float-left [&_.is-empty[data-placeholder]]:before:h-0 [&_.is-empty[data-placeholder]]:before:text-tertiary [&_.is-empty[data-placeholder]]:before:content-[attr(data-placeholder)]`,
          },
        },
      }),
    ];
  },
});

export function proseExtensions(document = false): Extensions {
  return [
    document ? Document.extend({ content: "(block | view)+" }) : Document,
    StarterKit.configure({
      document: false,
      link: false,
      underline: false,
      trailingNode: false,
      heading: false,
      paragraph: false,
      bulletList: { HTMLAttributes: { class: "list-disc pl-5" } },
      orderedList: { HTMLAttributes: { class: "list-decimal pl-5" } },
      blockquote: {
        HTMLAttributes: { class: "my-3 border-trans-15 border-l-2 pl-3 text-secondary" },
      },
      horizontalRule: { HTMLAttributes: { class: "my-5 border-trans-10" } },
      bold: { HTMLAttributes: { class: "font-medium" } },
      code: { HTMLAttributes: { class: "rounded bg-trans-5 px-1 py-0.5 font-mono text-[0.85em]" } },
      codeBlock: {
        HTMLAttributes: {
          class: "my-3 overflow-x-auto rounded-lg bg-trans-5 px-3 py-2.5 text-2xs leading-5",
        },
      },
    }),
    Paragraph.extend({
      renderMarkdown(node, helpers, context) {
        // Inline escapes come from Tiptap. Escape line starts here, before containers
        // add their own list or quote prefixes, so literal text cannot become a block.
        return this.parent!(node, helpers, context)
          .replace(/^([ \t])/gm, (_, character: string) => `&#${character.charCodeAt(0)};`)
          .replace(/^([#+=-])/gm, "\\$1")
          .replace(/^(\d{1,9})([.)])(?=\s|$)/gm, "$1\\$2");
      },
      parseMarkdown(token, helpers) {
        if (token.tokens?.length === 1 && token.tokens[0].type === "image") {
          return helpers.createNode("paragraph", undefined, helpers.parseInline(token.tokens));
        }
        return this.parent!(token, helpers);
      },
    }),
    Heading.extend({
      parseHTML() {
        return [
          ...this.options.levels.map((level: number) => ({
            tag: `h${Math.min(6, level + 2)}[data-prose-level="${level}"]`,
            attrs: { level },
          })),
          ...(this.parent?.() ?? []),
        ];
      },
      renderHTML({ node, HTMLAttributes }) {
        return [
          `h${Math.min(6, node.attrs.level + 2)}`,
          { ...HTMLAttributes, "data-prose-level": node.attrs.level },
          0,
        ];
      },
    }),
    TextLink,
    TaskList,
    TaskItem.configure({
      nested: true,
      HTMLAttributes: { class: "flex gap-2 items-baseline [&>div]:flex-1" },
    }),
    TableKit.configure({
      table: {
        renderWrapper: true,
        HTMLAttributes: { class: "my-3 w-full border-collapse tabular-nums leading-5" },
      },
      tableHeader: {
        HTMLAttributes: {
          class:
            "border-trans-10 border-b py-1.5 pr-4 text-left font-book text-secondary whitespace-nowrap",
        },
      },
      tableCell: { HTMLAttributes: { class: "border-trans-10 border-b py-2 pr-4 align-top" } },
    }),
    Markdown.configure({ markedOptions: { gfm: true, tokenizer: new PlainHTML() } }),
    Writing,
    SlashCommand,
    Placeholder.configure({
      placeholder: ({ node }) =>
        node.type.name === "heading"
          ? "标题"
          : node.type.name === "paragraph"
            ? "输入正文，或按 / 选择内容"
            : "",
    }),
  ];
}

// An empty quote is legal Markdown. ProseMirror needs a child paragraph to place the caret.
function complete(node: Node): Node {
  if (node.isLeaf) return node;
  const children = Fragment.fromArray(node.children.map(complete));
  return node.type.createAndFill(node.attrs, children, node.marks) ?? node;
}

export function parseProse(editor: Editor, markdown: string): JSONContent[] {
  if (!markdown) return [];
  try {
    const parsed = editor.schema.nodeFromJSON(editor.markdown!.parse(markdown));
    if (parsed.childCount) {
      const valid = complete(parsed);
      valid.check();
      return valid.toJSON().content;
    }
  } catch {
    // Unsupported input remains editable as literal text. Never discard an existing passage.
  }
  return [{ type: "paragraph", content: [{ type: "text", text: markdown }] }];
}

function hasContent(node: JSONContent): boolean {
  return node.type === "horizontalRule" || !!node.text?.trim() || !!node.content?.some(hasContent);
}

// Blank list entries and headings are caret positions, not publishable Markdown.
// Retain blank table cells, interior paragraph spacing and a nested list's required first paragraph.
function publishable(nodes: JSONContent[], inItem = false): JSONContent[] {
  const first = nodes.findIndex(hasContent);
  if (first < 0) return [];
  const last = nodes.findLastIndex(hasContent);
  return nodes.flatMap((node, index) => {
    if (!hasContent(node)) {
      return node.type === "paragraph" &&
        ((index > first && index < last) || (inItem && index === 0))
        ? [node]
        : [];
    }
    const item = node.type === "listItem" || node.type === "taskItem";
    if (
      node.content &&
      (item ||
        node.type === "blockquote" ||
        node.type === "bulletList" ||
        node.type === "orderedList" ||
        node.type === "taskList")
    ) {
      return [{ ...node, content: publishable(node.content, item) }];
    }
    return [node];
  });
}

export function serializeProse(editor: Editor, nodes: JSONContent[]): string {
  return editor.markdown!.serialize({ type: "doc", content: publishable(nodes) }).trim();
}
