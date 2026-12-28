# QuickNoteUI design test

A copy of the QuickNote feasibility app with a Markdown viewer design. It answers one question: does the design keep the app at or below 15 MB after 5 minutes hidden? The answer is yes, with a median of 9.85 MB.

Ctrl+Option+M shows and hides the window. The note is `test-notes/note.md` next to the app. Copy `sample/note.md` there for a note that shows every style.

```sh
./build.sh        # release build, writes QuickNoteUI.app
blood test        # Markdown rules
./check_ui.py     # files, movement, selection, undo, timing, 20 cycles
./check.py        # failed save, hotkey conflict, 20 cycles at the end of the note
./measure.sh      # about 13 minutes, writes CSV files to results/
```

- `markdown.blood` decides what each paragraph and each character is. It never changes the text.
- `native/theme.m` holds every colour, font and distance.
- `native/layout.m` hides marks and draws checkboxes, code backgrounds and quote bars.
- `native/editor.m` has the window, the styling after an edit and the active line.
- `native/control.m` runs test commands, only with `--control`.
- `main.blood` and `native/app.m` come from the first app and work as described in its README.

No third-party code is copied.
