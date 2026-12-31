/** The Markdown rules of the Mac app: `markdown/markdown.wasm`, made from `src/markdown.blood` by `scripts/wasm.sh`. */

// The same numbers as in `src/markdown.blood`. 1 to 6 are headings.
export const Kind = { BODY: 0, LIST: 7, TASK: 8, TASK_DONE: 9, QUOTE: 10, CODE_LINE: 11, FENCE_OPEN: 12, FENCE_CLOSE: 13 } as const;
export const Flag = { MARK: 1, BOLD: 2, ITALIC: 4, CODE: 8, LINK: 16, DONE: 32, LEAD: 64, GAP: 128, BULLET: 256, BOX: 512 } as const;

interface Exports {
  memory: WebAssembly.Memory;
  __wasm_call_ctors?(): void;
  blood_alloc(bytes: number, align: number): number;
  blood_free(at: number, bytes: number): void;
  nt_paragraph(text: number, length: number, inCode: bigint, flags: number, capacity: number): bigint;
  nt_address(text: number, length: number, at: bigint): bigint;
  nt_title(text: number, length: number, out: number, capacity: number): bigint;
  nt_words(text: number, length: number): bigint;
}

export interface Paragraph {
  kind: number;
  /** How deep a list item is, from 0. */
  level: number;
  /** One for each UTF-16 unit. */
  flags: Uint16Array;
}

/** The title of a note without one, from the same rules. */
export const NO_TITLE = "New note";

const TITLE_LENGTH = 200;
const PREVIEW_LENGTH = 160;
/** The rules need much time for a very long line, and only its start can be seen. */
const LINE_LENGTH = 4000;
const HIDDEN = Flag.MARK | Flag.LEAD | Flag.GAP | Flag.BULLET | Flag.BOX;

function visible(line: string, flags: Uint16Array): string {
  let plain = "";
  flags.forEach((flag, i) => (plain += flag & HIDDEN ? "" : line[i]));
  return plain.trim();
}

export class Markdown {
  readonly #wasm: Exports;
  /** Two buffers of `#units` units each: the text, and what the function writes. */
  #buffer = 0;
  #units = 0;

  constructor(module: WebAssembly.Module) {
    this.#wasm = new WebAssembly.Instance(module, {}).exports as unknown as Exports;
    this.#wasm.__wasm_call_ctors?.();
  }

  /** `inCode` says whether the paragraph before this one leaves a code block open. */
  paragraph(text: string, inCode: boolean): Paragraph {
    const at = this.#put(text);
    const line = Number(this.#wasm.nt_paragraph(at, text.length, inCode ? 1n : 0n, this.#out, text.length));
    return { kind: line & 255, level: line >> 8, flags: this.#take(text.length) };
  }

  /** The http or https address of the link around unit `at` of a paragraph. */
  address(text: string, at: number): string | null {
    const found = this.#wasm.nt_address(this.#put(text), text.length, BigInt(at));
    const start = Number(found >> 32n);
    return found ? text.slice(start, start + Number(found & 0xffffffffn)) : null;
  }

  /** The first heading, or else the first line with text, without its marks. */
  title(text: string): string {
    if (text.length > LINE_LENGTH) text = text.replace(/[^\n]+/g, (line) => line.slice(0, LINE_LENGTH));
    const at = this.#put(text, TITLE_LENGTH);
    const length = Number(this.#wasm.nt_title(at, text.length, this.#out, TITLE_LENGTH));
    return String.fromCharCode(...this.#take(length));
  }

  /** The start of the text without its title and its marks, in one line. */
  preview(text: string): string {
    let title: string | null = this.title(text).trim();
    let preview = "";
    let inCode = false;
    for (let at = 0; at < text.length && preview.length < PREVIEW_LENGTH; ) {
      const next = text.indexOf("\n", at) + 1 || text.length;
      const line = text.slice(at, Math.min(next, at + LINE_LENGTH));
      at = next;
      if (!line.trim()) continue;
      const { kind, flags } = this.paragraph(line, inCode);
      if (kind === Kind.FENCE_OPEN || kind === Kind.FENCE_CLOSE) inCode = kind === Kind.FENCE_OPEN;
      const plain = visible(line, flags);
      if (plain.slice(0, TITLE_LENGTH).trim() === title) title = null;
      else if (plain) preview += (preview && " ") + plain;
    }
    // Not half of an emoji.
    return preview.slice(0, PREVIEW_LENGTH).replace(/[\uD800-\uDBFF]$/, "");
  }

  /** One line without its marks. */
  plain(line: string): string {
    const start = line.slice(0, LINE_LENGTH);
    return visible(start, this.paragraph(start, false).flags) + line.slice(LINE_LENGTH);
  }

  words(text: string): number {
    return Number(this.#wasm.nt_words(this.#put(text), text.length));
  }

  get #out() {
    return this.#buffer + 2 * this.#units;
  }

  #put(text: string, room = text.length): number {
    if (room > this.#units || text.length > this.#units) {
      if (this.#units) this.#wasm.blood_free(this.#buffer, 4 * this.#units);
      this.#units = 2 * Math.max(room, text.length, 1024);
      this.#buffer = this.#wasm.blood_alloc(4 * this.#units, 16) >>> 0;
      if (!this.#buffer) {
        this.#units = 0;
        throw new Error("not enough memory for the Markdown rules");
      }
    }
    // A new view each time, because an old one ends when the memory grows.
    const units = new Uint16Array(this.#wasm.memory.buffer, this.#buffer, text.length);
    for (let i = 0; i < text.length; i++) units[i] = text.charCodeAt(i);
    return this.#buffer;
  }

  #take(length: number): Uint16Array {
    return new Uint16Array(this.#wasm.memory.buffer, this.#out, length).slice();
  }
}
