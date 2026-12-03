# UI rules

Rules for every FreeAppStore app, in four sections. Each rule says what to do, why,
and how to verify it. They come from bugs that shipped in real apps; follow them
while building, not after. Component details live in [ui.md](ui.md); the test
recipe in [app-verification.md](app-verification.md).

**Checked** means `fas screencheck` (or `fas check` for static rules) reports a
finding for it; see [cli.md](cli.md#fas-screencheck) for which findings fail the run.
Everything else you verify by hand. Where a rule is guidance, it says so.

Test at 320×640 and 390×844 (phones), 844×390 (landscape phone, touch) and
1280×800 (desktop), each at the default and the Huge text size (175%).

## Viewport & layout

1. **Never scroll sideways, never crop a control.** From 320px wide, at every text
   size, the page does not scroll horizontally. Wide content (tables, code, canvases)
   scrolls in its own box. *Why:* sideways scroll and cropped controls make an app
   unusable at large text. *Verify:* **checked, fails the run** (overflow); also look at real
   controls, since a crop can happen without overflow.
2. **Size full-height layouts with `dvh` or `svh`, never `100vh`.** `100vh` is the
   tallest the viewport gets, so on a phone with a visible browser bar the bottom of
   the page sits under it. Use `100dvh` for a container that follows the bar and
   `100svh` for one that must always fit. *Verify:* **checked** (`fas check`,
   `unsafe-vh`).
3. **Content follows the text size; the frame does not.** Reading text, lists and
   forms use `rem` so the text-size setting enlarges them. Bars you build yourself
   (see rule 19) keep a fixed height at every text size; their labels may grow with
   it up to a cap. *Why:* chrome that grows with the text pushes content out.
   *Verify:* **checked** (bar heights unchanged and bar text ≤ 14px at Huge text).
4. **Pad every safe area once, and let content clear fixed bars.** Fixed bars at the
   bottom pad `env(safe-area-inset-bottom)`; in landscape the top bar, content and
   bottom bars also pad `env(safe-area-inset-left)` and `-right` (the notch side).
   Content scrolls fully clear of a bar using its real height, and toasts and menus
   open above it. *Why:* padding twice leaves a gap, not at all leaves controls
   under the home indicator or notch. *Verify:* **checked** (bottom bars and
   clearance); side insets by hand on a notched device or its emulation.
5. **Design for a phone on its side.** It is about 390px tall: bars stay one row,
   there is no status bar (the SDK hides it on a touch device in landscape), and
   nothing relies on vertical room. *Verify:* **checked** at 844×390 with touch.
6. **Text of any length and script.** Use logical properties (`ms-*`, `pe-*`,
   `text-start`) instead of left/right, let words wrap (`[overflow-wrap:anywhere]`),
   and leave room for translated, CJK and right-to-left text; don't assume one
   word per line height. Prefer container queries (`@container`) over viewport
   breakpoints for components that live in different-width places. *Verify by
   hand:* set `dir="rtl"` on `<html>` and paste a long unbroken string.
7. **Every screen has its four states.** Loading, empty, error and offline each show
   something useful with a way forward (retry, create the first item). Use the
   Shell's `useOnline()` and error/loading fallbacks. *Why:* a blank screen reads as
   a broken app. *Verify by hand:* throttle to offline, return empty data, throw.
8. **Design note (guidance, not checked): the screen shows the task.** Credits,
   sources, technical notes, per-item options and long explanations go in a dialog or
   a detail screen. No hero heading or intro text above the content.

Fixed in: [books dbe4dbd](https://github.com/freeappstore-online/books/commit/dbe4dbd),
[language 6ad14b5](https://github.com/freeappstore-online/language/commit/6ad14b5),
[accompanist 4eef096](https://github.com/freeappstore-online/accompanist/commit/4eef096),
[sayback#48](https://github.com/freeappstore-online/sayback/issues/48),
[platform#915](https://github.com/freeappstore-online/platform/issues/915),
[books 7d88a13](https://github.com/freeappstore-online/books/commit/7d88a13),
[sayback#49](https://github.com/freeappstore-online/sayback/issues/49),
[platform#916](https://github.com/freeappstore-online/platform/issues/916),
[sayback e69ee78](https://github.com/freeappstore-online/sayback/commit/e69ee78),
[platform#913](https://github.com/freeappstore-online/platform/issues/913),
[sayback 80924b2](https://github.com/freeappstore-online/sayback/commit/80924b2).

## Touch & input

9. **Targets: 44×44px on touch, at least 24×24px with a mouse.** Every button, chip,
   toggle and menu item, with room between neighbours. WCAG 2.2 (2.5.8, AA) requires
   24×24 CSS px; 44 is Apple's guideline and WCAG's AAA (2.5.5), and Material uses
   48dp, so touch gets the larger size. Inline links in a sentence are exempt.
   *Verify:* **checked** (44 on the touch viewports, 24 on desktop).
10. **Inputs use a 16px font and zoom stays on.** iOS Safari zooms into a focused
    input under 16px and leaves the page zoomed. Never disable page zoom
    (`user-scalable=no`, `maximum-scale=1`). Add `touch-action: manipulation` to
    controls that are tapped quickly, to stop double-tap zoom. *Verify:*
    **checked, fails the run** (font size).
11. **The on-screen keyboard never hides the focused field or a bottom bar.** Keep
    the focused field in view (`scrollIntoView({ block: 'nearest' })` on focus), and
    track `window.visualViewport` for layouts that pin something to the bottom.
    Where supported (Chromium), `interactive-widget=resizes-content` in the viewport
    meta makes the layout shrink with the keyboard; iOS Safari ignores it, so don't
    depend on it. *Verify by hand:* focus the last field on a phone.
12. **Gestures don't fight the browser.** Use `overscroll-behavior: contain` on
    inner scrollers and sheets so they don't trigger pull-to-refresh or swipe-back
    behind them. Keep text selectable and long-press working on content (don't set
    `user-select: none` on text; limit it to controls and game surfaces). Offer a
    button for anything a swipe or long-press does. *Verify by hand.*
13. **Prefer native overlays.** A modal is `<dialog>` opened with `showModal()`; a
    menu or popover uses the Popover API where supported, which gives tap-outside
    (light dismiss) and Escape for free. Or use the SDK `Modal` and `ConfirmDialog`.
    Escape closes only the topmost one; focus returns to the control that opened it.
    See [Overlays](ui.md#overlays). *Verify by hand.*

Fixed in: [books 73ba1d0](https://github.com/freeappstore-online/books/commit/73ba1d0),
[books 622b116](https://github.com/freeappstore-online/books/commit/622b116),
[books 8168924](https://github.com/freeappstore-online/books/commit/8168924),
[calories d6eb68f](https://github.com/freeappstore-online/calories/commit/d6eb68f).

## Accessibility

14. **Contrast holds in both themes.** Text, icons, highlights and selection marks
    meet WCAG AA (4.5:1 text, 3:1 large text and UI parts) in light and dark. Use
    the token colours (`text-ink`, `text-muted`, `bg-panel`); a highlight behind
    text needs ink-coloured text. *Verify by hand,* both themes.
15. **Respect `prefers-reduced-motion`.** Wrap non-essential animation and
    transitions in `@media (prefers-reduced-motion: no-preference)` (or turn them
    off under `reduce`), including auto-playing and parallax effects. *Verify by
    hand:* enable Reduce motion in the OS.
16. **Work under `forced-colors`.** In Windows High Contrast the system replaces
    your colours. Don't convey state by colour or background alone, keep borders on
    controls, and use system colours (`CanvasText`, `Highlight`) for custom
    focus or selection marks. *Verify by hand:* emulate `forced-colors: active` in
    DevTools.
17. **Keyboard and names.** Everything works with the keyboard, focus is visible,
    every icon-only button has an `aria-label`, and each screen has one `<h1>`
    (visually hidden is fine). See [Screens](ui.md#screens). *Verify by hand:* tab
    through every screen.

Fixed in: [books fc64a9c](https://github.com/freeappstore-online/books/commit/fc64a9c).

## The frame belongs to the SDK

18. **One top bar; on phones, tabs go at the bottom.** The Shell top bar is the only
    bar at the top, one row high at every width and text size. Screen actions go in
    it as icon buttons with an `aria-label`. For three to five primary screens,
    opt in to the Shell's bottom tab bar (`navPlacement="bottom"`): on phones the
    tabs sit at the bottom, the top bar keeps the actions, and the status
    bar is not rendered. Wider screens keep tabs in the top bar. See
    [Phones: top bar, bottom tabs, content first](ui.md#phones-top-bar-bottom-tabs-content-first).
    *Verify:* **checked** (a top bar that is not 49px fails the run; the bottom tab bar's
    height and the status bar under it warn).
19. **Don't fight the frame.** Take bar sizes, safe areas and the status bar from the
    SDK; don't restate or override its classes. An app with its own bottom bar (a
    player) sets `statusBar={false}` and pads the safe area itself, or puts
    `<StatusBar />` inside its bar, never both. Keep the SDK `@source` and `@theme`
    lines in `index.css` and custom CSS in `@layer components`
    ([Styling](ui.md#styling)). When an SDK component looks wrong, update the SDK or
    report it. *Why:* frame fixes ship in the SDK and a local override pins the bug.
20. **Stay on the current SDK.** A `0.x` caret range never crosses a minor version
    (`^0.20.0` never gets 0.21). Keep the range on the latest minor. *Verify:*
    **checked** (`fas check` warns when the SDK is behind).

Fixed in: [sayback#35](https://github.com/freeappstore-online/sayback/issues/35),
[spreadsheet 5aeecce](https://github.com/freeappstore-online/spreadsheet/commit/5aeecce),
[platform#908](https://github.com/freeappstore-online/platform/issues/908),
[dodge-drop 6869e7a](https://github.com/freeappstore-online/dodge-drop/commit/6869e7a).
