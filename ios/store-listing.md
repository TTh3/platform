# iOS store listing

English (U.S.) copy for the existing **FreeAppStore Companion** record, App Store Connect ID `6840294127`, bundle `online.freeappstore.companion`. The shorter name FreeAppStore was unavailable. This file is submission material; it does not claim public App Store approval. Current distribution is internal TestFlight, **0.2.0 (62)**.

## Saved in App Store Connect — 2026-11-28

The 0.2.0 draft now has build **62** attached, with the correct app icon; the build replacement was saved. Promotional text, description, keywords, support/marketing URLs, copyright, subtitle, Productivity/Utilities categories and privacy-policy URL remain saved.

The custom header from `brand/store-assets/app-store-header.png` persisted after navigation and rendered correctly in Apple's **Device Preview**, including the brand mark and headline. All four opaque RGB screenshots from `store-assets/listing/iphone-medium/` persisted and were accepted in the **iPhone with Dynamic Island (medium display)** slot. Their current saved order is **01, 04, 02, 03**. A brief drag-reorder attempt left the order unchanged; the four accepted assets were retained.

The TestFlight beta description below was saved and read back after a full page reload (811 characters). Build **0.2.0 (62)** received the What to Test text below (1218 characters), and App Store Connect confirmed **Saved**. The six numbered checks were previously saved for build 55 (1120 characters); build 62 adds the introductory privacy-disclosure note. The internal group shows one tester and both builds **Testing**. TestFlight's invitation screen says screenshots/category come from the latest version that reached **Ready for Distribution**; these draft listing assets are not yet evidence that they appear in tester invitations.

The App Store version remains **Prepare for Submission**. No App Review submission or App Store privacy-form update was made. Apple's tester record now shows **Installed 0.2.0 (55)** on the iPhone 15 Pro; installation of build 62 and a fresh contribution upload remain unverified. See [release evidence](https://github.com/freeappstore-online/platform/issues/863#issuecomment-7238215894). Public release and wider beta access remain separate work.

The screenshot captures remain build **55** from the source/fixture documented in [store-assets/README.md](store-assets/README.md) and the raw manifest. Build 62's privacy-manifest change does not alter the captured UI. Do not relabel these historical captures as build 62.

## App information

| Field | Value |
| --- | --- |
| Name | FreeAppStore Companion |
| Subtitle | Your apps, one place |
| Primary category | Productivity |
| Secondary category | Utilities |
| Price | Free |
| Marketing URL | https://freeappstore.online/install |
| Support URL | https://docs.freeappstore.online/devices/ |
| Privacy policy | https://freeappstore.online/privacy |
| Support email | support@freeappstore.online |
| Account deletion information | https://freeappstore.online/delete-account |
| Keywords | web,apps,favorites,shortcuts,tools,productivity,narration,audio,community,location |

Use the existing legal seller/copyright information from the account; do not invent a company name or reviewer contact. Productivity and Utilities were saved in App Store Connect; the other operational fields still need verification as part of release review.

## Promotional text

Find useful free web apps, keep your favourites close, and give back with optional on-device audio generation. Choose what your phone shares and when it contributes.

## Description

Your favourite FreeAppStore apps, closer at hand.

Record your routes with your phone locked, set places that remind you to open an app, and lend your phone to help apps generate narration. Browse the full set of free web apps on freeappstore.online in Safari.

MAKE IT YOURS
Places stay on this device and notify you to open a first-party app when you arrive at or leave somewhere. Nothing about them is uploaded.

HELP CREATE NARRATION
With Contribute, you can help participating apps make audio, such as book narration. Choose the apps you want to support and download the optional voice model. Generation happens on your device; completed audio is uploaded to FreeAppStore for checking before it becomes available to others. See upcoming work, progress and the results of your contributions.

RUN ON YOUR TERMS
Set contribution preferences for charging, connectivity, battery level, quiet hours and daily limits. Use Run now while the app is open, or let iOS schedule background work when your conditions allow. Switch Contribute off at any time. iOS controls background timing, so continuous background generation is not guaranteed.

SHARE LOCATION ONLY WHEN YOU CHOOSE
Connect supported apps that need route recording, and enable location sharing separately for each one. See the sharing status, map and history, pause an app or pause everything, and turn sharing off when you are done. Location permission is optional and is not needed to browse the Store or generate audio.

FreeAppStore Companion is free to use. Browsing and opening web apps need an internet connection. Account connection is required for contributions and location sharing. Audio generation requires an additional voice-model download of approximately 350 MB and available device storage. Apps and available contribution jobs can change over time.

## TestFlight beta description

FreeAppStore Companion puts the native features of FreeAppStore on your iPhone: route recording, places and narration. A link in Settings opens freeappstore.online in Safari.

Optional Contribute lets your device generate narration for participating apps. Choose apps, download the voice model, and watch progress and upcoming jobs. Run now works while the app is open; iOS schedules background work when your configured conditions allow. Optional location sharing helps supported apps record routes with your permission and per-app controls.

Browsing does not require an account. Contributions and location sharing require connecting your FreeAppStore account. This beta is for testing; available jobs depend on what app publishers have queued.

## What to test — 0.2.0 (62)

Build 0.2.0 (62) updates the app's privacy disclosures for account-linked contribution activity.

1. Open Settings and check that Browse apps on freeappstore.online opens Safari. The app has no in-app list of apps.
2. Sign in, open an app under Sharing and check its page: map, timeline and Places.
3. If you want to contribute, connect your account, choose an app in Contribute settings, and download the voice model on Wi-Fi. Check the upcoming-work list and tap Run now while keeping FreeAppStore open. Look for the upload and its eventual result in Activity. An empty queue is a valid state.
4. Check charging, network, battery, quiet-hours and daily-limit controls. Off should stop contribution. Background execution is scheduled by iOS and may not start immediately.
5. If you use a supported route-recording app, enable sharing only for that app. Check pause/resume and the map/history. Do not enable location just to test Contribute.
6. Try larger text in iOS Settings. Report clipped controls, unreadable text, crashes or incorrect contribution results through TestFlight, including the app version and the relevant screen. Do not include account tokens or private location data.

## App Review notes

Paste into App Store Connect. The app name is left out on purpose until it is decided (#950).

This app has no app store, directory or catalogue of third-party apps. Its tabs are Sharing, Contribute and Settings. It installs no executable code and downloads none: the optional voice model is a data file, pinned by SHA-256, read by the bundled inference library. One Settings link opens our website in Safari.

REVIEW ACCOUNT. Sign-in details are in the Sign-In Information fields (username apple-review). It is an ordinary account with no special privileges. Nothing is simulated.

1. Sharing tab, "Sign in to FreeAppStore". On the web page that opens (a private, in-app browser session), tap "Reviewer sign-in", enter the username and password, check that the code matches the phone, and tap "Connect this phone". You return to the app signed in.

NATIVE FEATURES
- Sharing and background location. Sharing lists the services that may receive this phone's location. Today there is one, Run, our own running and walking tracker. Open Run under Sharing, read the disclosure, accept, and allow location "Always" with Precise on. While you record a route in Run, the app collects location in the background (UIBackgroundModes: location) so the route continues with the screen locked or Run closed, which is the point of recording an activity. Collection stays off until you turn Run on, and you can pause one service or everything, or turn it off. The map and history are in the same screen. Recipients are first-party only: the list of services is fixed in our server code, a web app cannot add itself, and location is never sold, used for advertising or sent to third parties. To try it: in Safari on the same phone, first open https://api.freeappstore.online/v1/auth/reviewer/enter (this switches on reviewer sign-in in Safari, where you cannot reuse the app's private session), tap Open Run, tap Sign in, use the same review username and password, start a recording in Run, lock the phone and walk. Points appear under Sharing. A screen video of a locked-screen recording is linked in the Notes field [owner: add link].
- Places. Open a connected service's page under Sharing, then Places. You can add up to 20 places (Always location, Precise on). The phone notifies you on arrival or leaving. Places stay on the device and are never uploaded.
- Contribute. Choose an app, accept its disclosure, download the approximately 350 MB voice model on Wi-Fi, and tap Run now with the app on screen. It claims narration jobs written by app publishers from public-domain book texts, generates the audio on the device, and uploads it to us for checking. Activity shows progress and results. The upcoming list has a "Report this text" action. No microphone is used. Run now waives only the charging requirement; it still stops for low battery, Low Power Mode and a hot phone. Automatic background runs use BGProcessingTask, only under the user's own conditions (charging by default), and the user can turn Contribute off. Jobs depend on what publishers have queued; we keep the Books narration queue stocked during review, and an empty list is a valid state.

ACCOUNT. Settings has Delete account, which asks for confirmation and deletes the account inside the app for every sign-in provider, plus Sign out and privacy information. Deleting the review account is permitted; signing in again recreates it empty.

DATA. Location updates go only to the services the user enabled and are kept for 7 days. Contribution uploads and their quality records are linked to the account. See the privacy policy.

## Screenshot plan and capture rules

Use real, clean simulator captures of this app. Do not show private profiles, tokens, pairing codes, real routes, invented completed contributions or fictitious production queues. Keep the pixels of the actual app visible; decorative captions must describe demonstrated behavior.

Suggested sequence: Sharing with a route map; an app page with Places; Contribute. The earlier Store-based captures in `store-assets/listing` no longer match the app and must be redone (#950). A signed-out Contribute explanation may be used if it adds useful information, but it must not be presented as a completed generation run. Capture signed-in contribution controls only with a permitted, documented review account or clearly documented offline fixture; do not borrow a personal account for marketing screenshots.

As checked on 2026-11-28, [Apple's screenshot specifications](https://developer.apple.com/help/app-store-connect/reference/app-information/screenshot-specifications) require an iPhone Dynamic Island medium-display set. Use **1206 × 2622** (iPhone 16 Pro) and optional **1320 × 2868** large-display coverage. Use PNG/JPEG without transparency, one to ten images per set. App Store Connect's actual upload validation remains authoritative if its device slots change.

The current release is **iPhone-only**: both the uploaded 0.2.0 (55) IPA and the capture build declare `UIDeviceFamily=[1]`, matching `TARGETED_DEVICE_FAMILY: "1"` in `ios/project.yml`. It can run in iPhone compatibility mode on iPad, but must not be presented as a native iPad layout. A 13-inch iPad screenshot set becomes required if a future build adds native iPad support; 2064 × 2752 is an accepted portrait size. A compatibility-mode screenshot is not evidence of that support.

## Remaining submission work

- Optionally reorder the accepted screenshots to 01, 02, 03, 04. The current 01, 04, 02, 03 order is usable and all images were visually verified.
- Complete the age-rating, content-rights, export-compliance, accessibility and regional availability forms with answers matching the current app. Do not claim accessibility support without the relevant verification.
- Complete App Privacy answers against the app/server behavior and privacy manifest; optional account, generated audio, location, performance and diagnostic collection must not be described as no collection.
- Supply private reviewer access and the account holder's real review contact. Check any agreements or regional trader declarations the account requires.
- For wider TestFlight availability, create an external testing group and complete Apple's beta review. For public App Store availability, submit the version for App Review and verify approval/release separately. Internal TestFlight availability alone completes neither step.

Apple field definitions: [platform version information](https://developer.apple.com/help/app-store-connect/reference/app-information/platform-version-information).
