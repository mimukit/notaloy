import { history, historyKeymap, insertNewline, standardKeymap } from "@codemirror/commands";
import { EditorState } from "@codemirror/state";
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
  /** Puts another text in the editor, without a way to undo it. The cursor stays near its place. */
  load(text: string): void;
}

export async function loadMarkdown(): Promise<Markdown> {
  return new Markdown(await WebAssembly.compileStreaming(fetch("/markdown.wasm")));
}

export function createEditor({ parent, markdown, text, readOnly = false, onChange }: EditorOptions): Editor {
  const nonce = document.querySelector<HTMLMetaElement>("meta[name=style-nonce]")?.content ?? "";
  const extensions = [
    // As in the Mac app, a new line starts at the margin.
    keymap.of([{ key: "Enter", run: insertNewline, shift: insertNewline }, ...standardKeymap, ...historyKeymap]),
    history(),
    marks(markdown),
    EditorView.lineWrapping,
    EditorView.cspNonce.of(nonce),
    EditorView.contentAttributes.of({ "aria-label": "Note" }),
    EditorState.readOnly.of(readOnly),
    EditorView.editable.of(!readOnly),
    EditorView.updateListener.of((update) => {
      if (update.docChanged) onChange?.();
    }),
  ];
  const stateOf = (note: string, cursor: number) => {
    const { doc, extension } = documentOf(note);
    return EditorState.create({ doc, selection: { anchor: Math.min(cursor, doc.length) }, extensions: [extension, extensions] });
  };
  const view = new EditorView({ parent, state: stateOf(text, 0) });
  return {
    view,
    text: () => textOf(view.state),
    load: (note) => view.setState(stateOf(note, view.state.selection.main.head)),
  };
}
