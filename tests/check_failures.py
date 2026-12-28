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
    os.chmod(n.dir, 0o755)
    n.wait("saved why=rest"); n.wait("ready")
    report("the text was kept in memory and saved later", n.note() == b"keep\nmore")
    n.quit()

def second_hotkey():
    a, b = Note("first", "J", "--no-rest"), Note("second", "J", "--no-rest")
    log = b.log()
    report("a hotkey in use is refused and another is chosen", "hotkey_refused key=ctrl+option+J" in log and "hotkey_registered" in log)
    a.quit(); b.quit()

run((failing_save, second_hotkey), sys.argv[1:])
