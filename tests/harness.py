"""Starts the test build through `open`, sends it commands and reads its trace. Used by the checks and measure.py.

All input is simulated inside the app. Real keys, a real mouse and a real input method need docs/qa/manual-checks.md."""
import hashlib, os, re, shutil, subprocess, sys, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, ".build", "test", "Notaloy.app")

class Note:
    def __init__(self, folder, key, *args, text=""):
        assert folder.startswith(os.path.join(ROOT, ".build")), "tests never use the real notes folder"
        self.dir = folder
        shutil.rmtree(self.dir, ignore_errors=True)
        os.makedirs(self.dir)
        self.fifo, self.logfile, self.path = (os.path.join(self.dir, f) for f in ("control", "log", "scratch.md"))
        os.mkfifo(self.fifo)
        open(self.logfile, "w").close()
        if text: open(self.path, "w").write(text)
        self.seen = 0
        subprocess.check_call(["open", "-n", "-g", "--env", f"NOTALOY_CONTROL={self.fifo}", "--stdout", self.logfile, "--stderr", self.logfile, APP, "--args",
                               "--notes", self.dir, "--key", key, *args])
        self.wait("ready")
    def log(self): return open(self.logfile, errors="replace").read()
    def wait(self, what, timeout=15):
        """The next log line that contains `what`, after the last one waited for."""
        end = time.time() + timeout
        while time.time() < end:
            text = self.log()
            at = text.find(what, self.seen)
            if at >= 0 and "\n" in text[at:]:
                stop = text.index("\n", at)
                self.seen = stop
                return text[text.rfind("\n", 0, at) + 1:stop]
            time.sleep(0.02)
        raise SystemExit(f"timeout: {what!r} not in {self.logfile}")
    def send(self, *lines):
        with open(self.fifo, "w") as f: f.write("".join(l + "\n" for l in lines))
    def note(self): return open(self.path, "rb").read()
    def pids(self):
        out = subprocess.run(["pgrep", "-f", f"^{APP}/Contents/MacOS/Notaloy.*{self.dir}"], capture_output=True, text=True).stdout
        return [int(p) for p in out.split()]
    def quit(self):
        global lost_focus
        # A person who clicks elsewhere takes the keyboard away from the window. Then the result says nothing about the app.
        shown, hidden = self.log().rfind(" show ordered_us"), self.log().rfind(" hide view=")
        if shown > hidden:
            self.send("probe")
            lost_focus |= "key=1" not in self.wait("probe ")
        self.send("quit"); self.wait(" quit")

def pid_of(line): return int(re.search(r"pid=(\d+)", line)[1])
def view_of(line): return re.search(r"view=(\S*)", line)[1]
def sha(b): return hashlib.sha256(b).hexdigest()[:16]

lost_focus = False
failures = []

def report(name, ok, detail=""):
    print(("ok    " if ok else "FAIL  ") + name + (f"  ({detail})" if detail else ""), flush=True)
    if not ok: failures.append(name)

def run(parts, wanted):
    """Runs the parts. Repeats one, at most twice, only when it failed and its window had lost the keyboard focus."""
    global lost_focus
    parts = {f.__name__: f for f in parts}
    for name in wanted or parts:
        for left in (2, 1, 0):
            before, lost_focus = len(failures), False
            parts[name]()
            if len(failures) == before or not lost_focus or not left: break
            print(f"again {name}, because another app took the keyboard focus")
            del failures[before:]
    print(f"{len(failures)} failure(s)")
    sys.exit(bool(failures))
