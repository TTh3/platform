# UI rules

Twelve rules for every FreeAppStore app. Each one comes from a bug that shipped in
real apps and was fixed afterwards. Follow them while building, not after.
`fas screencheck` checks most of them (marked **checked**); test the rest by hand.
Component details live in [ui.md](ui.md); the test recipe in
[app-verification.md](app-verification.md).

Test sizes: 320×640 and 390×844 (phones), 844×390 (landscape phone, touch),
1280×800 (desktop), each at the default and the Huge text size (175%).

## 1. One top bar, 49px, one row

The Shell top bar is the only bar at the top, one row high (49px) at every width,
orientation and text size. Screen tabs and actions go in it as 44px icon buttons
with an `aria-label`. See [Phones: one top bar, content first](ui.md#phones-one-top-bar-content-first).
**Checked.**
Fixed in: [sayback#35](https://github.com/freeappstore-online/sayback/issues/35),
[spreadsheet 5aeecce](https://github.com/freeappstore-online/spreadsheet/commit/5aeecce),
[platform#908](https://github.com/freeappstore-online/platform/issues/908).

## 2. Chrome in px, content follows the text size

Bars, icon buttons, tab labels, badges and the status bar are sized in `px`
(`h-[44px]`, `text-[12px]`, `gap-[8px]`). Reading text, lists and forms use `rem`
(Tailwind's default scale) so the text-size setting enlarges them. Chrome sized in
`rem` grows at Huge text and pushes everything else out. **Checked.**
Fixed in: [sayback#48](https://github.com/freeappstore-online/sayback/issues/48),
[platform#915](https://github.com/freeappstore-online/platform/issues/915),
[books 38063bf](https://github.com/freeappstore-online/books/commit/38063bf).

## 3. No sideways scroll, nothing cut off

From 320px wide, at every text size, the page never scrolls sideways and no control
is cropped. Long words wrap (`[overflow-wrap:anywhere]`), wide content scrolls in its
own box, decorative shapes are clipped. Check real controls, not only `scrollWidth`.
**Checked** (overflow).
Fixed in: [books dbe4dbd](https://github.com/freeappstore-online/books/commit/dbe4dbd),
[language 6ad14b5](https://github.com/freeappstore-online/language/commit/6ad14b5),
[accompanist 4eef096](https://github.com/freeappstore-online/accompanist/commit/4eef096).

## 4. Bottom bars pad the safe area once, and content clears them

The Shell's status bar is the bottom strip of an installed app: 16px, or the home
indicator's safe area with its text at the top, never the two added. An app with its
own bottom bar (a player, playback controls) either sets `statusBar={false}` and pads
`env(safe-area-inset-bottom)` itself, or puts `<StatusBar />` inside its bar. Never
both. Content scrolls fully clear of the bar using its real height, and toasts and
menus open above it. **Checked.**
Fixed in: [books 7d88a13](https://github.com/freeappstore-online/books/commit/7d88a13),
[books b9c003b](https://github.com/freeappstore-online/books/commit/b9c003b),
[sayback#49](https://github.com/freeappstore-online/sayback/issues/49),
[platform#916](https://github.com/freeappstore-online/platform/issues/916).

## 5. Landscape phones are short

A phone on its side is about 390px tall. The top bar stays one row, the app name
gives way to tabs and actions, and there is no status bar (the SDK hides it on a
touch device in landscape). Test 844×390 with touch. **Checked.**
Fixed in: [sayback e69ee78](https://github.com/freeappstore-online/sayback/commit/e69ee78),
[platform#913](https://github.com/freeappstore-online/platform/issues/913).

## 6. Every control is a 44px target

Every button, link button, chip, toggle and menu item, not only the top bar's, is at
least 44×44px, with room between neighbours. Inline links inside a sentence are
the exception. **Checked.**
Fixed in: [books 73ba1d0](https://github.com/freeappstore-online/books/commit/73ba1d0).

## 7. Inputs are 16px, and zoom stays on

Text inputs, selects and textareas use at least a 16px font: iOS zooms the page into
anything smaller and leaves it zoomed. Never disable page zoom. Use
`touch-action: manipulation` on controls that are tapped quickly, to stop
double-tap zoom. **Checked** (font size).
Fixed in: [books 622b116](https://github.com/freeappstore-online/books/commit/622b116),
[books 73ba1d0](https://github.com/freeappstore-online/books/commit/73ba1d0).

## 8. Menus and dialogs close the expected way

Use the SDK `Modal` and `ConfirmDialog`. Menus, sheets and popovers close on a tap
outside and on Escape; Escape closes only the topmost one; focus returns to the
control that opened it. See [Overlays](ui.md#overlays).
Fixed in: [books 8168924](https://github.com/freeappstore-online/books/commit/8168924),
[calories d6eb68f](https://github.com/freeappstore-online/calories/commit/d6eb68f).

## 9. The screen shows the task; details go one tap away

The main screen shows what the person is doing. Credits, sources, technical notes,
per-item options and long explanations go in a dialog or a detail screen. No hero
heading or intro text above the content.
Fixed in: [sayback 80924b2](https://github.com/freeappstore-online/sayback/commit/80924b2),
[sayback#44](https://github.com/freeappstore-online/sayback/issues/44).

## 10. Contrast holds in both themes

Text, icons, highlights and selection marks meet WCAG AA in light and dark. Use the
token colours (`text-ink`, `text-muted`, `bg-panel`); a highlight colour behind text
needs ink-coloured text.
Fixed in: [books fc64a9c](https://github.com/freeappstore-online/books/commit/fc64a9c).

## 11. Keep the styling wiring; don't override the SDK

Keep the SDK `@source` and `@theme` lines in `index.css`, or the SDK's classes are
never generated and its components render unstyled. Custom CSS goes in
`@layer components` ([Styling](ui.md#styling)). When an SDK component looks wrong,
update the SDK or report it. Don't override its classes from the app.
Fixed in: [dodge-drop 6869e7a](https://github.com/freeappstore-online/dodge-drop/commit/6869e7a).

## 12. Stay on the current SDK

Frame fixes (top bar, status bar, settings, safe areas) ship in `@freeappstore/sdk`.
A `0.x` caret range never crosses a minor version: `^0.20.0` never gets 0.21. Keep the
range on the latest minor; `fas check` warns when it falls behind.
Fixed in: sayback needed app CSS for [platform#913](https://github.com/freeappstore-online/platform/issues/913),
[#915](https://github.com/freeappstore-online/platform/issues/915) and
[#916](https://github.com/freeappstore-online/platform/issues/916) because it was on 0.20.
