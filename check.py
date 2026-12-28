#!/usr/bin/env python3
"""Save, hotkey and rest checks from the first test, through the --control FIFO. Uses its own notes folder under .build/check.
Key events go into the app's own event queue. Real key presses are a separate, manual check."""
import os, re, subprocess, sys, time
import harness
from harness import ROOT, pid_of, sha, view_of

BASE = os.path.join(ROOT, ".build", "check")
failures = []

def report(name, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + name + (f"  ({detail})" if detail else ""), flush=True)
    if not ok: failures.append(name)

def Note(name, *args, **more): return harness.Note(os.path.join(BASE, name), *args, **more)

def cycles():
    seed = "# Seed\nআমি বাংলায় লিখি, ক্ষ, জ্ঞ, স্ত্র 🙂 é\n" + "".join(f"- [ ] item {i} with **bold** text\n" for i in range(40))
    n = Note("cycles", "J", "--rest-after", "1", text=seed)
    want, good_hash, good_pid, good_view, views, before = seed, 0, 0, 0, [], None
    for i in range(20):
        n.send("hotkey")
        shown = view_of(n.wait(" show "))
        n.wait("visible latency_us")
        if before is not None: good_view += shown == before
        if i == 0: n.send("end")
        line = f"## Round {i}\n- [x] typed **{i}** (a_b) #1\n"
        n.send("type " + line.replace("\n", "\\n"))
        want += line
        time.sleep(0.3)
        n.send("esc")
        before = view_of(n.wait(" hide "))
        old = pid_of(n.wait("rest_begin", 5))
        new = pid_of(n.wait("ready"))
        good_hash += sha(n.note()) == sha(want.encode())
        good_pid += n.pids() == [new] and new != old
    report("20 cycles: file hash equals the expected text", good_hash == 20, f"{good_hash}/20, last {sha(n.note())}")
    report("20 cycles: one process, with a new PID", good_pid == 20, f"{good_pid}/20")
    report("19 summons after rest: same cursor, scroll and frame", good_view == 19, f"{good_view}/19, last {before}")
    n.send("probe")
    p = n.wait("probe")
    report("rested process has no panel and no text view", "panel=0 text_view=0" in p)
    n.quit()

def failing_save():
    n = Note("failing", "J", "--rest-after", "1", text="keep\n")
    n.send("hotkey"); n.wait("visible latency_us")
    n.send("end", "type more"); time.sleep(0.1)
    os.chmod(n.dir, 0o555)
    n.send("esc")
    n.wait("save_failed why=hide")
    line = n.wait("rest_refused")
    report("a failed save stops the restart", n.pids() == [pid_of(line)] and n.note() == b"keep\n")
    os.chmod(n.dir, 0o755)
    n.wait("saved why=rest"); n.wait("ready")
    report("the text was kept in memory and saved later", n.note() == b"keep\nmore")
    n.quit()

def second_hotkey():
    a, b = Note("first", "J", "--no-rest"), Note("second", "J", "--no-rest")
    log = b.log()
    report("a hotkey in use is refused and another is chosen", "hotkey_refused key=ctrl+option+J" in log and "hotkey_registered" in log)
    a.quit(); b.quit()

subprocess.run(["mkdir", "-p", BASE])
start = time.time()
parts = {f.__name__: f for f in (failing_save, second_hotkey, cycles)}
for name in sys.argv[1:] or parts: parts[name]()
print(f"{len(failures)} failure(s), {time.time() - start:.0f} s")
sys.exit(bool(failures))
