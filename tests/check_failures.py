#!/usr/bin/env python3
"""What happens when a save, a read or a hotkey fails."""
import os, sys, time
import harness
from harness import ROOT, pid_of, report, run

def Note(name, *args, **more): return harness.Note(os.path.join(ROOT, ".build", "check-failures", name), *args, **more)

def failing_save():
    n = Note("failing", "J", "--rest-after", "1", text="keep\n")
    n.send("hotkey"); n.wait("visible latency_us")
    n.send("end", "type more"); time.sleep(0.1)
    os.chmod(n.dir, 0o555)
    n.send("esc")
    n.wait("save_failed why=hide")
    line = n.wait("rest_refused")
    report("a failed save stops the restart", n.pids() == [pid_of(line)] and n.note() == b"keep\n")
    n.send("hotkey"); n.wait("visible latency_us"); n.send("probe")
    report("the window says that the note is not saved", 'footer="Not saved.' in (p := n.wait("probe ")) and '"/1 ' in p)
    os.chmod(n.dir, 0o755)
    n.send("esc"); n.wait("saved why=hide")
    n.wait("rest_begin"); n.wait("ready")
    report("the text was kept in memory and saved later", n.note() == b"keep\nmore")
    n.send("hotkey"); n.wait("visible latency_us"); n.send("hover 0"); time.sleep(0.3); n.send("probe")
    report("the notice is gone after the save", "Not saved" not in n.wait("probe "))
    n.quit()

def unreadable():
    n = Note("unreadable", "J", "--rest-after", "1")
    bad = b"\xff\xfe\x00keep these bytes"
    open(n.path, "wb").write(bad)
    n.send("hotkey"); n.wait("visible latency_us")
    n.send("type lost"); time.sleep(0.7)
    n.send("probe"); p = n.wait("probe ")
    report("a file that is not text opens as an empty, locked window with a notice", 'editable=0 footer="Cannot read scratch.md.' in p and " length=0 " in p)
    n.send("esc"); n.wait("rest_begin"); n.wait("ready")
    report("that file is not changed", n.note() == bad)
    open(n.path, "w").write("fine\n")
    n.send("hotkey"); n.wait("visible latency_us"); n.send("probe"); p = n.wait("probe ")
    report("it opens when the file is repaired", "editable=1" in p and "Cannot read" not in p and " length=5 " in p)
    n.quit()

def second_hotkey():
    a, b = Note("first", "J", "--no-rest"), Note("second", "J", "--no-rest")
    log = b.log()
    report("a hotkey in use is refused and another is chosen", "hotkey_refused key=ctrl+option+J" in log and "hotkey_registered" in log)
    a.quit(); b.quit()

run((failing_save, unreadable, second_hotkey), sys.argv[1:])
