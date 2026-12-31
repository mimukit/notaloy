import { reset, runInDurableObject } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { unzipSync } from "fflate";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import type { Written } from "../src/shared/api";
import { fileNames, slug } from "../src/worker/names";
import { parts } from "../src/worker/zip";
import { DEVICE } from "./access";
import { ask, WHO } from "./ask";

const notebook = () => env.NOTEBOOK.getByName("notebook");
let count = 0;
const newId = () => `save-${String(++count).padStart(12, "0")}`;
const create = async (text: string) => (await notebook().create(WHO, newId(), text)) as Written;

beforeEach(() => void vi.useFakeTimers({ toFake: ["Date"], now: Date.UTC(2035, 0, 5, 9, 7) }));
afterEach(async () => {
  vi.useRealTimers();
  await reset();
});

async function download() {
  const answer = await ask("/api/download", { as: DEVICE });
  expect([answer.status, answer.headers.get("Content-Type"), answer.headers.get("Content-Disposition")]).toEqual([
    200, "application/zip", 'attachment; filename="notaloy-notes.zip"',
  ]);
  return new Uint8Array(await answer.arrayBuffer());
}

test("the zip holds the same bytes that were saved, with the right names", async () => {
  const texts: Record<string, string> = {
    "বাজারের-তালিকা.md": "# বাজারের তালিকা\r\nসবজি",
    "one-two.md": "\uFEFF---\na: b\n---\n# One/Two\n\u0000e\u0301\r",
    "one-two 2.md": "# ONE two",
    "untitled.md": "",
    "untitled 2.md": "- ",
    "new-note.md": "New note",
    "large.md": `# Large\n${"ক".repeat(300_000)}`,
  };
  for (const text of Object.values(texts)) await create(text);
  vi.setSystemTime(Date.now() - 1000);
  const gone = await create("# One two");
  await notebook().remove(WHO, gone.id, newId(), gone.version);
  const files = unzipSync(await download());
  expect(Object.keys(files).sort()).toEqual(Object.keys(texts).sort());
  for (const [name, text] of Object.entries(texts)) expect([name, Buffer.from(files[name]!).equals(Buffer.from(text))]).toEqual([name, true]);
});

test("a note that is deleted during the download is left out", async () => {
  await create("# Stays");
  const gone = await create("# Gone");
  const zip = await runInDurableObject(notebook(), async (object) => {
    const stream = object.download();
    await object.remove(WHO, gone.id, newId(), gone.version);
    return new Response(stream).arrayBuffer();
  });
  expect(Object.keys(unzipSync(new Uint8Array(zip)))).toEqual(["stays.md"]);
});

test("a conflict copy has its date in its name", async () => {
  const { id, version } = await create("# Plan");
  await notebook().save(WHO, id, newId(), version, "# Plan\nnewer");
  await notebook().save(WHO, id, newId(), version, "# Plan\nmine");
  await notebook().save(WHO, id, newId(), version, "# Plan\nalso mine");
  const files = unzipSync(await download());
  expect(Object.keys(files)).toEqual(["plan.md", "plan (conflict 2035-01-05 0907).md", "plan (conflict 2035-01-05 0907) 2.md"]);
});

test("the zip has the checksum and the time of each file", async () => {
  await create("123456789");
  const zip = await download();
  const header = new DataView(zip.buffer);
  expect(header.getUint32(14, true)).toBe(0xcbf43926);
  expect(header.getUint16(10, true)).toBe((9 << 11) | (7 << 5));
  expect(header.getUint16(12, true)).toBe((55 << 9) | (1 << 5) | 5);
});

test("a zip without notes is a good zip", async () => {
  expect(unzipSync(await download())).toEqual({});
});

test("a zip has at most 65,534 files, because the next number means another format", () => {
  const files = (count: number) => Array.from({ length: count }, (_, i) => ({ name: `${i}`, time: 0, data: new Uint8Array() }));
  const end = [...parts(files(65_534))].at(-1)!;
  expect(new DataView(end.buffer).getUint16(10, true)).toBe(65_534);
  expect(() => [...parts(files(65_535))]).toThrow("too much for one zip file");
});

test.each([
  ["Weekend notes!", "weekend-notes"],
  ["  ../../etc/passwd\\x:y*?\u0007 ", "etc-passwd-x-y"],
  ["কিতাব, স্ত্রী ও জ্ঞান", "কিতাব-স্ত্রী-ও-জ্ঞান"],
  ["র\u200D্যাব দল", "র\u200D্যাব-দল"],
  ["\u0995\u09C7\u09BE", "\u0995\u09CB"], // one vowel sign in two parts
  ["CAFÉ", "café"],
  ["CAFE\u0301", "café"],
  ["❤️ 👨‍👩‍👧 1️⃣", "1\u20E3"],
  ["Con", "con-note"],
  ["COM¹", "com¹-note"],
  ["---", "untitled"],
  ["", "untitled"],
])("the file name of %j", (title, name) => expect(slug(title)).toBe(name));

test("a long name ends between two letters and has room below 255 bytes", () => {
  const name = slug("কি".repeat(100));
  expect(name).toBe("কি".repeat(30));
  expect(slug(`${"a".repeat(179)} b`)).toBe("a".repeat(179));
});

test("names that a disk sees as one get numbers", () => {
  const note = (title: string) => ({ title, createdAt: 0, conflictOf: null });
  expect(fileNames(["ΟΔΟΣ", "οδοσ", "ﬁn", "fin", "Fin"].map(note))).toEqual(["οδος.md", "οδοσ 2.md", "ﬁn.md", "fin 2.md", "fin 3.md"]);
});
