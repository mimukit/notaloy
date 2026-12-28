#!/usr/bin/env python3
"""Compares the window with the four approved images in docs/images. The app draws its window into an image itself.
`--update` replaces the approved images. Do that only when the owner approved a new look."""
import os, shutil, subprocess, sys, time
import harness
from harness import ROOT, report, run

SAMPLE = open(os.path.join(ROOT, "tests", "sample.md"), encoding="utf-8").read()
APPROVED = os.path.join(ROOT, "docs", "images")
OUT = os.path.join(ROOT, ".build", "look")

def look():
    os.makedirs(OUT, exist_ok=True)
    tool = os.path.join(ROOT, ".build", "compare_images")
    subprocess.check_call(["clang", "-fobjc-arc", os.path.join(ROOT, "tests", "compare_images.m"), "-framework", "AppKit", "-o", tool])
    n = harness.Note(os.path.join(ROOT, ".build", "check-look"), "K", "--no-rest", text=SAMPLE)
    n.send("hotkey"); n.wait("visible latency_us"); time.sleep(0.5)
    for theme in ("dark", "light"):
        n.send(f"look {theme}"); time.sleep(0.4)
        for name, at in (("plain", SAMPLE.index("\n") + 1), ("bold", SAMPLE.index("bold ideas") + 4)):
            image = f"{theme}-{name}.png"
            # Without the word count, which depends on where the pointer is.
            n.send(f"select {at}", "hover 0"); time.sleep(0.4)
            n.send(f"shot {os.path.join(OUT, image)}"); n.wait("shot ok=1")
            if update: shutil.copy(os.path.join(OUT, image), APPROVED); continue
            differ = int(subprocess.run([tool, os.path.join(APPROVED, image), os.path.join(OUT, image)], capture_output=True, text=True).stdout)
            report(f"{image} looks as approved", differ == 0, f"{differ} different pixels")
    n.quit()

update = "--update" in sys.argv
run((look,), [])
