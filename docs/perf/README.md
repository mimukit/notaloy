# Measurements

The limit is **15 MB** physical footprint after 5 minutes hidden, with rest mode on.

| Date | What | Hidden 5 minutes | Window open | Report |
|---|---|---:|---:|---|
| 2026-12-29 | Feasibility test, plain text view | 9.73 MB | 25.87 MB | [report](2026-12-29-feasibility.md) |
| 2026-12-29 | Design test, Markdown view | 9.85 MB | 34.98 MB | [report](2026-12-29-design.md) |
| open | This code base | not measured yet | not measured yet | |

An interrupted run of this code base gave 36.3 to 36.6 MB for the open window, which is more than the design test. The cause is not known yet. The next full measurement has to explain it.

## Method

`scripts/measure.sh` builds the app and runs `tests/measure.py`. Keep the Mac unlocked with the display on, and do not type while a window is open.

- **Value:** `phys_footprint` from `footprint -f bytes <pid>`, with all child processes. 1 MB is 1,000,000 bytes. RSS is only for information, because it counts memory that all apps share.
- **Runs:** 3 with rest and 3 with `--no-rest`, each in a new process. They wait at the same time, and only one at a time opens its window.
- **States:** launched, window open, after 200 typed characters, hidden for 30 seconds, hidden for 5 minutes, shown again, and hidden for 5 minutes after 10 cycles.
- **Build:** the test build, which has the same code and compiler options as the release build plus simulated input. The script then measures the release build in the three states that need no input: launched, window open and rested.
- **Hotkey to visible:** from the entry of the hotkey handler to the moment when AppKit reports that the window is on the screen. The time in the keyboard and the window server is not in it.
- **Key press:** `tests/check_editor.py timing` types 200 characters in a short note and in one with 2,000 lines. It counts styling, layout and drawing.
- **CPU:** user and system time during the 5 hidden minutes, with the restart.

The results go to `.build/results`. Before you add them here, remove process IDs, times and personal paths. Do not add `vmmap` output or logs.
