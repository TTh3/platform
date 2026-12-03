# UI Components

> Building or fixing a screen? Start with the [UI rules](ui-rules.md): short rules, each with
> why and how to verify it.

See [DESIGN-SYSTEM.md](https://github.com/freeappstore-online/platform/blob/main/DESIGN-SYSTEM.md) for the storefront styling and surface
contract, including opaque floating UI and opt-in glass.

Drop-in React components from `@freeappstore/sdk/ui`. Components use CSS custom properties (`--ink`, `--accent`, etc.) to blend into your app's theme.

```tsx
import {
  // App shell (start here)
  Shell, PageHeader, useToast, useDocumentTitle, useOnline, NavBar,
  ProfileMenu, ProfilePage, AccountSection, SignInPrompt, useSetting,
  ToastProvider, ShellErrorBoundary, SkipLink, useRouteChangeEffects,
  routeUrl, routeHref, canFollowLink, profileReturnHref, useCurrentLocation, isLocalRoute,
  // Auth & identity
  Avatar, SignInButton,
  // Controls
  ThemeToggle, TextSizeToggle,
  // Friends
  AddFriendButton, FriendRequestBadge, FriendsList,
  // Voice
  VoiceButton, VoiceTextArea,
  // Feedback
  Spinner, Badge, ProgressBar, EmptyState, ErrorBoundary,
  // Data display
  Card, ListRow, Tabs,
  // Overlays
  Modal, ConfirmDialog,
  // Input
  SearchInput,
  // API keys
  KeyPrompt,
  // Info
  BuildInfo, StatusBar, Footer,
} from '@freeappstore/sdk/ui';
```

## Shell: the standard app frame

`Shell` is the supported default frame. It stays put while screens change
inside it: topbar, primary navigation, error handling, toasts and an offline
banner. New apps from VibeCode and `fas init` start inside it. A custom frame,
sidebar, bottom nav, or detail route is allowed when it keeps the
[composable starter contract](composable-starter-contract.md).

```tsx
import { initApp } from '@freeappstore/sdk';
import { type NavItem, PageHeader, Shell } from '@freeappstore/sdk/ui';

const fas = initApp({ appId: 'my-app' });

const NAV: NavItem[] = [
  { label: 'Notes', href: '/', title: 'Notes' },
  { label: 'Tags', href: '/tags', title: 'Tags — Notes' },
];

export default function App() {
  return (
    <Shell app={fas} appName="Notes" nav={NAV}>
      {location.pathname === '/tags' ? <TagsScreen /> : <NotesScreen />}
    </Shell>
  );
}

function TagsScreen() {
  return <PageHeader title="Tags" description="Group your notes." />;
}
```

What you get, with nothing to enable:

| Part | What it does |
|------|--------------|
| **Topbar** | `<header>` for navigation only: the main navigation and a 44px settings icon linking to Settings, in every mode. No avatar and no sign-in button. The app's name is not shown here; it lives in the status bar. On the built-in Settings page, the icon position becomes a 24px X close link.  A fixed 49px (44px targets, 2px padding, border) at every text size: only page content follows the text-size setting. |
| **Main navigation** | From `nav`: a `<nav aria-label="Main">` in the topbar, the current screen marked `aria-current="page"` (`/tags/42` marks `/tags`), 44px targets and visible focus. Up to four items that all have an `icon` stay in the bar on phones as compact icon-over-word buttons; otherwise below 640px they fold into a menu button (Escape or a click outside closes it). Give every item an icon. |
| **`<main id="main">`** | Your screens render here. |
| **Error boundary** | A screen that throws while rendering shows **Try again** instead of a white page; the topbar stays. The error is recorded in `fas.log` (category `react.error-boundary`). Moving to another screen clears it. |
| **Loading** | A `<Suspense>` spinner while a `React.lazy` screen loads. |
| **Toasts** | One polite live region. `useToast().show(message, { variant, duration })`. |
| **Offline banner** | Shown under the topbar while the connection is down; announced, dismissible, cleared on reconnect. `useOnline()` gives screens the same signal. |
| **Tab titles** | A `title` on a nav item becomes the tab title on its route; `useDocumentTitle()` in a screen overrides it. |
| **Skip link** | "Skip to content", the first focusable element, hidden until focused. |
| **Route changes** | With `onNavigate`: forward navigation follows a fragment target or scrolls to the top; back/forward restores the position. Without a fragment, focus moves to the screen's `PageHeader` (else `<main>`). |
| **Status bar** | Installed apps only: a fixed 16px strip at the very bottom, and the only place the app's name shows. It reads **{appName} · timer.freeappstore.online**; the address opens the app in a browser tab. It keeps buttons out of the curved bottom edge and home indicator, pads for the home indicator, and doesn't follow the text-size setting. A browser tab shows no bar. `statusBar={false}` removes it. |
| **Settings** | One built-in page at `/settings` (`/profile` redirects to it), in this order: your preferences (the `settings` prop, then `children`), Appearance (theme and text size), Install (the steps for this device in a browser tab, and a link to [where app data is kept](https://freeappstore.online/your-data)), **Account** (only with `signIn`), About. |
| **About** | The built-in Settings page ends with **About {appName}**: your `about` text, then a link to the app's FreeAppStore listing (`https://freeappstore.online/apps/<app-id>`), always present. An app's About never gets its own screen or nav item. |
| **Bottom safe area** | Padding for the home indicator: the status bar's when installed, otherwise the frame's own. No platform attribution bar in browser or installed mode. |

FreeAppStore is free, so there is no subscription or upgrade screen: the only
gate is the optional sign-in gate.

### Settings: preferences saved by default

Declare the app's preferences once. Shell renders them at the top of Settings and
saves them on the device (through `@freeappstore/sdk/persist`, key
`fas:<appId>.settings:<key>`), across sessions and tabs. Nothing to wire.

```tsx
const SETTINGS: SettingDefinition[] = [
  { key: 'speed', label: 'Playback speed', type: 'select', options: ['0.5', '1', '2'], default: '1' },
  { key: 'autoplay', label: 'Autoplay', type: 'toggle', default: true },
];

<Shell app={fas} nav={NAV} settings={SETTINGS}>{screens}</Shell>

function Player() {
  const [speed, setSpeed] = useSetting<string>('speed');
  // ...
}
```

Types: `toggle` (boolean), `select` (`options` as strings or `{ value, label }`),
`number` and `slider` (`min`, `max`, `step`) and `text`. `key` is 1-64 characters of
letters, digits, `.`, `_` or `-`. A saved value that no longer fits the declaration
(a removed option, a value out of range) falls back to `default`. If storage is blocked
the value lasts for the session. For controls a declaration cannot express, set
`profileHref` to an app route that renders `<ProfilePage app={fas} settings={SETTINGS}>` with your
controls as `children`. Apps that use accounts add `signIn`; features that need one render
`<SignInPrompt app={fas} action="report this app" />`.

### Props

| Prop | Description |
|------|-------------|
| `app` | The `initApp()` instance. Required. |
| `appName` | Shown in the bottom status bar, the tab title and Settings' About. Not in the topbar. |
| `nav` | The app's screens: `{ label, href, icon?, title? }[]`. No `nav` (or an empty list): no navbar. |
| `onNavigate(href)` | Client-side navigation for nav clicks, e.g. `history.pushState` + your route state, or a router's `navigate`. Without it, nav items are ordinary links (the host serves your app for any path). |
| `renderNav({ items, currentPath, onNavigate })` | Replace the built-in navbar; the result still goes in the topbar. Render a `<nav aria-label="Main">`. |
| `navPlacement` | `'top'` (default) or `'bottom'`. With `'bottom'`, below 640px wide the built-in nav becomes a fixed bottom tab bar: the same `<nav aria-label="Main" data-fas-bottom-nav>`, icon over label, 49px plus the bottom safe area (icon-only, 44px, on a touch device in landscape). It owns the bottom safe area, so the status bar is not rendered while it shows; `main` reserves its height and toasts sit above it. Use it for 3 to 5 primary screens, each with an `icon`. From 640px up, and with `renderNav`, the nav stays in the topbar. Labels grow with the text size up to 14px; the bar's height never changes. |
| `headerActions` | Header control slot, rendered beside the settings icon inside `[data-fas-header-actions]`. App buttons go here. On the built-in Settings page the settings icon becomes a 24px X close link in the same 44px target, with accessible name `Close settings`. App-owned `profileHref` pages keep their own header and navigation behavior. |
| `profileHref` | Optional app-owned settings route, e.g. `/account`. Omit to use the built-in `/settings` page. Clicks on the settings icon navigate using `onNavigate` when supplied; modified clicks retain native behavior. A custom route renders its own page. See the migration note below. |
| `settings` | The app's preferences, declared once: `{ key, label, type, default, ... }[]` with `type` `toggle`, `select` (`options`), `number` or `slider` (`min`, `max`, `step`) or `text`. Shell renders them at the top of Settings and saves each value on the device through `@freeappstore/sdk/persist` (`fas:<appId>.settings:<key>`), so they survive reloads and follow changes made in other tabs, with no app code. Read and change one with `useSetting(key)`. |
| `signIn` | Default `false`: the app has no accounts, and Settings has no Account section. Set `true` when the app uses accounts: Settings gains **Account** (sign in with GitHub or Google, identity, friends, API keys, sign out, delete account) and `requireAuth` takes effect. It never changes the topbar. |
| `requireAuth` | Protect app content until sign-in; the topbar and Settings stay accessible. Needs `signIn`. Default `false`. |
| `showThemeToggle` | Default `true`. Whether Settings → Appearance offers the theme choice. |
| `about` | What the app is, shown at the very bottom of the built-in Settings page above the always-present link to the app's FreeAppStore listing. Put About here; never as a screen or nav item. |
| `statusBar` | Default `true`. The 16px bottom strip of an installed app: its name and address. Not shown in a browser tab. Set `false` for a full-bleed canvas or an app with its own bottom bar. |
| `headerAppearance` | Default `true`. With an app-owned `profileHref`, the topbar shows the text-size and theme buttons. Set `false` when that profile page offers them itself, for example by rendering `ProfilePage`. |
| `renderError({ error, reset })` | Replace the error fallback. |
| `renderLoading()` | Replace the loading spinner. |

### Screens

- **Primary navigation defaults to `nav`.** Detail routes do not need their own
  nav item. A custom frame, sidebar, or bottom nav is allowed under the
  [composable starter contract](composable-starter-contract.md). Keep a labelled
  navigation landmark, keyboard access, and visible focus.
- **Give each screen one `<h1>`.** `<PageHeader title description? actions? />`
  renders it, and it is where focus lands after navigation. On phones keep it plain
  or visually hidden (see [Phones](#phones-top-bar-bottom-tabs-content-first)).
- **Raise feedback with `useToast`.** `Shell` provides it. A custom frame mounts `ToastProvider`.

```tsx
function NoteScreen({ note }: { note: Note }) {
  useDocumentTitle(`${note.title} — Notes`);
  const toast = useToast();
  return (
    <PageHeader
      title={note.title}
      actions={<button onClick={() => { save(note); toast.show('Saved', { variant: 'success' }); }}>Save</button>}
    />
  );
}
```

With client-side routing, pass `onNavigate` so nav clicks don't reload the page:

```tsx
const [path, setPath] = useState(location.pathname);
useEffect(() => {
  const sync = () => setPath(location.pathname);
  addEventListener('popstate', sync);
  return () => removeEventListener('popstate', sync);
}, []);

<Shell app={fas} appName="Notes" nav={NAV} onNavigate={(href) => { history.pushState(null, '', href); setPath(window.location.pathname); }}>
  {path === '/tags' ? <TagsScreen /> : <NotesScreen />}
</Shell>
```

`FasShell` is the same component under its older name, and apps that don't use
`Shell` are unaffected by any of this. `NavBar` and `activeHref` are exported for
custom layouts. A sidebar, bottom nav, or focused canvas should compose the
exported providers instead of patching Shell's DOM. See
[Migrating from DOM overrides](#migrating-from-dom-overrides).

### Phones: top bar, bottom tabs, content first

Apps are mobile-first PWAs. On a phone:

- **One top bar.** The Shell topbar is the only bar at the top. Screen actions
  (new, import, edit, export, back) go into it through `headerActions`, as icon
  buttons with an `aria-label` and a 44px target. No second toolbar, tab row or
  logo strip under it, no app name or logo repeated in the page, no per-screen
  action bar above the content. The bar keeps a fixed height at every text size.
- **Tabs at the bottom, opt in.** For three to five primary screens set
  `navPlacement="bottom"` on `Shell`: below 640px wide the same `nav` renders as a
  fixed bottom tab bar (icon over a label; the label may grow with the text size up
  to a cap), the top bar keeps the title area and actions, and the status bar is not
  rendered because the tab bar owns the bottom safe area. On a touch phone in
  landscape it stays at the bottom, icon only. From 640px wide, and by default,
  tabs stay in the top bar. With the default (`navPlacement="top"`) on a phone,
  tabs and actions win over the app name when space is short.
- **Detail screens** put back, the title and that screen's actions in the topbar. A
  component deeper in the tree can render its actions into a header slot with
  `createPortal`. A media-player-style bottom transport on a playing screen is fine.
- **Content first.** No big marketing-style screen heading ("Your songbook", "Find
  your next song", hero intros). Content starts right under the top bar. Keep the
  `<h1>` for screen readers and focus, visually hidden.

```tsx
<Shell
  app={fas}
  nav={NAV}
  onNavigate={navigate}
  headerActions={
    song ? (
      <>
        <button type="button" aria-label="Back to songs" className="grid size-11 place-items-center" onClick={closeSong}>
          <ArrowLeft size={20} aria-hidden />
        </button>
        <button type="button" aria-label="Edit song" className="grid size-11 place-items-center" onClick={editSong}>
          <Pencil size={20} aria-hidden />
        </button>
      </>
    ) : (
      <button type="button" aria-label="New song" className="grid size-11 place-items-center" onClick={newSong}>
        <Plus size={20} aria-hidden />
      </button>
    )
  }
>
  <h1 className="sr-only" tabIndex={-1} data-fas-page-heading="">Songs</h1>
  <SongList />
</Shell>
```

`data-fas-page-heading` is what the Shell focuses after a client-side move. A
real app: [chordbook 68f996e](https://github.com/freeappstore-online/chordbook/commit/68f996e6d924b0dcf1e547ea6bc68530bdb68f23).
`fas screencheck` warns at phone widths about a row of controls under the topbar
and a first heading over 28px.

### Migrating to the Shell

Older apps and older copies of this guide used a hand-rolled layout. These steps
move an app onto the supported default. They are not a ban on a custom frame.
To move an app onto the standard frame:

1. **Update the SDK** to `@freeappstore/sdk@^0.14.30` or later. That is the first
   release with `nav`, `PageHeader`, `useToast` and the resilience layer.
2. **Delete the local layout.** Remove `web/src/components/Shell.tsx` (the old
   sidebar + bottom-dock template component) or any hand-built header, sidebar, tab
   bar or dock, and render `<Shell app={fas} appName="…" nav={NAV}>` from
   `@freeappstore/sdk/ui` as the root of `App.tsx`.
3. **Move navigation into `nav`.** Every link that was in the sidebar or dock becomes
   a `{ label, href, title? }` entry. Remove navigation from inside screens.
4. **Give each screen a `PageHeader`** in place of its own `<h1>`.
5. **Drop your own error boundary and loading wrapper** around the app; the Shell
   has both. Replace ad-hoc "Saved!" banners with `useToast()`.
6. **Theme CSS:** key dark mode off `:root[data-theme="dark"]` (see
   [Theming](#theming)). A stylesheet that only uses `@media (prefers-color-scheme: dark)`
   ignores the Shell's theme toggle.
7. **Already on `FasShell`?** It is the same component. Add `nav` (and `onNavigate`
   if you route client-side), and remove `requireAuth` unless the whole app needs
   sign-in.

### Migrating from DOM overrides

Some apps reached into the Shell DOM because the frame had no place for their own
controls. One rewrote header buttons on a timer. Another styled internal Shell
nodes. Those overrides break on the next SDK release. Delete the timer, the
`querySelector` pass, and the CSS that depends on Shell's private markup, and use
the extension points below.

**Stay on Shell and add header controls.** `headerActions` is the header control
slot. It renders in the topbar beside the settings icon, inside
`[data-fas-header-actions]`. The settings icon always opens Settings and never
starts sign-in. `renderNav` still replaces only the navbar.

```tsx
<Shell
  app={fas}
  appName="Notes"
  nav={NAV}
  headerActions={<button type="button" onClick={createNote}>New</button>}
>
  <PageHeader title="Notes" />
</Shell>
```

**Compose a custom frame** for a sidebar, a bottom nav, or a focused canvas. Do
not mount a second `Shell` around it. Keep one `header` and one `main`. A detail
screen does not need its own nav item. Wrap the tree in the same pieces `Shell`
uses:

- `ToastProvider` and `useToast` for feedback. `Shell` already includes the provider.
- `ShellErrorBoundary` with `app` and `resetKey` set to the current route, for render errors.
- `SkipLink` plus `<main id="main" tabIndex={-1}>`.
- `useRouteChangeEffects(location, mainRef, true)` for focus and scroll on client-side moves.
- `AccountSection` for identity in a custom frame. Signed out, it offers GitHub and Google and a link to Settings. Signed in, the avatar and name link to Settings. Pass `children` for app-specific settings. The link never calls sign-in.
- `SignInPrompt` for a feature that needs an account (reporting, contributing): "Sign in to {action}" with a link to Settings → Account. Nothing shows once signed in. Use it in place instead of any topbar sign-in.
- `ProfilePage` accepts `children` and `settings` first when the app keeps the built-in settings route, then Appearance, Install, Account (with `signIn`) and About (`about`, then the app's FreeAppStore listing link). An app's About goes there, never on its own screen or nav item.
- `StatusBar` as the last child of the frame, below `main`, so an installed app shows its address and keeps buttons out of the bottom edge. It renders nothing in a browser tab and pads for the bottom safe area itself.
- `Footer` stays the opt-in attribution. Neither `Shell` nor `AccountSection` mounts it.

**Router integration.** Pass the router's navigate function as `onNavigate` on
`Shell`, `NavBar`, or `AccountSection`. Keep pathname, query, and hash: give the
router `routeHref(routeUrl(href))`, not the pathname alone. `canFollowLink` leaves
modified clicks, downloads, external URLs, and other windows to the browser.
`profileReturnHref` reads a safe in-app `returnTo`. `useCurrentLocation` follows
back and forward. `isLocalRoute` tells an in-app destination from an off-site one.
These helpers work with an existing history router. They do not replace it.

```tsx
function navigate(href: string) {
  const destination = routeUrl(href);
  if (!destination || !isLocalRoute(destination)) {
    window.location.assign(href);
    return;
  }
  history.pushState(null, '', routeHref(destination));
}
```

A focused canvas may set `touch-none` on that canvas. Do not set `user-scalable=no`
or `maximum-scale` on the document.

`ProfileMenu` stays exported for older menus. New code uses the settings link and
`AccountSection`.

### Caveats

- **The settings icon always opens Settings.** It never starts OAuth, shows an avatar
  or opens a dropdown. The built-in `/settings` route renders `ProfilePage`; `/profile`
  redirects to it (keeping `returnTo`). With `signIn`, its Account section has the GitHub
  and Google `SignInButton`s when signed out and account actions when signed in.
  The settings icon becomes the `Close settings` link and the separate
  **Back to app** row is omitted. Closing follows the safe in-app `returnTo`
  destination, including its query and fragment; direct, invalid, off-site and
  settings-loop entries fall back to `/`.
  `Shell` does not mount `SignInButton` or `ProfileMenu` in the header.
  It supports direct links, reloads and back/forward.
  `requireAuth` protects app content while keeping the frame and Settings accessible.
- **Migration from `profileHref` and the old `signIn` default (SDK 0.21.29).** `Shell` used
  to default to `signIn` (avatar in the topbar, sign-in on `/profile`). Now it is
  account-less by default: add `signIn` to keep the Account section. An app that passed
  `signIn={false}` can drop it. An app that passed `profileHref="/profile"` to own that
  page keeps working, but should move to `/settings` or the built-in page and declare
  its preferences with `settings`; the topbar shows a settings icon, not an avatar.
- **The error boundary catches render errors only.** Errors thrown in event handlers
  or async code are not caught by React; handle them there (for example
  `catch (e) { toast.show('Could not save', { variant: 'error' }) }`). Caught render
  errors are kept in `fas.log` and uploaded only for signed-in users.
- **`useToast` needs `Shell` or `ToastProvider`.** `Shell` includes the provider.
  A custom frame mounts `ToastProvider` itself. With neither, `useToast` throws
  `useToast must be used inside <Shell> or <ToastProvider>`.
- **Navigation and focus.** Profile and navigation links use `onNavigate` for client-side
  routing and deterministic in-app scroll restoration. Route state includes query strings and
  fragments, even when the pathname stays the same. Relative in-app destinations are resolved
  before the router runs; external destinations, modified clicks, downloads and links targeting
  another window retain native browser behavior. `renderNav` receives the full URL path in
  `currentPath`. Without `onNavigate`, links are normal links and
  the browser manages navigation and scroll restoration; full reloads of asynchronously rendered
  screens may not recover the exact scroll position. The built-in profile remembers the originating in-app URL in `returnTo`, so
  **Close profile** keeps the original path, query and fragment through reload and sign-in;
  off-site return destinations and loops back to the profile are rejected. Query-only and
  fragment-only history changes update the shell too. External links, downloads, and links targeting
  another window retain native browser behavior even with `onNavigate`. The host serves your app's `index.html`
  for any path without a file extension, so deep links like `/tags` work on reload.
- **The Shell does not load fonts or tokens.** They come from your app's `index.css`
  (the templates include them).
- **`<main id="main">` belongs to the Shell.** Don't reuse `id="main"` in a screen;
  the skip link targets it.
- **Brief loading screen.** The Shell renders "Loading…" until auth has initialised,
  which is immediate unless the page is returning from sign-in.

## Auth & Identity

| Component | Props | Description |
|-----------|-------|-------------|
| `Avatar` | `user`, `size` | GitHub avatar with fallback |
| `SignInButton` | `app`, `label`, `provider`, `compactOnMobile` | Provider button used on `ProfilePage` (GitHub and Google). Not mounted in the Shell header. `compactOnMobile` is for a custom layout that wants an icon below the medium breakpoint |

## Controls

| Component | Props | Description |
|-----------|-------|-------------|
| `ThemeToggle` | -- | Light/dark mode toggle |
| `TextSizeToggle` | -- | Text size accessibility toggle |

## Layout & Navigation

| Component | Props | Description |
|-----------|-------|-------------|
| `Shell` | see [Shell](#shell-the-standard-app-frame) | The app frame: topbar, main navigation, error boundary, toasts |
| `NavBar` | `items`, `currentPath?`, `onNavigate?` | The navbar `Shell` renders from `nav`, for custom layouts |
| `PageHeader` | `title`, `description?`, `actions?` | A screen's single `<h1>` |
| `AccountSection` | `app`, `profileHref?`, `onNavigate?`, `location?`, `children?` | Embeddable account block for a custom frame. GitHub and Google when signed out. Avatar and name link to Settings in both auth states. `children` is app-specific settings. |
| `SignInPrompt` | `app`, `action?`, `onNavigate?` | In-place prompt for a feature that needs an account; links to Settings → Account. Hidden when signed in. |
| `useSetting` | `key` | `[value, setValue]` for a setting declared on `Shell`'s `settings`. Saved on the device and synced across tabs. Throws for an undeclared key. |
| `ProfileMenu` | `app`, `showThemeToggle?`, `children?` | Legacy dropdown with profile, settings, sign out, and deletion feedback; Shell uses the separate Settings page |
| `ProfilePage` | `app`, `showThemeToggle?`, `children?`, `appName?`, `about?`, `signIn?`, `settings?` | The Settings page: `settings` and `children` first, then Appearance, Install, Account (only with `signIn`) and About: `about`, then a link to the app's FreeAppStore listing. |
| `ToastProvider` | `children` | Toast queue for a custom frame. `Shell` already includes one. |
| `ShellErrorBoundary` | `app`, `resetKey`, `renderError?` | Render-error boundary `Shell` uses around the screen. |
| `SkipLink` | `mainRef` | Skip link targeting `<main id="main">`. |
| `Tabs` | `tabs`, `active`, `onChange` | Tab navigation |

## Friends

| Component | Props | Description |
|-----------|-------|-------------|
| `AddFriendButton` | `app`, `userId` | Send friend request button |
| `FriendRequestBadge` | `app` | Badge showing pending friend request count |
| `FriendsList` | `app` | Full friends list with status |

## Voice

| Component | Props | Description |
|-----------|-------|-------------|
| `VoiceButton` | `onResult` | Push-to-talk voice input button |
| `VoiceTextArea` | `value`, `onChange`, `onVoiceResult` | Text area with integrated voice input |

## Feedback

| Component | Props | Description |
|-----------|-------|-------------|
| `Spinner` | `size` | Loading spinner |
| `Badge` | `variant` (`success`, `warning`, `danger`, `info`) | Status badge |
| `ProgressBar` | `value`, `label` | Progress indicator |
| `EmptyState` | `message` | Placeholder for empty lists |
| `ErrorBoundary` | `children` | React error boundary with fallback UI (`Shell` already has one around your screens) |

## Data Display

| Component | Props | Description |
|-----------|-------|-------------|
| `Card` | `onClick` | Clickable card container |
| `ListRow` | `title`, `subtitle`, `onClick` | List item row |

## Overlays

| Component | Props | Description |
|-----------|-------|-------------|
| `Modal` | `open`, `onClose`, `title`, `ariaLabel`, `closeOnEscape` | Accessible modal dialog: `role="dialog"` + `aria-modal`, named by `title` (or `ariaLabel`); focus moves in on open (`data-autofocus`, else the first control), Tab stays inside, Esc closes, focus returns to the opener |
| `ConfirmDialog` | `open`, `onConfirm`, `onCancel`, `title`, `message`, `confirmLabel`, `variant`, `closeOnEscape` | Confirmation dialog (a `Modal`); focus starts on Cancel, Esc cancels |

## Input

| Component | Props | Description |
|-----------|-------|-------------|
| `SearchInput` | `value`, `onChange` | Search field with icon |

## API Keys

| Component | Props | Description |
|-----------|-------|-------------|
| `KeyPrompt` | `app`, `provider`, `providerName` | Prompts user to configure an API key |

## Info

| Component | Props | Description |
|-----------|-------|-------------|
| `BuildInfo` | -- | Shows SDK version and build metadata |
| `StatusBar` | `appName?` | 16px bottom strip of an installed app: its name and address. Nothing in a browser tab. `Shell` renders it unless `statusBar={false}` |
| `Footer` | `text` | Optional store attribution footer for installed apps; never added by `Shell` |

## Hooks (from `@freeappstore/sdk/ui`)

| Hook | Returns | Description |
|------|---------|-------------|
| `useToast` | `{ show, dismiss }` | Raise a toast in the `Shell`'s live region |
| `useDocumentTitle` | -- | Set the tab title for the current screen |
| `useOnline` | `boolean` | Whether the browser is online |
| `useTextSize` | `{ size, setSize }` | Text size preference |
| `useStandalone` | `boolean` | Detects PWA standalone mode |

Theme and text-size preferences are shared by the topbar, Settings page, and custom
controls. Changes also synchronize across tabs on the same origin. When storage is
blocked, choices still apply for the current page session; persistence across reloads
requires working local storage. Templates provide the CSS tokens and font-size rules.

## Theming

All components respect the platform design system tokens. Override accent color:

```css
:root {
  --accent: #10b981;
}
```

The tokens and brand fonts (Manrope + Fraunces) come from your app's `index.css`,
which the templates set up. Dark mode keys off `:root[data-theme="dark"]`: the SDK
sets it from the system preference or the `Shell`'s theme toggle.

```css
:root[data-theme="dark"] {
  color-scheme: dark;
  --paper: #0f0f0f;
  --ink: #f5f5f5;
  /* …the rest of your dark tokens */
}
```

## Styling

React + Tailwind 4 on FAS tokens is **required for every React surface**:
apps, templates, `packages/sdk/src/ui`, `sites/console`, and `workers/admin`.
[ADR-001](https://github.com/freeappstore-online/platform/blob/main/docs/adr/001-tailwind-on-fas-tokens.md) defines three layers:

1. Reuse `@freeappstore/sdk/ui` or app-local React components for repeated UI
   such as buttons, cards, inputs, dialogs and empty states.
2. Write Tailwind utilities on token colours in `className`, such as
   `text-ink bg-panel border-line`, for layout and one-offs. Map the tokens
   with `@theme inline`; prefer named utilities to `text-[var(--muted)]`.
3. Keep `web/src/index.css` (or the surface's entry stylesheet) limited to
   `@import "tailwindcss"`, `@source`, token blocks (`:root` and
   `:root[data-theme='dark']`), `@theme`, and `@layer base` /
   `@layer components`. Print styles may use `@media print`.
   No unlayered rules or hex colours outside token blocks.

Never add feature classes to index.css; extract a React component instead.
Never inline `style` except for truly dynamic values such as computed positions,
transforms and progress widths; comment the reason. Static appearance uses
utilities or component variants. Runtime-injected CSS strings are prohibited,
including in the SDK.

Branding stays in token values in the light and dark token blocks. Migration
changes how tokens are used, not an app's palette. The configuration below
contains the token mapping and explicit SDK distribution `@source` entries needed
because Tailwind skips dependencies under `node_modules`.

Menus, drawers, popovers, modals and toasts use an opaque surface in both themes:
`bg-popover` with `--popover: var(--paper)`, or `bg-paper`. Do not apply opacity
to the container. Reserve `--panel-glass` for explicit glass effects and
`--scrim` for translucent backdrops.

Both [template-standalone](https://github.com/freeappstore-online/template-standalone)
and [template-connected](https://github.com/freeappstore-online/template-connected)
ship this configuration with SDK 0.16.0 or later. From either template root,
run `pnpm install --frozen-lockfile` and `pnpm test`. The tests build the app
and check emitted app/SDK utilities, drawer animation CSS, and opaque light/dark
surface tokens. CI runs these checks on pushes to `main` and pull requests.
The SDK source path is relative to `web/src/index.css`: `../node_modules`
resolves to `web/node_modules`; `../../node_modules` also covers root installs.

| Token | Utilities via `@theme inline` |
|-------|--------------------------------|
| `--paper`, `--paper-deep` | `bg-paper`, `bg-paper-deep` |
| `--ink`, `--ink-strong`, `--muted` | `text-ink`, `text-ink-strong`, `text-muted` |
| `--line`, `--line-strong` | `border-line`, `border-line-strong` |
| `--panel`, `--popover` | `bg-panel`, `bg-popover` |
| `--accent`, `--accent-soft`, `--accent-deep`, `--accent-hover` | `text-accent`, `bg-accent-soft`, `text-accent-deep`, `hover:bg-accent-hover` |
| `--sky`, `--mint` (and soft/deep variants) | `text-sky`, `bg-sky-soft`, `text-mint-deep` |
| `--success`, `--warning`, `--danger` (and soft variants) | `text-success`, `text-warning`, `text-danger`, `bg-danger-soft` |
| `--panel-glass`, `--scrim` | `bg-panel-glass`, `bg-scrim` |

SDK 0.16.0 no longer injects styles. Existing apps must add the following to
`web/src/index.css` after the Tailwind import before upgrading. Tailwind skips
`node_modules` by default. The first source is relative to `web/src` when the
dependency is installed under `web/node_modules`; the second supports a hoisted
root install. These are the same explicit SDK-distribution sources used by PAS.

```css
@import "tailwindcss";
@source "../node_modules/@freeappstore/sdk/dist";
@source "../../node_modules/@freeappstore/sdk/dist";

@theme inline {
  --color-paper: var(--paper);
  --color-paper-deep: var(--paper-deep);
  --color-ink: var(--ink);
  --color-ink-strong: var(--ink-strong);
  --color-muted: var(--muted);
  --color-line: var(--line);
  --color-line-strong: var(--line-strong);
  --color-panel: var(--panel);
  --color-panel-glass: var(--panel-glass);
  --color-popover: var(--popover);
  --color-accent: var(--accent);
  --color-accent-soft: var(--accent-soft);
  --color-accent-deep: var(--accent-deep);
  --color-accent-hover: var(--accent-hover);
  --color-sky: var(--sky);
  --color-sky-soft: var(--sky-soft);
  --color-sky-deep: var(--sky-deep);
  --color-mint: var(--mint);
  --color-mint-soft: var(--mint-soft);
  --color-mint-deep: var(--mint-deep);
  --color-success: var(--success);
  --color-success-soft: var(--success-soft);
  --color-warning: var(--warning);
  --color-warning-soft: var(--warning-soft);
  --color-danger: var(--danger);
  --color-danger-soft: var(--danger-soft);
  --color-scrim: var(--scrim);
  --radius: var(--radius);
  --radius-sm: var(--radius-sm);
  --radius-lg: var(--radius-lg, var(--radius));
  --shadow-sm: var(--shadow);
  --shadow-lg: var(--shadow-lg, var(--shadow));
}

@theme {
  --animate-sdk-fade-in: sdk-fade-in 150ms ease-out;
  --animate-sdk-slide-up: sdk-slide-up 200ms ease-out;
  --animate-sdk-drawer: sdk-drawer 200ms ease-out;
  @keyframes sdk-fade-in { from { opacity: 0; } to { opacity: 1; } }
  @keyframes sdk-slide-up {
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: translateY(0); }
  }
  @keyframes sdk-drawer {
    from { transform: translateX(100%); }
    to { transform: translateX(0); }
  }
}
```

Define the underlying tokens in `:root` and override their values in
`:root[data-theme='dark']`. The `inline` mapping keeps theme switching live.
`--paper`, `--panel` and `--popover` must be opaque in both themes.
Set `--popover: var(--paper)` for menus, mobile drawers, dialogs and toasts.
Glass is opt-in: use `--panel-glass` with backdrop blur. Set `--scrim` for the
translucent modal backdrop and define `--success-soft`, `--warning-soft` and
`--danger-soft` (for example with `color-mix(in srgb, var(--danger) 15%, var(--paper))`).
The templates include these mappings and animation keyframes. Animations respect
reduced motion. Mobile navigation uses a right-slide panel below the header,
with Escape, outside-click dismissal and focus return to the menu button.

### Migrate an existing app to token utilities

Run `fas migrate tailwind-tokens --dir <app-repo>` to preview a unified diff and per-file counts. Add `--write` to apply it. The command scans `web/src`, adds missing Tailwind theme mappings for defined FAS tokens, and rewrites class attributes and `cn`/`clsx`/`classnames` calls while preserving variants and opacity. Radius and shadow mappings use `rounded-fas`, `rounded-fas-sm`, and `shadow-fas`.

Banned aliases are resolved from the app's own CSS; conflicting light/dark definitions, cycles, and unknown tokens are left in place and reported. Review the remaining CSS rules, hex colours, dark overrides, and inline-style counts in the report. Run the app build after applying the migration. Re-running the command is a no-op once migrated. This command does not convert static inline styles or add SDK `@source` directives.

The default Settings page also offers app installation when the shared PWA controller
has a browser install offer (SDK >=0.16.37). It works in both auth states; see
[PWA installation](pwa-lifecycle.md#installation-in-settings) for custom frame APIs.

## Editable forms

Compose the existing Modal with labelled native controls. This optional example uses
an app-owned item and save callback; adapt the fields and validation to the product.
Mount one editing session at a time so reopening uses current data. A pending save
blocks duplicate submission and closing; a rejected write preserves the draft and
returns focus to the input. Unread/initially loading data belongs in the parent screen's
loading/error state before opening an editor.

```tsx
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { Modal } from '@freeappstore/sdk/ui';

export type Item = { id: string; name: string };
type EditorProps = { item: Item; onSave(item: Item): Promise<void> };

export function EditItemButton({ item, onSave }: EditorProps) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className="min-h-11 rounded border border-line px-3 py-2"
      onClick={() => setOpen(true)}>Edit {item.name}</button>
    {open && <ItemForm key={item.id} item={item} onSave={onSave} onClose={() => setOpen(false)} />}
  </>;
}

// Mount per editing session: reopening starts with the current item, not a stale draft.
function ItemForm({ item, onSave, onClose }: EditorProps & { onClose(): void }) {
  const nameId = useId();
  const errorId = useId();
  const input = useRef<HTMLInputElement>(null);
  const saving = useRef(false);
  const [name, setName] = useState(item.name);
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState('');
  const [pending, setPending] = useState(false);
  useEffect(() => { if (error && !pending) input.current?.focus(); }, [error, pending]);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (saving.current) return;
    const nextName = name.trim();
    if (!nextName) { setInvalid(true); setError('Enter a name.'); return; }
    setInvalid(false);
    setError('');
    saving.current = true;
    setPending(true);
    try {
      // The app owns persistence. Throw on a failed SDK result; do not discard it.
      await onSave({ ...item, name: nextName });
      onClose();
    } catch {
      setError('Could not save. Your changes are still here.');
    } finally {
      saving.current = false;
      setPending(false);
    }
  }

  return <Modal open title="Edit item" onClose={() => { if (!saving.current) onClose(); }}>
    <form noValidate onSubmit={submit} className="flex min-w-0 flex-col gap-3">
      <label htmlFor={nameId} className="font-semibold">Name</label>
      <input ref={input} id={nameId} data-autofocus value={name} disabled={pending}
        aria-invalid={invalid} aria-describedby={error ? errorId : undefined}
        onChange={event => { setName(event.target.value); setInvalid(false); setError(''); }}
        className="min-h-11 w-full min-w-0 rounded border border-line bg-paper p-3 text-ink" />
      {error && <p id={errorId} role="alert">{error}</p>}
      {pending && <p role="status">Saving…</p>}
      <div className="flex flex-wrap gap-3">
        <button type="button" disabled={pending} onClick={onClose}
          className="min-h-11 rounded border border-line px-3 py-2">Cancel</button>
        <button type="submit" disabled={pending}
          className="min-h-11 rounded bg-accent px-3 py-2 text-white">Save</button>
      </div>
    </form>
  </Modal>;
}
```

When adapting `onSave` to an SDK helper, check `result.ok` and throw on failure. A resolved
promise containing a failed result is not a successful save. Validate the complete
value: reject an all-whitespace name, and define numeric/date boundaries in the app.
For example, `parseFloat('40junk')` silently accepts part of the input; it is insufficient
validation. This example adds no form library, schema or persistence capability.
Use app-owned navigation/PWA guards if the product needs to preserve unsaved drafts
outside the dialog. Test actual sequential typing, Enter, Tab/Shift-Tab, Escape, failed
writes and narrow screens with enlarged text.


### Feature state across Settings navigation

The built-in Settings is a separate route and unmounts Shell's feature children.
Its return URL restores the location, not component-local drafts or reading
position. Keep state that should survive in the app's parent/router/store, and
restore the feature from it. A modal that must survive feature-route changes can
be owned alongside Shell instead of inside its children. Account-bound state must
still reset when the account changes.

Pause playback/capture and unsubscribe in effect cleanup. Returning from Settings
should preserve the user's place without automatically resuming ongoing work.
The PWA busy guard protects against update activation; it is not a navigation or
browser-close guard. Choose those behaviors explicitly for the app.
