import { MAX_NOTE } from "../shared/api.ts";

/** The exact text of a file, or why it cannot be a note. */
export async function readFile(file: File): Promise<{ text: string } | { problem: string }> {
  if (file.size > MAX_NOTE) return { problem: `“${file.name}” is larger than 1 MB.` };
  if (!file.size) return { problem: `“${file.name}” is empty.` };
  try {
    const bytes = await file.arrayBuffer();
    // A byte order mark is a part of the file too.
    return { text: new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes) };
  } catch (error) {
    return { problem: error instanceof TypeError ? `“${file.name}” is not a UTF-8 text file.` : `“${file.name}” cannot be read.` };
  }
}

/** How many notes, in words */
export const count = (number: number) => (number === 1 ? "1 note" : `${number} notes`);
