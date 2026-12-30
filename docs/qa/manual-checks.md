# Manual checks

The automatic checks simulate their input inside the app. These points need a person, a real keyboard and a real pointer. Use the release build, and write the date, the commit and the result in your pull request.

Prepare a folder with the sample note, so that your own notes stay out of it:

```sh
scripts/build.sh
mkdir -p .build/qa && cp tests/sample.md .build/qa/scratch.md
open -n build/Notaloy.app --args --notes "$PWD/.build/qa"
```

Quit Notaloy from its menu bar icon when you are done.

| # | Do this | Correct result |
|---|---|---|
| 1 | Press Ctrl+Option+N, then move the cursor away from the first paragraph. Hold Command and click "the Markdown site" | The browser opens `https://commonmark.org/help/` |
| 2 | Click the same link without Command | The cursor moves there, the address appears, and no browser opens |
| 3 | Keep the window open and change the appearance in System Settings between Light and Dark | Background, text, icons, checkboxes and code background all change at once |
| 4 | Turn on Reduce Motion in System Settings, Accessibility. Move the pointer in and out of the window | The word count appears and disappears without a fade |
| 5 | Turn Reduce Motion off and do the same | The word count fades in and out |
| 6 | Rest the pointer on each of the two icons at the top right | A tooltip with "New note" or "Note list" appears, and the icon gets brighter. A click does nothing |
| 7 | Drag the empty part of the title bar | The window moves |
| 8 | In a heading, in normal text and inside bold text, type জ্ঞ, ক্ষ and স্ত্র with a Bangla input method | No letter is lost or cut off, the cursor does not jump, and the composition does not end too early |
| 9 | Press Esc and wait 70 seconds. Look at the menu bar, then press Ctrl+Option+N | The icon is still there, and the window opens with the same text, cursor and position |
