/** Writes a zip file with one file in memory at a time. The files are stored as they are, without compression. */

export interface ZipFile {
  name: string;
  time: number;
  data: Uint8Array<ArrayBuffer>;
}

const UTF8_NAME = 0x800;
// These two values themselves mean that the real one is in another format.
const MAX_FILES = 0xffff - 1;
const MAX_SIZE = 0xffffffff - 1;

const CRC_TABLE = Uint32Array.from({ length: 256 }, (_, n) => {
  for (let bit = 0; bit < 8; bit++) n = n & 1 ? 0xedb88320 ^ (n >>> 1) : n >>> 1;
  return n;
});

function crc32(data: Uint8Array): number {
  let crc = -1;
  for (const byte of data) crc = CRC_TABLE[(crc ^ byte) & 255]! ^ (crc >>> 8);
  return ~crc >>> 0;
}

/** Little-endian fields, as pairs of size in bytes and value. */
function fields(...pairs: [2 | 4, number][]): Uint8Array<ArrayBuffer> {
  const view = new DataView(new ArrayBuffer(pairs.reduce((sum, [size]) => sum + size, 0)));
  let at = 0;
  for (const [size, value] of pairs) {
    if (size === 2) view.setUint16(at, value, true);
    else view.setUint32(at, value, true);
    at += size;
  }
  return new Uint8Array(view.buffer);
}

/** In UTC, because the format has no time zone and the server does not know the user's. */
function dosTime(time: number): [2 | 4, number][] {
  const t = new Date(time);
  return [
    [2, (t.getUTCHours() << 11) | (t.getUTCMinutes() << 5) | (t.getUTCSeconds() >> 1)],
    [2, ((t.getUTCFullYear() - 1980) << 9) | ((t.getUTCMonth() + 1) << 5) | t.getUTCDate()],
  ];
}

/** The bytes of the zip, piece by piece. */
export function* parts(files: Iterable<ZipFile>): Generator<Uint8Array<ArrayBuffer>> {
  const directory: Uint8Array<ArrayBuffer>[] = [];
  let count = 0;
  let offset = 0;
  for (const { name, time, data } of files) {
    const path = new TextEncoder().encode(name);
    const size = data.length;
    const common = fields([2, 20], [2, UTF8_NAME], [2, 0], ...dosTime(time), [4, crc32(data)], [4, size], [4, size], [2, path.length], [2, 0]);
    directory.push(fields([4, 0x02014b50], [2, 20]), common, fields([2, 0], [2, 0], [2, 0], [4, 0], [4, offset]), path);
    offset += 4 + common.length + path.length + size;
    // A larger file needs another format. Stop, so that nobody keeps a damaged one.
    if (++count > MAX_FILES || offset > MAX_SIZE) throw new Error("too much for one zip file");
    yield fields([4, 0x04034b50]);
    yield common.slice();
    yield path.slice();
    yield data;
  }
  const size = directory.reduce((sum, part) => sum + part.length, 0);
  yield* directory;
  yield fields([4, 0x06054b50], [2, 0], [2, 0], [2, count], [2, count], [4, size], [4, offset], [2, 0]);
}

export function zip(files: Iterable<ZipFile>): ReadableStream<Uint8Array<ArrayBuffer>> {
  const rest = parts(files);
  return new ReadableStream({
    type: "bytes",
    pull(controller) {
      let next = rest.next();
      // A stream of bytes takes no empty part, such as the text of an empty note.
      while (!next.done && !next.value.length) next = rest.next();
      if (!next.done) return controller.enqueue(next.value);
      controller.close();
      controller.byobRequest?.respond(0);
    },
    cancel: () => void rest.return(undefined),
  });
}
