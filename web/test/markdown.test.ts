import { expect, test } from "vitest";
import notes from "../markdown/fixture.json";
import wasm from "../markdown/markdown.wasm";
import { Kind, Markdown } from "../src/shared/markdown";

const markdown = new Markdown(wasm);

// The fixture comes from the native build of the same rules. See scripts/wasm.sh.
test.each(notes)("$name reads as in the Mac app", ({ title, words, paragraphs }) => {
  const text = paragraphs.map((p) => p.text).join("");
  expect(markdown.title(text)).toBe(title);
  expect(markdown.words(text)).toBe(words);
  for (const p of paragraphs) {
    const { kind, level, flags } = markdown.paragraph(p.text, p.inCode);
    expect({ text: p.text, line: kind + 256 * level, flags: [...flags] }).toEqual({ text: p.text, line: p.line, flags: p.flags });
    p.flags.forEach((_, i) => {
      const native = p.addresses[i];
      expect(markdown.address(p.text, i)).toBe(native ? p.text.substr(native[0]!, native[1]!) : null);
    });
  }
});

test("a long note fits, and a short one after it is still right", () => {
  expect(markdown.words("শব্দ word ".repeat(100_000))).toBe(200_000);
  expect(markdown.title("# জ্ঞান 🙂")).toBe("জ্ঞান 🙂");
  expect(markdown.paragraph("## Two", false).kind).toBe(2);
  expect(markdown.paragraph("", true)).toEqual({ kind: Kind.CODE_LINE, level: 0, flags: new Uint16Array() });
});
