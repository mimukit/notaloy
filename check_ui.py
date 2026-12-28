#!/usr/bin/env python3
"""Stage 2 checks of the design: the file never changes by itself, and editing works across hidden marks.
All input is simulated inside the app through --control."""
import os, random, re, subprocess, sys, time
import harness
from harness import ROOT, pid_of, sha, view_of

SAMPLE = open(os.path.join(ROOT, "sample", "note.md"), encoding="utf-8").read()
BUILD = os.path.join(ROOT, ".build")
failures = []

def report(name, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + name + (f"  ({detail})" if detail else ""), flush=True)
    if not ok: failures.append(name)

def Note(name, *args, **more): return harness.Note(os.path.join(BUILD, "check-ui", name), "J", *args, **more)
def u16(s): return len(s.encode("utf-16-le")) // 2
def pos(what, extra=0): return u16(SAMPLE[:SAMPLE.index(what) + extra])
def probe(n):
    n.send("probe")
    p = n.wait("probe")
    at, length = map(int, re.search(r"selected=(\d+)\+(\d+)", p).groups())
    return at, length, p

def unchanged():
    """Open, put the cursor in every line, hide, rest and summon, without an edit."""
    n = Note("unchanged", "--rest-after", "1", text=SAMPLE)
    before = (sha(n.note()), os.stat(n.path).st_mtime_ns, os.stat(n.path).st_ino)
    n.send("hotkey"); n.wait("visible latency_us")
    at = 0
    for line in SAMPLE.split("\n"):
        n.send(f"select {at}")
        at += u16(line) + 1
    for _ in range(60): n.send("arrow down")
    time.sleep(0.5)
    for _ in range(3):
        n.send("esc"); n.wait(" hide "); n.wait("rest_begin"); n.wait("ready")
        n.send("hotkey"); n.wait("visible latency_us")
    n.send("jumps"); jumps = n.wait("jumps paragraphs")
    time.sleep(0.8)
    after = (sha(n.note()), os.stat(n.path).st_mtime_ns, os.stat(n.path).st_ino)
    report("file is not touched by opening, moving, hiding, resting and summoning", before == after and " saved " not in n.log(), before[0])
    report("moving between lines never changes the scroll position", "scrolled=0" in jumps, jumps[jumps.find("jumps"):])
    n.quit()

def cycles():
    """20 cycles, each with an edit at another place and another scroll position."""
    n = Note("cycles", "--rest-after", "1", text=SAMPLE)
    rnd = random.Random(7)
    want = SAMPLE.encode("utf-16-le")
    lines = [i for i, c in enumerate(SAMPLE) if c == "\n"]
    good_text = good_view = 0
    shown_before = None
    for i in range(20):
        n.send("hotkey")
        shown = view_of(n.wait(" show ")); n.wait("visible latency_us")
        if shown_before: good_view += shown == shown_before
        # The end of a line, so that no Bangla cluster is split.
        at = [k for k in range(0, len(want), 2) if want[k:k + 2] == b"\n\0"][rnd.randrange(len(lines))]
        add = f" e{i}"
        n.send(f"select {at // 2}", f"type {add}")
        want = want[:at] + add.encode("utf-16-le") + want[at:]
        time.sleep(0.25)
        n.send(f"scroll {rnd.randrange(0, 700)}"); time.sleep(0.1)
        n.send("esc")
        shown_before = view_of(n.wait(" hide "))
        n.wait("rest_begin", 5); n.wait("ready")
        good_text += n.note() == want.decode("utf-16-le").encode()
    n.send("hotkey"); good_view += view_of(n.wait(" show ")) == shown_before
    report("20 edit, hide, rest and summon cycles keep the text", good_text == 20, f"{good_text}/20")
    report("20 summons restore the cursor, scroll position and frame", good_view == 20, f"{good_view}/20")
    n.quit()

def movement():
    n = Note("movement", "--no-rest", text=SAMPLE)
    n.send("hotkey"); n.wait("visible latency_us")
    n.send("hits"); hits = n.wait("hits done")
    report("a click puts the cursor at the character under the pointer", "wrong=0" in hits, hits)
    n.send("compare"); n.wait("compare done")
    for line in n.log().splitlines():
        if line.startswith("compare ") and "steps=" in line:
            if "wrong=" in line: report(line[8:], line.endswith("wrong=0"))
            else:
                seen, all_ = re.search(r"paragraphs=(\d+) of (\d+)", line).groups()
                report(line[8:], seen == all_)
        elif "difference" in line and "first" not in line: print("      " + line)
    # The same through real key events, for one line with hidden bold marks.
    line = pos("- [x] Book")
    n.send(f"select {line - 1}"); time.sleep(0.2)
    n.send("arrow right"); time.sleep(0.2)
    a = probe(n)[0]
    n.send("arrow option right"); time.sleep(0.2); b = probe(n)[0]
    n.send("arrow shift option right"); time.sleep(0.2); c = probe(n)
    report("arrow keys enter a line with marks, and move and select by word", a == line and b > a and c[0] == b and c[1] > 0, f"{a - line}, {b - line}, {c[0] - line}+{c[1]}")
    n.quit()

def editing():
    held = subprocess.Popen([os.path.join(BUILD, "clipboard")], stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
    held.stdout.readline()
    n = Note("editing", "--no-rest", text=SAMPLE)
    n.send("hotkey"); n.wait("visible latency_us")
    def file_is(want, name):
        time.sleep(0.9)
        got = n.note().decode()
        report(name, got == want, "" if got == want else f"key={'key=1' in probe(n)[2]}")
    # Tall, because AppKit scrolls when a drag leaves the visible part.
    n.send("size 560x1000"); time.sleep(0.3)
    try:
        # From the word before a hidden `**` to the middle of the bold text, and over several lines.
        for name, a, b in (("within a line", pos("quick page"), pos("bold ideas", 6)), ("over several lines", pos("full guide"), pos("train", 3)),
                           ("into Bangla", pos("whether it"), pos("এবং"))):
            n.send(f"select {pos('A quick') - 1}"); time.sleep(0.1)
            n.send(f"drag {a} {b}"); time.sleep(0.4)
            at, length, _ = probe(n)
            n.send("cmd c"); time.sleep(0.2)
            got = subprocess.run(["pbpaste"], capture_output=True, env={**os.environ, "LC_ALL": "en_US.UTF-8"}).stdout.decode()
            want = SAMPLE.encode("utf-16-le")[2 * a:2 * b].decode("utf-16-le")
            report(f"mouse selection {name} copies the Markdown source", (at, length) == (a, b - a) and got == want, f"{at}+{length}, want {a}+{b - a}")
        n.send(f"select {pos('and `inline')}"); time.sleep(0.1)
        n.send("cmd v")
        source = SAMPLE.encode("utf-16-le")[2 * pos("whether it"):2 * pos("এবং")].decode("utf-16-le")
        cut = SAMPLE.index("and `inline")
        file_is(SAMPLE[:cut] + source + SAMPLE[cut:], "paste of several lines with marks")
        n.send("cmd z"); file_is(SAMPLE, "undo of the paste")
        n.send(f"drag {pos('quick page')} {pos('bold ideas', 6)}"); time.sleep(0.3)
        n.send("type new")
        file_is(SAMPLE.replace("quick page for **bold ideas", "newideas", 1).replace("newideas", "new" + "deas", 1) if False else
                SAMPLE[:SAMPLE.index("quick page")] + "new" + SAMPLE[SAMPLE.index("bold ideas") + 6:], "typing over a selection that starts before a hidden mark")
        n.send("cmd z"); time.sleep(0.1); file_is(SAMPLE, "undo of that")
        n.send("cmd Z"); time.sleep(0.6); n.send("cmd z"); file_is(SAMPLE, "redo, then undo")
        n.send(f"select {pos('**bold ideas', 2)}"); time.sleep(0.1)
        n.send("delete"); file_is(SAMPLE.replace("**bold ideas", "*bold ideas", 1), "delete of one star of a mark")
        n.send("cmd z"); file_is(SAMPLE, "undo of the delete")
        n.send("select 16"); time.sleep(0.1)
        n.send(f"click {pos('[ ] Draft')}"); file_is(SAMPLE.replace("[ ] Draft", "[x] Draft"), "click on a checkbox")
        n.send("cmd z"); file_is(SAMPLE, "undo of the click")
        n.send("cmd a", "cmd c"); time.sleep(0.3)
        got = subprocess.run(["pbpaste"], capture_output=True, env={**os.environ, "LC_ALL": "en_US.UTF-8"}).stdout.decode()
        report("select all and copy give the whole file", got == SAMPLE)
        # A simulated composition inside bold text in a heading.
        n.send(f"select {pos('নোট', 2)}"); time.sleep(0.2)
        count = re.search(r"restyles=(\d+)", probe(n)[2])[1]
        n.send("mark জ", "mark জ্ঞ"); p = probe(n)[2]
        report("no restyle while text is composed in a bold heading", "marked=1" in p and f"restyles={count} " in p)
        n.send("commit জ্ঞ")
        file_is(SAMPLE.replace("**নোট**", "**নোজ্ঞট**", 1), "the composed text is saved")
        n.send("cmd z"); file_is(SAMPLE, "undo of the composition")
    finally:
        n.quit()
        held.communicate("\n")

def timing():
    big = "".join(SAMPLE.replace("# Weekend", f"# {i} Weekend") for i in range(60)).split("\n")[:2000]
    for name, text in (("sample", SAMPLE), ("2000 lines", "\n".join(big))):
        n = Note("timing", "--no-rest", text=text)
        n.send("hotkey"); n.wait("visible latency_us"); time.sleep(0.5)
        middle = text.rindex("A quick page", 0, len(text) // 2 + 1300) + 8
        n.send(f"select {u16(text[:middle])}"); time.sleep(0.3)
        n.send("timing start"); time.sleep(0.1)
        typed = "some **bold** text and `code` with a word or two, "
        for _ in range(4):
            # Slower than AppKit joins waiting keys into one edit.
            for c in typed: n.send("type " + c); time.sleep(0.04)
        time.sleep(1); n.send(f"timing {name}, typing"); n.wait("/keystroke n=", 5)
        bangla = u16(text[:text.index("লাইনে", middle)]) + 4 * len(typed)
        n.send(f"select {bangla}"); time.sleep(0.2)
        n.send("timing x"); time.sleep(0.1)
        for _ in range(12):
            for c in "আমিলেখ ": n.send("commit " + c); time.sleep(0.03)
        n.send(f"timing {name}, Bangla"); n.wait("/style n=", 5)
        at = text.index("\n\n", middle) + 1
        n.send(f"select {u16(text[:at]) + 4 * len(typed)}"); time.sleep(0.2)
        n.send("timing x"); time.sleep(0.1)
        n.send("type ```"); time.sleep(1.5)
        n.send(f"timing {name}, opening a code block"); n.wait("/keystroke n=", 5)
        n.send("linemoves"); n.wait("moving one line n=")
        print("\n".join(l for l in n.log().splitlines() if l.startswith("timing ") and " x/" not in l and "start" not in l), flush=True)
        time.sleep(0.7)
        n.quit()

subprocess.check_call(["clang", "-fobjc-arc", os.path.join(ROOT, "tools", "clipboard.m"), "-framework", "AppKit", "-o", os.path.join(BUILD, "clipboard")])
parts = {f.__name__: f for f in (unchanged, movement, editing, timing, cycles)}
for name in sys.argv[1:] or parts: parts[name]()
print(f"{len(failures)} failure(s)")
sys.exit(bool(failures))
