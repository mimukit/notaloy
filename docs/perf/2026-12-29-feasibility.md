# Feasibility test, 2026-12-29

The first test, with a plain text view and the working name QuickNote. This is a copy of its report without private data. The app and its scripts are in the first commit of this repository in a later form.

**Decision: PASS.** With rest mode on, the median physical footprint after 5 minutes hidden is **9.73 MB** (9,732,864 bytes, 9.28 MiB). The limit is 15 MB. The tester reported that Bangla typing works, but the letter group জ্ঞ has no saved proof (see "Gaps").

The pass depends on the restart. With `--no-rest`, the same app keeps 31.10 MB after 5 minutes hidden, which would be a STOP.

## Environment

| Item | Value |
|---|---|
| Mac | Mac14,2, Apple M2, 8 GB, on battery (about 40%) |
| macOS | 27.3 (26C62) |
| Blood | 0.0.25, pinned in `package.blood` |
| Compiler | Apple clang 21.0.0, Command Line Tools |
| Build | `blood build --release`, ad-hoc signature, started from `QuickNote.app` with `open`, no debugger |
| Date | 2026-12-29, one session |

## Physical footprint

From `footprint -f bytes <pid>`, in MB (1 MB = 1,000,000 bytes). No run had child processes. RSS is secondary.

### Rest mode on

| State | Run 1 | Run 2 | Run 3 | Median | Median RSS |
|---|---:|---:|---:|---:|---:|
| 1. Launched, window never shown | 10.03 | 9.95 | 9.95 | 9.95 | 25.2 |
| 2. Window open, note loaded | 25.87 | 26.10 | 25.87 | 25.87 | 95.2 |
| 3. After 200 typed characters | 31.56 | 31.70 | 31.54 | 31.56 | 100.9 |
| 4. Hidden for 30 seconds | 32.15 | 32.31 | 31.26 | 32.15 | 63.1 |
| **5. Hidden for 5 minutes** | **9.68** | **9.73** | **9.80** | **9.73** | 23.6 |
| 6. Shown again after rest | 26.02 | 25.90 | 25.89 | 25.90 | 95.1 |
| 7. Hidden for 5 minutes after 10 cycles | 9.73 | 9.63 | 9.73 | 9.73 | 36.0 |

### `--no-rest`

| State | Run 1 | Run 2 | Run 3 | Median | Median RSS |
|---|---:|---:|---:|---:|---:|
| 1. Launched, window never shown | 9.98 | 9.91 | 9.90 | 9.91 | 25.1 |
| 2. Window open, note loaded | 25.79 | 26.02 | 25.72 | 25.79 | 95.1 |
| 3. After 200 typed characters | 31.39 | 31.75 | 31.36 | 31.39 | 100.8 |
| 4. Hidden for 30 seconds | 32.05 | 31.15 | 31.15 | 31.15 | 31.0 |
| 5. Hidden for 5 minutes | 31.05 | 31.10 | 31.10 | 31.10 | 22.1 |
| 6. Shown again | 31.23 | 31.18 | 31.29 | 31.23 | 32.8 |
| 7. Hidden for 5 minutes after 10 cycles | 31.31 | 31.29 | 31.33 | 31.31 | 24.7 |

For the first 60 seconds after hiding, rest mode saves nothing. The app keeps about 32 MB until it restarts.

## CPU time while hidden

CPU milliseconds used in 5 minutes. The rest-mode values include the restart and the start of the new process, but not the last moments of the old process after it logs `rest_begin`.

| Mode | State | Run 1 | Run 2 | Run 3 | Median |
|---|---|---:|---:|---:|---:|
| rest | 5 | 210.4 | 113.7 | 110.3 | 113.7 |
| rest | 7 | 118.6 | 99.0 | 105.7 | 105.7 |
| `--no-rest` | 5 | 44.8 | 47.5 | 48.7 | 47.5 |
| `--no-rest` | 7 | 20.4 | 23.2 | 24.7 | 23.2 |

113.7 ms in 5 minutes is 0.04% of one core.

## Hotkey to visible window

The start is the entry of the app's Carbon hotkey handler. "Visible" is the moment AppKit reports through `windowDidChangeOcclusionState` that the panel is on screen. Both use `CLOCK_UPTIME_RAW`. The time before the handler (keyboard and window server) is not included.

| Case | Samples | Min | Median | Max |
|---|---:|---:|---:|---:|
| Warm, rest mode | 30 | 28.5 ms | 35.8 ms | 43.4 ms |
| Warm, `--no-rest` | 30 | 27.0 ms | 34.6 ms | 43.2 ms |
| After rest, 3 second rest timer | 10 | 137.0 ms | 142.3 ms | 148.2 ms |
| After rest, 5 minutes hidden | 3 | 116.5 ms | 133.5 ms | 358.9 ms |
| First show, rest mode | 4 | 122.3 ms | 243.3 ms | 379.7 ms |
| First show, `--no-rest` | 3 | 116.3 ms | 130.0 ms | 133.8 ms |

One of the three summons after a real 5-minute rest took 359 ms.

## Size and build time

| Item | Value |
|---|---|
| Binary | 308,320 bytes |
| `QuickNote.app` | 311,170 bytes of files, 312 KB on disk |
| Clean release build | 4.23 s, 3.32 s, 3.00 s (median 3.32 s) |

A clean build starts with an empty compiler store. It still uses the precompiled standard library that comes with Blood.

## Largest memory regions after 5 minutes hidden

From `vmmap --summary`, run 2 of each mode, ordered by dirty plus swapped memory.

| Rest mode | MiB | `--no-rest` | MiB |
|---|---:|---|---:|
| Malloc Small | 4.72 | Malloc Small | 13.26 |
| `__DATA_DIRTY` | 1.06 | IOSurface | 5.28 |
| `__DATA` | 0.58 | `__DATA_DIRTY` | 1.91 |
| page table in kernel | 0.52 | `__DATA` | 1.56 |
| Malloc Metadata | 0.41 | IOAccelerator (graphics) | 1.30 |

An AppKit window also keeps its graphics memory when it is hidden (IOSurface and IOAccelerator). So leaving out Blood's `ui` package does not avoid this problem. The restart does.

## Correctness checks

| Check | Result | How |
|---|---|---|
| Text after 20 cycles of edit, hide, rest and summon | 20 of 20 file hashes match | automatic |
| One process after each rest, with a new PID | 20 of 20 | automatic |
| Cursor, scroll position and window frame after rest | 19 of 19 | automatic |
| Rested process has no panel and no text view | pass | automatic |
| Undo, redo, copy and paste | pass | automatic |
| Failed save stops the restart and keeps the text | pass | automatic |
| Hotkey in use is refused and another one is chosen | pass | automatic |
| No restyle during a simulated composition | pass | automatic |
| Bangla with a real input method | tester reported all correct | manual |
| Hotkey after rest with real key presses | worked after both logged rests | manual |
| Menu bar icon after rest | tester saw it | manual |

## Gaps

- **Bangla জ্ঞ is not confirmed by a file.** The tester answered "all correct" for the requested line. The saved note has other Bangla text, which contains ক্ষ and স্ত্র but not জ্ঞ.
- **Real hotkey presses after rest: 2, not 20.** The automatic cycles send the Carbon hotkey event inside the app. That tests the handler, not the delivery by macOS.
- **Typing in the automatic checks and measurements is simulated.** The key events go into the app's own event queue, because this session has no Accessibility permission. The privacy settings were not changed.
- **Raycast, Antinote and Margin were not measured.** They are not running, and Spotlight finds no copy on this Mac.
- **All 6 runs waited at the same time**, not only the two modes. Each had its own hotkey and notes folder, and only one opened its window at a time.
- **The measured processes had the test control on.** One extra start without it used 9.95 MB in state 1, the same as with it. State 5 was not repeated without it.
- **One run of the editing check failed** when keyboard commands had no effect. The user was active just before the repeats, so lost panel focus is the likely cause, but it is not proven. The five later runs passed.
- **The undo history is lost at each rest.**
- One Mac, one session and a note of about 1 KB. Larger notes were not measured.

## Raw data

[memory.csv](data/feasibility/memory.csv), [cpu.csv](data/feasibility/cpu.csv) and [latency.csv](data/feasibility/latency.csv), without process IDs and times.
