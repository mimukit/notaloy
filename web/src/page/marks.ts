// Draws the Markdown of a note and hides its marks outside the cursor's line. The text itself never changes here.
// The rules are those of native/editor.m and native/layout.m.
import { type ChangeDesc, type EditorState, type Range, type Text } from "@codemirror/state";
import { Decoration, type DecorationSet, EditorView, ViewPlugin, type ViewUpdate, WidgetType } from "@codemirror/view";
import { Flag, Kind, type Markdown } from "../shared/markdown.ts";

const isTask = (kind: number) => kind === Kind.TASK || kind === Kind.TASK_DONE;
const isList = (kind: number) => kind === Kind.LIST || isTask(kind);
const isCode = (kind: number) => kind >= Kind.CODE_LINE;
const isHeading = (kind: number) => kind >= 1 && kind <= 6;
const leavesOpen = (kind: number | undefined) => kind === Kind.FENCE_OPEN || kind === Kind.CODE_LINE;

const hidden = Decoration.replace({});
const styled = new Map<string, Decoration>();
function mark(name: string): Decoration {
  let made = styled.get(name);
  if (!made) styled.set(name, (made = Decoration.mark({ class: name })));
  return made;
}

class Bullet extends WidgetType {
  override eq() {
    return true;
  }
  toDOM() {
    const dot = document.createElement("span");
    dot.className = "nt-marker";
    dot.textContent = "•";
    return dot;
  }
}

class Checkbox extends WidgetType {
  /** `tick` is where the character between the brackets is, counted from the start of the line. */
  constructor(
    readonly done: boolean,
    readonly tick: number,
  ) {
    super();
  }
  override eq(other: Checkbox) {
    return other.done === this.done && other.tick === this.tick;
  }
  toDOM(view: EditorView) {
    const marker = document.createElement("span");
    marker.className = "nt-marker";
    const box = marker.appendChild(document.createElement("span"));
    box.className = "nt-box";
    box.setAttribute("role", "checkbox");
    box.setAttribute("aria-checked", String(this.done));
    box.addEventListener("mousedown", (event) => {
      if (event.button !== 0) return;
      // The cursor stays where it is, and a phone does not open its keyboard.
      event.preventDefault();
      if (view.state.readOnly) return;
      const at = view.state.doc.lineAt(view.posAtDOM(marker)).from + this.tick;
      view.dispatch({ changes: { from: at, to: at + 1, insert: this.done ? " " : "x" }, userEvent: "input.toggle" });
    });
    return marker;
  }
}

/** The kind of each line. After an edit it reads only the changed lines, and goes on only while a code fence changes. */
function kindsAfter(markdown: Markdown, doc: Text, old: number[], first: number, last: number, oldLast: number): number[] {
  const kinds = old.slice(0, first - 1);
  for (let n = first; n <= doc.lines; n++) {
    const inCode = leavesOpen(kinds[n - 2]);
    const before = old[n - 1 - last + oldLast];
    if (n > last && before !== undefined && inCode === (before === Kind.CODE_LINE || before === Kind.FENCE_CLOSE))
      return kinds.concat(old.slice(n - 1 - last + oldLast));
    kinds.push(markdown.paragraph(doc.line(n).text, inCode).kind);
  }
  return kinds;
}

interface Span {
  from: number;
  to: number;
}

class Marks {
  decorations: DecorationSet;
  /** One for each line. */
  private kinds: number[];
  /** The lines that show their marks. */
  private active: Span | null = null;
  /** The mouse is selecting. Until it stops, marks stay as they are, so that the text does not move under it. */
  private selecting = false;
  /** An input method composed during the last update, so the decorations are old. */
  private waiting = false;

  constructor(
    readonly view: EditorView,
    readonly markdown: Markdown,
  ) {
    const { doc } = view.state;
    this.kinds = kindsAfter(markdown, doc, [], 1, doc.lines, 0);
    this.active = this.activeAfter(null);
    this.decorations = this.draw();
    window.addEventListener("mouseup", this.stopSelecting);
  }

  destroy() {
    window.removeEventListener("mouseup", this.stopSelecting);
  }

  update(update: ViewUpdate) {
    if (update.docChanged) this.readChanges(update.startState, update.state, update.changes);
    const kept = this.active && { from: update.changes.mapPos(this.active.from, -1), to: update.changes.mapPos(this.active.to, 1) };
    // A change of the page around the composed text would end the composition. With EditContext, which Chrome on Android
    // has, the input method does not work on the page itself.
    if (this.view.compositionStarted && !(this.view.contentDOM as { editContext?: unknown }).editContext) {
      this.active = kept;
      this.decorations = this.decorations.map(update.changes);
      this.waiting = true;
      return;
    }
    const active = this.selecting ? kept : this.activeAfter(kept);
    const moved = active?.from !== kept?.from || active?.to !== kept?.to;
    this.active = active;
    if (update.docChanged || update.viewportChanged || moved || this.waiting) this.decorations = this.draw();
    this.waiting = false;
  }

  startSelecting() {
    this.selecting = true;
  }

  private stopSelecting = () => {
    if (!this.selecting) return;
    this.selecting = false;
    this.view.dispatch({});
  };

  /** Draws what waited for the end of a composition. */
  compositionEnded() {
    // CodeMirror first reads the last change from the page.
    setTimeout(() => {
      if (this.waiting && !this.view.compositionStarted) this.view.dispatch({});
    });
  }

  private readChanges(before: EditorState, after: EditorState, changes: ChangeDesc) {
    let [from, to, oldTo] = [Infinity, 0, 0];
    changes.iterChangedRanges((_fromA, toA, fromB, toB) => {
      from = Math.min(from, fromB);
      to = Math.max(to, toB);
      oldTo = Math.max(oldTo, toA);
    });
    const line = (doc: Text, at: number) => doc.lineAt(at).number;
    this.kinds = kindsAfter(this.markdown, after.doc, this.kinds, line(after.doc, from), line(after.doc, to), line(before.doc, oldTo));
  }

  /** The cursor's line, or its whole code block. A selection over several lines changes nothing. */
  private activeAfter(old: Span | null): Span | null {
    const { doc, selection } = this.view.state;
    // Without the focus there is no cursor.
    if (!this.view.hasFocus) return null;
    const line = doc.lineAt(selection.main.from);
    if (selection.main.to > line.to) return old;
    let first = line.number;
    let last = first;
    if (isCode(this.kinds[first - 1]!)) {
      while (first > 1 && this.kinds[first - 1] !== Kind.FENCE_OPEN) first--;
      while (last < doc.lines && this.kinds[last - 1] !== Kind.FENCE_CLOSE) last++;
    }
    return { from: doc.line(first).from, to: doc.line(last).to };
  }

  private draw(): DecorationSet {
    const { doc } = this.view.state;
    const ranges: Range<Decoration>[] = [];
    let next = 1;
    for (const { from, to } of this.view.visibleRanges) {
      const last = doc.lineAt(to).number;
      for (let n = Math.max(next, doc.lineAt(from).number); n <= last; n++) this.drawLine(n, ranges);
      next = last + 1;
    }
    return Decoration.set(ranges, true);
  }

  private drawLine(n: number, ranges: Range<Decoration>[]) {
    const line = this.view.state.doc.line(n);
    const { kind, level, flags } = this.markdown.paragraph(line.text, leavesOpen(this.kinds[n - 2]));
    const shown = !!this.active && line.from >= this.active.from && line.to <= this.active.to;
    const add = (from: number, to: number, decoration: Decoration) => {
      if (from < to) ranges.push(decoration.range(line.from + from, line.from + to));
    };

    let look = "";
    if (isHeading(kind)) look = `nt-heading nt-h${kind}`;
    else if (isList(kind)) look = isTask(kind) ? "nt-list nt-task" : "nt-list";
    else if (isCode(kind) || kind === Kind.QUOTE) {
      const code = isCode(kind);
      const joins = (other: number | undefined) => other !== undefined && (code ? isCode(other) : other === Kind.QUOTE);
      look = code ? "nt-code-line" : shown ? "nt-quote nt-shown" : "nt-quote";
      if (kind === Kind.FENCE_OPEN || !joins(this.kinds[n - 2])) look += " nt-first";
      if (kind === Kind.FENCE_CLOSE || !joins(this.kinds[n])) look += " nt-last";
    }
    if (look) {
      const attributes = level ? { style: `--level: ${level}` } : undefined;
      ranges.push(Decoration.line({ class: look, attributes }).range(line.from));
    }

    // What stands before the text: a list marker, the `>` of a quote, or the `#` of a heading.
    let i = 0;
    if (isList(kind)) {
      while (flags[i]! & Flag.LEAD) i++;
      add(0, i, mark("nt-lead"));
      const start = i;
      while (!(flags[i]! & Flag.GAP)) i++;
      i++;
      if (!shown && isTask(kind)) add(start, i, Decoration.replace({ widget: new Checkbox(kind === Kind.TASK_DONE, start + 3) }));
      else if (!shown && flags[start]! & Flag.BULLET) add(start, i, Decoration.replace({ widget: new Bullet() }));
      else add(start, i, mark(flags[start]! & (Flag.BULLET | Flag.MARK) ? "nt-marker" : "nt-marker nt-number"));
    } else if (kind === Kind.QUOTE) {
      i = 2;
      add(0, i, shown ? mark("nt-marker") : hidden);
    } else if (isHeading(kind)) {
      i = kind + 1;
      add(0, i, shown ? mark("nt-hash") : hidden);
    }

    while (i < flags.length) {
      const flag = flags[i]!;
      const start = i;
      while (i < flags.length && flags[i] === flag) i++;
      if (flag & Flag.MARK) add(start, i, shown ? mark("nt-mark") : hidden);
      else if (flag) {
        const names = [];
        if (flag & Flag.BOLD) names.push("nt-bold");
        if (flag & Flag.ITALIC) names.push("nt-italic");
        if (flag & Flag.CODE) names.push("nt-code");
        if (flag & Flag.LINK) names.push("nt-link");
        if (flag & Flag.DONE) names.push("nt-done");
        add(start, i, mark(names.join(" ")));
      }
    }
  }

  /** Command or Control and a click on a link open it. */
  openLink(event: MouseEvent): boolean {
    const onLink = event.target instanceof Element && event.target.closest(".nt-link");
    const at = onLink ? this.view.posAtCoords(event) : null;
    if (at === null) return false;
    const line = this.view.state.doc.lineAt(at);
    const address = this.markdown.address(line.text, at - line.from);
    if (address) window.open(address, "_blank", "noopener,noreferrer");
    return !!address;
  }
}

export function marks(markdown: Markdown) {
  return ViewPlugin.define((view) => new Marks(view, markdown), {
    decorations: (plugin) => plugin.decorations,
    eventHandlers: {
      mousedown(event) {
        if (event.button !== 0) return false;
        if ((event.metaKey || event.ctrlKey) && this.openLink(event)) {
          event.preventDefault();
          return true;
        }
        // On a Mac this opens a menu, and no `mouseup` follows.
        if (!event.ctrlKey) this.startSelecting();
        return false;
      },
      compositionend() {
        this.compositionEnded();
      },
    },
  });
}
