import { Extension, type Editor } from "@tiptap/core";
import { Plugin, PluginKey, type EditorState } from "@tiptap/pm/state";

type Slash = { from: number; to: number; query: string };
const slash = new PluginKey<Slash | null>("writingCommand");

// A command starts with a freshly typed slash. A cursor visiting old text never starts one.
// Inside a sentence the bare shortcut can open the picker, but a word after it is prose.
function typedCommand(state: EditorState, previous: Slash | null): Slash | null {
  const { empty, $from } = state.selection;
  if (!empty || !$from.parent.isTextblock || $from.parent.type.spec.code) return null;
  const end = $from.parentOffset;
  const before = $from.parent.textBetween(Math.max(0, end - 19), end, undefined, "\uFFFC");
  const match = /[/／]([^\s/／]{0,16})$/u.exec(before);
  if (!match) return null;
  const from = $from.pos - match[0].length;
  const query = match[1]!.toLowerCase();
  if (query && previous?.from !== from) return null;
  const prefix = before.slice(0, match.index);
  if (prefix && !/\s$/u.test(prefix)) {
    if (query || end === $from.parent.content.size || /[\w/／:]$/u.test(prefix)) return null;
  }
  return { from, to: $from.pos, query };
}

export const SlashCommand = Extension.create({
  name: "writingCommand",
  addProseMirrorPlugins() {
    return [
      new Plugin<Slash | null>({
        key: slash,
        state: {
          init: () => null,
          apply(tr, previous, _old, state) {
            if (!tr.docChanged) return tr.selectionSet ? null : previous;
            if (tr.getMeta("paste") || tr.getMeta("preventUpdate")) return null;
            const command = typedCommand(state, previous);
            if (!command || previous?.from === command.from) return command;
            // Deleting text next to a literal slash must not turn it into a command.
            return tr.mapping.invert().mapResult(command.from).deleted ? command : null;
          },
        },
      }),
    ];
  },
});

export function pendingCommand(editor: Editor) {
  return slash.getState(editor.state) ?? null;
}
