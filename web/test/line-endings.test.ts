import { EditorState } from "@codemirror/state";
import { expect, test } from "vitest";
import { documentOf, textOf } from "../src/page/line-endings";

function open(text: string) {
  const { doc, extension } = documentOf(text);
  return EditorState.create({ doc, extensions: extension });
}

test.each(["", "\n", "a", "a\n", "a\r\nb\r\n", "\r\n", "a\rb", "a\r\nb\nc\r\n\r\nd\re\n", "\tx  \n\n\n", "\uFEFF# জ্ঞ\r\n\u0000\u2028\n"])(
  "%j comes back unchanged",
  (text) => expect(textOf(open(text))).toBe(text),
);

test("a new line gets the usual ending of the note", () => {
  const state = open("one\r\ntwo\r\n");
  expect(textOf(state.update({ changes: { from: 3, insert: "\nnew" } }).state)).toBe("one\r\nnew\r\ntwo\r\n");
});

test("an unusual ending stays at its line during edits", () => {
  let state = open("one\ntwo\r\nthree\n");
  state = state.update({ changes: { from: 0, insert: "zero\n" } }).state;
  const end = state.doc.line(3).to;
  state = state.update({ changes: { from: end, insert: "!" } }).state;
  state = state.update({ changes: { from: end + 2, insert: "\n" } }).state;
  expect(textOf(state)).toBe("zero\none\ntwo!\r\n\nthree\n");
});

test("an unusual ending goes away with its line break", () => {
  const joined = open("one\ntwo\r\nthree\n").update({ changes: { from: 7, to: 8 } }).state;
  expect(textOf(joined)).toBe("one\ntwothree\n");
  const replaced = open("one\ntwo\r\nthree\n").update({ changes: { from: 7, to: 8, insert: "-" } }).state;
  expect(textOf(replaced)).toBe("one\ntwo-three\n");
});

test.each([
  ["a\rb\nc\n", { from: 2, insert: "\n" }, 4], // the kept `\r` comes before a usual `\n`
  ["a\rb\rc\nd", { from: 4, to: 5 }, 3], // the usual `\r` comes before a kept `\n`
  ["\n\r", { from: 2, insert: "\n" }, 3],
])("two line breaks in %j never become one", (text, changes, breaks) => {
  const state = open(text).update({ changes }).state;
  expect(state.doc.lines).toBe(breaks + 1);
  expect(open(textOf(state)).doc.lines).toBe(breaks + 1);
});
