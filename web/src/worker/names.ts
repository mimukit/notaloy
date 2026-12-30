/** The file names of notes, with the rule of plan 0002. */

// Room for a conflict date, a number and `.md` below the usual limit of 255 bytes.
const MAX_BYTES = 180;
const RESERVED = /^(con|prn|aux|nul|(com|lpt)[0-9¹²³])$/; // on Windows
// Letters and digits with their vowel signs. A joiner counts only inside a word, as in র‍্যাব.
const WORDS = /[\p{L}\p{N}](?:[\p{L}\p{M}\p{N}]|[\u200C\u200D](?=[\p{L}\p{M}]))*/gu;

const characters = new Intl.Segmenter("en");
const encoder = new TextEncoder();

function shorten(name: string): string {
  let bytes = 0;
  for (const { segment, index } of characters.segment(name)) {
    bytes += encoder.encode(segment).length;
    if (bytes > MAX_BYTES) return name.slice(0, index).replace(/-+$/, "");
  }
  return name;
}

export function slug(title: string): string {
  const plain = title.toLowerCase().normalize("NFC").replace(/\p{Variation_Selector}/gu, "");
  const name = shorten((plain.match(WORDS) ?? []).join("-")) || "untitled";
  return RESERVED.test(name) ? `${name}-note` : name;
}

interface Named {
  title: string;
  createdAt: number;
  conflictOf: string | null;
}

/** One name for each note, in the same order. The first note with a name gets it without a number. */
export function fileNames(notes: Named[]): string[] {
  const used = new Map<string, number>();
  return notes.map(({ title, createdAt, conflictOf }) => {
    let name = slug(title);
    if (conflictOf) {
      const [day, time] = new Date(createdAt).toISOString().split("T");
      name += ` (conflict ${day} ${time!.slice(0, 5).replace(":", "")})`;
    }
    // A disk may see two names as one although their characters differ.
    const key = name.normalize("NFKD").toUpperCase().normalize("NFKD");
    const count = (used.get(key) ?? 0) + 1;
    used.set(key, count);
    return `${name}${count > 1 ? ` ${count}` : ""}.md`;
  });
}
