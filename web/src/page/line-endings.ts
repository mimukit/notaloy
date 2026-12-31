// CodeMirror keeps `\n` between lines and forgets what was there. This field remembers it, so that a note that nobody
// edited goes back to the server with the same bytes.
import { type EditorState, type Extension, type Range, RangeSet, RangeValue, StateEffect, StateField, Text } from "@codemirror/state";

const BREAK = /\r\n|\r|\n/g;

/** On the `\n` of a line break that is not the usual one of the note. */
class Break extends RangeValue {
  // Text that is typed next to the line break does not belong to it.
  override startSide = 1;
  override endSide = -1;
  constructor(readonly text: string) {
    super();
  }
  override eq(other: Break) {
    return this.text === other.text;
  }
}

interface Endings {
  /** The most frequent one. A new line gets it too. */
  usual: string;
  others: RangeSet<Break>;
}

const setEndings = StateEffect.define<Endings>();

const endings = StateField.define<Endings>({
  create: () => ({ usual: "\n", others: RangeSet.empty }),
  update(value, tr) {
    for (const effect of tr.effects) if (effect.is(setEndings)) return effect.value;
    return tr.docChanged && value.others.size ? { ...value, others: value.others.map(tr.changes) } : value;
  },
});

/** The document for a text, and its line breaks: for a new editor, and for one that has this extension already. */
export function documentOf(text: string): { doc: Text; extension: Extension; effect: StateEffect<unknown> } {
  const breaks = text.match(BREAK) ?? [];
  const count = (kind: string) => breaks.filter((b) => b === kind).length;
  const usual = ["\n", "\r\n", "\r"].reduce((best, kind) => (count(kind) > count(best) ? kind : best));
  const lines = text.split(BREAK);
  const others: Range<Break>[] = [];
  let at = 0;
  breaks.forEach((kind, i) => {
    at += lines[i]!.length;
    if (kind !== usual) others.push(new Break(kind).range(at, at + 1));
    at += 1;
  });
  const value = { usual, others: RangeSet.of(others) };
  return { doc: Text.of(lines), extension: endings.init(() => value), effect: setEndings.of(value) };
}

/** The text with its own line breaks. */
export function textOf(state: EditorState): string {
  const { usual, others } = state.field(endings);
  const text = state.doc.toString();
  if (usual === "\n" && !others.size) return text;
  const kept = new Map<number, string>();
  others.between(0, text.length, (from, to, value) => {
    // An edit can put other text in the place of the line break.
    if (to === from + 1) kept.set(from, value.text);
  });
  return text.replace(/\n/g, (_, at: number) => {
    const kind = kept.get(at) ?? usual;
    // After an edit, a `\r` can stand directly before a `\n`. Together they would be one line break, not two.
    return kind === "\r" && text[at + 1] === "\n" && (kept.get(at + 1) ?? usual) === "\n" ? "\r\n" : kind;
  });
}
