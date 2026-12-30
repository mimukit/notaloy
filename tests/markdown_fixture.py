"""Writes what the native build of src/markdown.blood says about the samples. scripts/wasm.sh runs it.

usage: markdown_fixture.py LIBRARY OUTPUT
"""
import ctypes
import json
import pathlib
import sys

FENCE_OPEN, CODE_LINE = 12, 11

MORE = {
    "bangla": "# আজকের *নোট*\n\nজ্ঞ ক্ষ স্ত্র **জ্ঞান** _ক্ষমা_ `স্ত্রী`\n- [ ] **ক্ষ** লিখি\n1. বাংলা [সাইট](https://example.com/বাংলা)\n",
    "emoji": "## 👩‍👩‍👧 **family** 🇧🇩\n\n- [x] done 🎉 *yes*\n> 🙂 [🙂](http://example.com/🙂)\n",
    "nested": "- a\n  - b\n    - [ ] c\n      - [X] d **e**\n\t- tab\n\t\t1. two tabs\n   * three spaces\n+ plus\n12. twelve\n-no\n- \n- [ ]\n- [ ] \n",
    "inline": "***both*** **a *b* c** __d__ _e_ snake_case_word 2 * 3 * 4 ``a ` b`` `open\n"
             "![image](https://example.com/a.png) [a](ftp://example.com) [b](HTTPS://example.com) [c]() [d](x y)\n"
             "**[bold link](https://example.com)** and `**code**`\n",
    "blocks": "Text\n### Three\n#Not\n####### seven\n>quote\n> *quote*\n```js\n# not a heading\n- [ ] not a task\n```\nafter\n   ```\nopen until the end\n",
    "crlf": "# Title\r\n\r\n- [ ] one\r\n```\r\ncode\r\n```\r\nend",
    "blank": "\n \n\t\n",
    "empty": "",
}


def units(text):
    raw = text.encode("utf-16-le")
    return (ctypes.c_uint16 * (len(raw) // 2)).from_buffer_copy(raw)


def text_of(array, n):
    return bytes(array)[: 2 * n].decode("utf-16-le")


def pair(value):
    return [value >> 32, value & 0xFFFFFFFF] if value else None


def main(library, output):
    lib = ctypes.CDLL(str(pathlib.Path(library).resolve()))
    buffer, size, u64 = ctypes.POINTER(ctypes.c_uint16), ctypes.c_size_t, ctypes.c_uint64
    for name, types in {
        "nt_paragraph": [buffer, size, u64, buffer, size],
        "nt_address": [buffer, size, u64],
        "nt_title": [buffer, size, buffer, size],
        "nt_words": [buffer, size],
    }.items():
        getattr(lib, name).argtypes, getattr(lib, name).restype = types, u64

    root = pathlib.Path(__file__).parent
    # Without a change of its line breaks.
    samples = {"sample.md": (root / "sample.md").read_bytes().decode(), **MORE}
    result = []
    for name, text in samples.items():
        whole, title = units(text), (ctypes.c_uint16 * 200)()
        note = {
            "name": name,
            "title": text_of(title, lib.nt_title(whole, len(whole), title, 200)),
            "words": lib.nt_words(whole, len(whole)),
            "paragraphs": [],
        }
        in_code = False
        for line in [part + "\n" for part in text.split("\n")[:-1]] + [text.split("\n")[-1]]:
            chars = units(line)
            flags = (ctypes.c_uint16 * len(chars))()
            kind = lib.nt_paragraph(chars, len(chars), in_code, flags, len(chars))
            addresses = [pair(lib.nt_address(chars, len(chars), i)) for i in range(len(chars))]
            note["paragraphs"].append({
                "text": line,
                "inCode": in_code,
                "line": kind,
                "flags": list(flags),
                # One for each unit, or an empty list when the paragraph has no link.
                "addresses": addresses if any(addresses) else [],
            })
            in_code = kind & 255 in (FENCE_OPEN, CODE_LINE)
        result.append(note)
    if lib.blood_last_trap_code():
        sys.exit("the native library failed")
    compact = lambda value: json.dumps(value, ensure_ascii=False, separators=(",", ":"))
    with open(output, "w", encoding="utf-8", newline="\n") as out:
        out.write("[\n")
        for i, note in enumerate(result):
            head = compact({k: v for k, v in note.items() if k != "paragraphs"})[:-1]
            body = ",\n".join(compact(p) for p in note["paragraphs"])
            out.write(f'{head},"paragraphs":[\n{body}\n]}}{"," if i + 1 < len(result) else ""}\n')
        out.write("]\n")


main(*sys.argv[1:])
