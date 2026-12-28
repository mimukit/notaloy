"""Starts Notaloy.app through `open`, sends it commands and reads its log. Used by the checks and measure.py."""
import hashlib, os, re, shutil, subprocess, time

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
APP = os.path.join(ROOT, "Notaloy.app")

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
        subprocess.check_call(["open", "-n", "-g", "--stdout", self.logfile, "--stderr", self.logfile, APP, "--args",
                               "--notes", self.dir, "--key", key, "--control", self.fifo, *args])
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
        self.send("quit"); self.wait(" quit")

def pid_of(line): return int(re.search(r"pid=(\d+)", line)[1])
def view_of(line): return re.search(r"view=(\S*)", line)[1]
def sha(b): return hashlib.sha256(b).hexdigest()[:16]
