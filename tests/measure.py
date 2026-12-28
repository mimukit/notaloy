"""Measures memory, CPU time and time to visible. Run it through scripts/measure.sh. docs/perf/README.md explains it.

Every run is a new process. All runs wait at the same time, each with its own hotkey and notes folder. A lock lets
only one run at a time open its window, type or read numbers. The runs use the test build, because they need its
simulated input. `release` then measures the release build in the states that need no input."""
import csv, ctypes, os, re, statistics, subprocess, sys, threading, time
from harness import ROOT, Note, pid_of

RUNS = int(os.environ.get("RUNS", 3))
LONG = int(os.environ.get("HIDDEN_SECONDS", 300))
OUT = os.path.join(ROOT, os.environ.get("OUT", ".build/results"))
STATES = ["1 launched, never shown", "2 window open", "3 after 200 characters", "4 hidden 30 s",
          "5 hidden 5 min", "6 shown again", "7 hidden 5 min after 10 cycles"]
SEED = "# Test note\n\nSome **bold** words and a list:\n" + "".join(f"- [ ] task {i}\n- item **{i}**\n" for i in range(20))
TYPED = ("- [ ] typed **words** go here and then some more\\n" * 5)
TYPED = TYPED.replace("\\n", "\n")[:200].replace("\n", "\\n")
active, rows, latencies, cpu_rows, problems = threading.Lock(), [], [], [], []
os.makedirs(OUT, exist_ok=True)

libproc = ctypes.CDLL("/usr/lib/libproc.dylib")
def cpu_ns(pid):
    """User plus system time from proc_pid_rusage, which counts mach ticks (125/3 ns on Apple silicon)."""
    buf = (ctypes.c_uint64 * 64)()
    if libproc.proc_pid_rusage(pid, 0, ctypes.byref(buf)): return None
    return (buf[2] + buf[3]) * 125 // 3

def tree(pid):
    kids = subprocess.run(["pgrep", "-P", str(pid)], capture_output=True, text=True).stdout.split()
    return [pid] + [p for k in kids for p in tree(int(k))]

def footprint(pid):
    out = subprocess.run(["footprint", "-f", "bytes", str(pid)], capture_output=True, text=True).stdout
    return int(re.search(r"phys_footprint: (\d+)", out)[1])

def rss(pid): return int(subprocess.check_output(["ps", "-o", "rss=", "-p", str(pid)])) * 1024

def record(run, mode, state, n):
    pids = n.pids()
    if len(pids) != 1: problems.append(f"{mode} run {run} state {state}: processes {pids}")
    everyone = tree(pids[0])
    rows.append([mode, run, STATES[state - 1], pids[0], sum(map(footprint, everyone)), sum(map(rss, everyone)), len(everyone) - 1,
                 time.strftime("%Y-%m-%dT%H:%M:%S%z")])
    print(f"{mode:8} run {run}  {STATES[state - 1]:32} {rows[-1][4] / 1e6:7.2f} MB", flush=True)
    return pids[0]

def value(line, name): return int(re.search(rf"{name}=(\d+)", line)[1])

def summon(n, run, mode, kind):
    n.send("hotkey")
    ordered = value(n.wait(" show "), "ordered_us")
    seen = value(n.wait("visible latency_us"), "latency_us")
    latencies.append([mode, run, kind, seen, ordered])

def conceal(n):
    n.send("esc")
    return n.wait(" hide ")

def hidden(n, run, mode, state, hide_line, since):
    """Waits until LONG seconds after hiding, then records memory and the CPU time used since then."""
    time.sleep(max(0, since + LONG - time.time()))
    with active:
        pid = record(run, mode, state, n)
        now = cpu_ns(pid)
        used = now - value(hide_line, "cpu_ns")
        if pid != pid_of(hide_line):
            # Before the restart, plus everything the new process has used.
            used = value(n.wait("rest_begin"), "cpu_ns") - value(hide_line, "cpu_ns") + now
            n.wait("ready")
        elif mode == "rest": problems.append(f"{mode} run {run} state {state}: no rest happened")
        cpu_rows.append([mode, run, STATES[state - 1], used / 1e6])
        text = subprocess.run(["vmmap", "--summary", str(pid)], capture_output=True, text=True).stdout
        open(os.path.join(OUT, f"vmmap-{mode}-run{run}-state{state}.txt"), "w").write(text)

def one(run, mode, key):
    try:
        with active:
            n = Note(os.path.join(ROOT, ".build", "measure", f"{mode}-{run}"), key, *(["--no-rest"] if mode == "no-rest" else []), text=SEED)
        if f"ctrl+option+{key}" not in n.log(): problems.append(f"{mode} run {run}: hotkey {key} was refused")
        time.sleep(10)
        with active:
            record(run, mode, 1, n)
            summon(n, run, mode, "first show")
            time.sleep(3)
            record(run, mode, 2, n)
            n.send("end", "type " + TYPED)
            n.wait("saved why=edit"); time.sleep(2)
            if len(n.note()) != len(SEED) + 200: problems.append(f"{mode} run {run}: typed text is {len(n.note()) - len(SEED)} bytes")
            record(run, mode, 3, n)
            line = conceal(n)
            since = time.time()
        time.sleep(30)
        with active: record(run, mode, 4, n)
        hidden(n, run, mode, 5, line, since)
        with active:
            summon(n, run, mode, "after 5 min hidden")
            time.sleep(3)
            record(run, mode, 6, n)
            conceal(n)
            for _ in range(10):
                time.sleep(0.3)
                summon(n, run, mode, "warm")
                time.sleep(0.3)
                line = conceal(n)
            since = time.time()
        hidden(n, run, mode, 7, line, since)
        n.quit()
    except BaseException as e:
        problems.append(f"{mode} run {run}: {type(e).__name__} {e}")

def after_rest():
    """10 summons that each come right after a restart, with a short rest timer to save time."""
    n = Note(os.path.join(ROOT, ".build", "measure", "latency"), "N", "--rest-after", "3", text=SEED)
    summon(n, 0, "rest", "first show")
    for _ in range(10):
        time.sleep(0.5)
        conceal(n); n.wait("rest_begin"); n.wait("ready")
        time.sleep(1)
        summon(n, 0, "rest", "after rest")
    n.quit()

RELEASE = os.path.join(ROOT, "build", "Notaloy.app")

def release():
    """The release build: launched, with an open window, and rested. It has no simulated input, so `open` shows the window,
    and the rested process starts with the same arguments that the app gives it."""
    folder = os.path.join(ROOT, ".build", "measure", "release")
    os.makedirs(folder, exist_ok=True)
    open(os.path.join(folder, "scratch.md"), "w").write(SEED)
    for run in range(1, RUNS + 1):
        for state, args, wait in ((1, [], 10), (2, [], 3), (5, ["--rested", "--view", "0,0,0.0,575,505,560,400"], LONG if run == 1 else 30)):
            if state != 2:
                subprocess.check_call(["open", "-n", "-g", RELEASE, "--args", "--notes", folder, "--key", "H", *args])
            else:
                subprocess.check_call(["open", RELEASE])
            time.sleep(wait)
            pids = [int(p) for p in subprocess.run(["pgrep", "-f", f"^{RELEASE}/Contents/MacOS/Notaloy .*{folder}"], capture_output=True, text=True).stdout.split()]
            if len(pids) != 1: problems.append(f"release run {run} state {state}: processes {pids}"); return
            name = STATES[state - 1] if state != 5 else f"rested for {wait} s"
            rows.append(["release", run, name, pids[0], footprint(pids[0]), rss(pids[0]), len(tree(pids[0])) - 1, time.strftime("%Y-%m-%dT%H:%M:%S%z")])
            print(f"release  run {run}  {name:32} {rows[-1][4] / 1e6:7.2f} MB", flush=True)
            if state != 1:
                subprocess.run(["osascript", "-e", 'tell application id "com.mimukit.notaloy" to quit'])
                time.sleep(1)

def save(name, head, body):
    with open(os.path.join(OUT, name), "w", newline="") as f: csv.writer(f).writerows([head] + body)

start = time.time()
# Another copy of the release app may be the owner's own.
other = subprocess.run(["pgrep", "-f", "/Notaloy.app/Contents/MacOS/Notaloy"], capture_output=True, text=True).stdout.split()
if other: sys.exit(f"Notaloy runs already (PID {', '.join(other)}). Quit it first.")
keys = iter("NMJKBH")
threads = [threading.Thread(target=one, args=(run, mode, next(keys))) for run in range(1, RUNS + 1) for mode in ("rest", "no-rest")]
for t in threads: t.start()
for t in threads: t.join()
try: after_rest()
except BaseException as e: problems.append(f"after rest latency: {type(e).__name__} {e}")
release()
order = {s: i for i, s in enumerate(STATES)}
rows.sort(key=lambda r: (r[0], r[1], order.get(r[2], 9))); cpu_rows.sort()
save("memory.csv", ["mode", "run", "state", "pid", "footprint_bytes", "rss_bytes", "child_processes", "time"], rows)
save("latency.csv", ["mode", "run", "kind", "hotkey_to_visible_us", "hotkey_to_ordered_front_us"], latencies)
save("cpu.csv", ["mode", "run", "state", "cpu_ms_while_hidden"], cpu_rows)

lines = [f"runs={RUNS} hidden_seconds={LONG} took={time.time() - start:.0f}s", "", "Footprint in MB (1 MB = 1,000,000 bytes)"]
for mode in ("rest", "no-rest"):
    for s in STATES:
        got = [r[4] / 1e6 for r in rows if r[0] == mode and r[2] == s]
        old = [r[5] / 1e6 for r in rows if r[0] == mode and r[2] == s]
        if got: lines.append(f"{mode:8} {s:32} " + " ".join(f"{g:7.2f}" for g in got) + f"   median {statistics.median(got):7.2f}   RSS median {statistics.median(old):7.2f}")
lines += [f"release  {r[2]:32} run {r[1]} {r[4] / 1e6:7.2f}" for r in rows if r[0] == "release"]
lines += ["", "CPU ms used while hidden"]
for mode in ("rest", "no-rest"):
    for s in (STATES[4], STATES[6]):
        got = [r[3] for r in cpu_rows if r[0] == mode and r[2] == s]
        if got: lines.append(f"{mode:8} {s:32} " + " ".join(f"{g:7.1f}" for g in got) + f"   median {statistics.median(got):7.1f}")
lines += ["", "Hotkey to visible, ms"]
for key in sorted({(l[0], l[2]) for l in latencies}):
    got = sorted(l[3] / 1e3 for l in latencies if (l[0], l[2]) == key)
    lines.append(f"{key[0]:8} {key[1]:20} n={len(got):2} min {got[0]:6.1f} median {statistics.median(got):6.1f} max {got[-1]:6.1f}")
lines += ["", "Problems: " + ("none" if not problems else "")] + problems
text = "\n".join(lines)
open(os.path.join(OUT, "summary.txt"), "w").write(text + "\n")
print("\n" + text)
sys.exit(bool(problems))
