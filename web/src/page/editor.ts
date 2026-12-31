import { history, historyKeymap, insertNewline, standardKeymap } from "@codemirror/commands";
import { type ChangeSpec, Compartment, EditorState, type Text, Transaction } from "@codemirror/state";
import { EditorView, keymap } from "@codemirror/view";
import { Markdown } from "../shared/markdown.ts";
import { documentOf, textOf } from "./line-endings.ts";
import { marks } from "./marks.ts";

export interface EditorOptions {
  parent: HTMLElement;
  markdown: Markdown;
  text: string;
  /** For an old version: no cursor, and no marks. */
  readOnly?: boolean;
  /** Runs after each change by the user. */
  onChange?: () => void;
}

export interface Editor {
  readonly view: EditorView;
  /** The note, with its own line breaks. */
  text(): string;
  /** Puts another text in the editor, without a way to undo it and without `onChange`. The cursor stays in its place. */
  load(text: string): void;
}

export async function loadMarkdown(): Promise<Markdown> {
  return new Markdown(await WebAssembly.compileStreaming(fetch("/markdown.wasm")));
}

/** The second half of an emoji, a vowel sign or a joiner: a cursor never stands before one. */
const goesOn = (unit = "") => /^[\p{M}\p{Join_Control}\uDC00-\uDFFF]$/u.test(unit);

/** The one place where two documents differ. A smaller change leaves the cursor and the page alone. */
function difference(before: Text, after: Text): ChangeSpec {
  const [old, now] = [before.toString(), after.toString()];
  let from = 0;
  let to = old.length;
  let end = now.length;
  while (from < to && from < end && old[from] === now[from]) from++;
  while (to > from && end > from && old[to - 1] === now[end - 1]) {
    to--;
    end--;
  }
  while (from > 0 && (goesOn(old[from]) || goesOn(now[from]))) from--;
  while (goesOn(old[to])) {
    to++;
    end++;
  }
  return { from, to, insert: after.slice(from, end) };
}

export function createEditor({ parent, markdown, text, readOnly = false, onChange }: EditorOptions): Editor {
  const nonce = document.querySelector<HTMLMetaElement>("meta[name=style-nonce]")?.content ?? "";
  const undo = new Compartment();
  const { doc, extension } = documentOf(text);
  const extensions = [
    // As in the Mac app, a new line starts at the margin.
    keymap.of([{ key: "Enter", run: insertNewline, shift: insertNewline }, ...standardKeymap, ...historyKeymap]),
    undo.of(history()),
    extension,
    marks(markdown),
    EditorView.lineWrapping,
    // The header and the line with the state cover the top of the page.
    EditorView.scrollMargins.of(() => ({ top: 80, bottom: 40 })),
    EditorView.cspNonce.of(nonce),
    EditorView.contentAttributes.of({ "aria-label": "Note" }),
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    EditorView.updateListener.of((update) => {
      if (update.docChanged && !update.transactions.some((tr) => tr.annotation(Transaction.remote))) onChange?.();
    }),
  ];
  const view = new EditorView({ parent, state: EditorState.create({ doc, extensions }) });
  // In Chrome on Android, CodeMirror waits one frame with Enter and drops it when another key comes first. That wait is
  // for browsers without EditContext, where the input method works on the page. This listener runs before that code.
  view.dom.addEventListener(
    "keydown",
    (event) => {
      const usesContext = !!(view.contentDOM as { editContext?: unknown }).editContext;
      if (!usesContext || event.key !== "Enter" || event.isComposing || view.compositionStarted) return;
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      event.preventDefault();
      event.stopPropagation();
      insertNewline(view);
    },
    true,
  );
  return {
    view,
    text: () => textOf(view.state),
    load(note) {
      // Not `setState`: it does not tell the input method of Chrome on Android, and the next keys would be lost.
      const { doc, effect } = documentOf(note);
      const changes = difference(view.state.doc, doc);
      // Without its extension, the history forgets the undo steps of the old text.
      view.dispatch({ changes, effects: [effect, undo.reconfigure([])], annotations: Transaction.remote.of(true) });
      view.dispatch({ effects: undo.reconfigure(history()) });
    },
  };
}
