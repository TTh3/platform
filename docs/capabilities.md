# Browser Capabilities

What a hosted app (`<id>.freeappstore.online`) can use in the browser, and what the platform still limits.

The rule is **default-open**: an app gets everything a normal website on its own origin gets. The browser
asks the user before granting anything sensitive (microphone, camera, location, sensors, devices),
so the platform doesn't block those features as well. A feature stays blocked only with a written
reason, listed below.

The headers are set by the host Worker (`workers/host/src/host.ts`), unit-tested there, and checked on a
live app every 30 minutes by the prod smoke workflow.

## Permissions-Policy

Every feature below is granted to **your app's own origin** (`=(self)`). Cross-origin iframes your app
embeds don't receive them, even with an `allow` attribute, except the low-risk media features
(`fullscreen`, `autoplay`, `picture-in-picture`, `encrypted-media`, `gamepad`, `clipboard-write`).
Those are `=*`: any origin the app embeds can use them once the iframe has the matching `allow`
attribute. That is how YouTube, Vimeo, Spotify, SoundCloud, CodePen and similar players get
fullscreen, autoplay and DRM ([#288](https://github.com/freeappstore-online/platform/issues/288)).
Camera, microphone, location, sensors and device APIs stay `(self)`.

| Capability | API | Used by | State |
|---|---|---|---|
| Microphone | `getUserMedia({ audio })` | recorders, tuners, voice effects, speech | allowed |
| Camera | `getUserMedia({ video })`, `BarcodeDetector` | scanners, barcode/ISBN readers, photo tools | allowed |
| Location | `navigator.geolocation` | prayer times, weather, maps, run trackers | allowed |
| Motion & orientation sensors | `DeviceOrientationEvent`, `DeviceMotionEvent`, Generic Sensor API (accelerometer, gyroscope, magnetometer, ambient light) | compasses, spirit levels, tilt games, step counters | allowed |
| MIDI | `navigator.requestMIDIAccess()` | synths, drum pads, music learning | allowed |
| USB, serial, HID, Bluetooth | `navigator.usb` / `.serial` / `.hid` / `.bluetooth` | firmware flashers, Arduino tools, controllers, BLE heart-rate | allowed |
| Gamepad | `navigator.getGamepads()` | games, controller testers | allowed (also in cross-origin embeds) |
| Screen capture | `getDisplayMedia()` | screen recorders, sharing | allowed |
| Clipboard read & write | `navigator.clipboard` | editors, paste-in tools | allowed (write also in cross-origin embeds) |
| Passkeys | WebAuthn `navigator.credentials` | app-level sign-in | allowed |
| Screen wake lock | `navigator.wakeLock` | timers, recipes, workouts | allowed |
| Fullscreen, picture-in-picture | `requestFullscreen()`, `requestPictureInPicture()` | games, video | allowed (also in cross-origin embeds) |
| Autoplay, encrypted media | `<audio>`/`<video>` autoplay, EME | sound apps, media players | allowed (also in cross-origin embeds) |
| Web Share | `navigator.share()` | sharing results | allowed |
| Idle detection, local fonts, storage access, window management, WebXR | respective APIs | design tools, multi-screen, AR/VR | allowed |
| Payments | Payment Request API, Apple Pay | checkout, tips | **blocked**: FreeAppStore apps take no payments ([#289](https://github.com/freeappstore-online/platform/issues/289)) |
| Topics API | `document.browsingTopics()` | ad targeting | **blocked**: shares the user's ad interests with third parties; the store requires apps not to track users |

The browser still asks the user, needs a secure context (always true on the host), and for most of these
needs a user gesture. Handle `NotAllowedError` (the user said no) and missing hardware. Declare the
ones that prompt in your manifest so your listing explains them: see [Permissions](permissions.md).

**Inside the storefront preview** (the phone frame on an app's listing, the homepage preview and
the quality dashboard), the same features work. The storefront delegates every feature above to
`*.freeappstore.online` app origins through its Permissions-Policy and the preview iframe's `allow`
attribute, and wildcards the same media features as the host so a nested player can fullscreen
in the preview too. Users still get an **Open in new tab** link. One difference: the browser's permission
prompt in the preview names freeappstore.online, the page the user is on, and a grant there is
separate from a grant in the app's own tab.

## Content-Security-Policy

| Capability | State |
|---|---|
| Scripts from your origin and any `https:` origin, inline scripts, `eval` | allowed |
| WebAssembly (`'wasm-unsafe-eval'`) | allowed |
| Web Workers and Service Workers from your origin, `blob:` workers (pdf.js, ffmpeg.wasm, Monaco, emscripten) | allowed |
| `fetch`/XHR to your origin, any `https:` API, `wss:` websockets, `data:` and `blob:` URLs | allowed |
| Images, media, fonts from your origin, `https:`, `data:`, `blob:` | allowed |
| Embedding `https:` iframes in your app | allowed. Put `allow="fullscreen; autoplay; encrypted-media; picture-in-picture; clipboard-write"` on media-player iframes so they can fullscreen, autoplay and play DRM ([#288](https://github.com/freeappstore-online/platform/issues/288)). Camera, mic, location and device APIs stay on your origin. |
| Plain `http:` requests | upgraded to `https:` |
| `<object>`/`<embed>` plugins | blocked: obsolete plugin content, a common script-injection vector |
| Your app framed by other sites | blocked: only `freeappstore.online` and its subdomains may frame your app, which prevents clickjacking |

## Live exchange between devices

`fas.live` is the opt-in SDK capability for private transfer and registered local
state exchange between the same account's active devices in the same app. Both
devices must activate it together; no background connection, offline delivery or
server-held copy is provided. Device presence, bounded reliable handoff and
app-defined conflict handling are shared platform features. See [Live device
exchange](live.md) for integration and cost limits.

## No payments

FreeAppStore apps are free forever and take **no payments** (owner decision,
[#289](https://github.com/freeappstore-online/platform/issues/289)). It's enforced in two places:

- The host sends `Permissions-Policy: payment=()`, so the Payment Request API can't run, in your app
  or in its storefront preview.
- `fas check` fails the **No payments (free tier)** check on the Payment Request API, Apple Pay,
  payment-provider SDKs and checkout endpoints (Stripe, PayPal, Paddle, Lemon Squeezy, Gumroad,
  Google Pay), payment SDK dependencies, and payment members in the web app manifest.

Words like "payment" in your own code are fine (a loan calculator passes). A link to your own external
donation or sponsor page isn't covered by the check. To charge for an app, publish it on
[ProAppStore](https://proappstore.online), which handles subscriptions and creator payouts.

## No ads

FreeAppStore apps show **no ads**. `fas check` fails the **No ads** check on ad network scripts, SDKs
and packages: Google AdSense, Google Ad Manager (GPT), the Google IMA SDK, H5 Games Ads / AdMob,
Amazon Publisher Services, Prebid.js, Media.net, Carbon Ads, BuySellAds, EthicalAds, Ezoic,
PropellerAds, Adsterra, Taboola, Outbrain, and web-game portal ad SDKs (Poki, CrazyGames,
GameDistribution, GameMonetize). The weekly live audit also flags ad tags in your published HTML.

The check matches ad-serving hostnames, SDK calls and package names, so words like "ads" or a function
of your own called `adBreak` are fine. Linking to your own other apps isn't covered by the check.

## Cross-origin isolation

`SharedArrayBuffer`, `Atomics.wait` on the main thread, high-resolution timers, and multi-threaded
WebAssembly (emscripten pthreads, ffmpeg.wasm, ONNX/Transformers.js threaded backends) need
`crossOriginIsolated === true`. That is **off by default**. Opt in per app:

```json
{
  "crossOriginIsolated": true
}
```

Put that in the app's `fas.json` (create the file at the repo root if you don't have one) and run
`fas publish`. The host then sends, for that app only:

- `Cross-Origin-Opener-Policy: same-origin`
- `Cross-Origin-Embedder-Policy: credentialless`
- `Permissions-Policy: cross-origin-isolated=(self)` (in addition to the grants above)

**Cost of opting in:**

- Third-party images, fonts, scripts, and embeds need CORS or CORP. `credentialless` lets no-cors
  subresources load without cookies, which is gentler than `require-corp`, but they still cannot
  use credentials.
- `window.opener` is severed. Popup-based OAuth and any app that talks to a window it opened will
  break. The SDK's sign-in is a redirect, so it is unaffected.
- Cross-origin iframes inside the app (YouTube and similar) need to be COEP-compatible or they
  won't load.
- Safari does not support `credentialless`, so isolation (and `SharedArrayBuffer`) will not
  activate there. Chrome, Firefox, and Edge will.

Existing apps that do not set the flag are unchanged. Re-run `fas publish` after changing the flag;
a git push alone does not update it.

## Platform services

The SDK's server-side limits (KV, collections, rooms, proxy, email, push) are in [Limits](platform-limits.md). FAS stores no application data on the server ([ADR-004](https://github.com/freeappstore-online/platform/blob/main/docs/adr/004-no-server-app-data.md)): app data stays in the browser's own storage (`@freeappstore/sdk/persist` over localStorage and IndexedDB), and KV, collections, data rooms and photo uploads are deprecated for app data. Multi-user or server-backed data belongs on [ProAppStore](https://proappstore.online).

`fas check` **bundle-size** measures the **initial load** only: the HTML entry chunk plus its static
imports (from the Vite manifest, or from `<script>` / `modulepreload` and static `import` statements).
That graph must stay under **300 KB gzipped** per JS file. Dynamically imported chunks, workers,
`.wasm` and data files are not in that graph; each of those lazy assets may be up to **25 MB**.
Put OCR (tesseract), pdf.js workers, ffmpeg.wasm, ONNX/Transformers.js models and Pyodide behind
`import()` / `new Worker()` / `new URL(..., import.meta.url)` so they download only when the user
opens the feature.
