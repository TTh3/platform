# Production review evidence

Production release work is tracked in [#934](https://github.com/freeappstore-online/platform/issues/934).
This packet records source-backed form answers and required demonstrations. It is not proof that
Google has approved or published the app. Actual Console state belongs in
[submission readiness](../../store-submission-readiness.md).

## Verified review videos

Production `0.2.0 (82)`, source `c1174669`, was **submitted for review** on
2026-12-05 at **14:42 Australia/Melbourne** (03:42 UTC). Play Console shows
**Changes in review**, submission activity **1**, with the requested full rollout to AU/GB/US.
Managed publishing is off. Approval and public production availability remain pending;
[#934](https://github.com/freeappstore-online/platform/issues/934) stays open. Internal 82 remains
completed. The earlier 03:39 UTC draft-only checkpoint is historical in the provenance record.

| Declaration | Public review video | SHA-256 |
| --- | --- | --- |
| Background location and location foreground service | [Actual background route demonstration](https://drive.google.com/file/d/1ovI34E-vNyEihttvdE670gZ5KeEC7OGM/view?usp=drivesdk) | `f116125236408c25d5fcafd281446b3bb2a44af4c82db6c189ae459417926701` |
| Data-sync processing and transfer | [Actual generation and upload](https://drive.google.com/file/d/1vF27GSFCL05EIWs1uuHjRMriXYKKpzE7/view?usp=drivesdk) | `b9e890b47cc8eea51df59934c49b942081525a30831bfd699156ddef443b67c8` |

Drive metadata confirms anyone-with-link reader access. Independent anonymous full-file downloads
match these hashes and the reviewed MP4s, without a sign-in or access request.

Play Console saved the background-location and all three foreground-service URL fields using
the [direct location MP4](https://drive.usercontent.google.com/download?id=1ovI34E-vNyEihttvdE670gZ5KeEC7OGM&export=download)
and [direct generation MP4](https://drive.usercontent.google.com/download?id=1vF27GSFCL05EIWs1uuHjRMriXYKKpzE7&export=download).
Its view-link URL checker had returned HTTP 429 despite public playback. These declarations are
included in submission activity 1. Submission is not Google approval or public availability;
the latest review state belongs in submission readiness.

The location video labels the original signed77 consent and Android permission flow, then the
updated signed82 app with those grants preserved. Real Android background footage uses simulated
public-park GPS. Actual host Run screenshots are labeled as stills: the imported `0.08 km` route,
ungranted host location, pause notice and GPS-gap warnings remain visible. The video ends with the
actual native **Pause all** control. Its 121.2-second length preserves the full permission steps.

The 73.73-second contribution video shows signed82 **Run now**, actual generation of the six words
that previously failed, a real `congratulations-en` upload becoming **Being checked**, its processing
metadata, and **Off** after the last upload. The new verdicts remain pending. Original source files,
edits, version boundaries and hashes are recorded in [capture provenance](capture-provenance.json).

## Pair the capture emulator

Use the signed artifact from the selected GitHub Actions release run. All builds and packaging
run on GitHub runners. The ordinary `google-review` account can pair through the documented
console code flow before recording, using the existing ops credential:

```sh
~/dev/ops/bin/ops get fas GOOGLE_REVIEW_PASSWORD | node android/play/review/reviewer-pair-code.mjs --copy-code
```

Read the ops secret-management skill and `~/dev/ops/AGENTS.md` first. The helper uses the normal
HTTPS reviewer form, its browser-binding cookie and password verification, then verifies the
account is `review:google` with only the `user` role. It creates one real, short-lived pairing
code. Enter it using the companion's **Type the code** and **Connect** controls. The helper
clears the clipboard within 90 seconds and checks the actual new Android device; an unverified
pairing exits unsuccessfully. Passwords, sessions and codes are never printed or written to files.
This preparation does not grant app location permissions or demonstrate generation.

If the host clipboard does not reach the guest, append `--emulator-clipboard`. The optional
macOS helper uses the installed Python `grpc` package and the SDK's authenticated, loopback-only
clipboard service. It selects only `fas_play_review_34` / `emulator-5582` / port `8556`, compares
the copied text in memory, and clears both clipboards. The actual Android **Paste** and
**Connect** actions still use the visible UI. It sends no taps, permission grants or app data.

## Background location

Google asks for one core background-location feature in this declaration. The prominent disclosure
must still describe every background-location use, including local Places notifications.

App purpose (below the Console's 500-character limit):

> FreeAppStore is a companion for discovering and opening web apps, generating their published audio on the phone, and enabling optional phone features. A user can connect Run to keep recording a run or walk while the phone is locked or another app is on screen. Location sharing is enabled per app with disclosure, Android permission, and pause/revoke controls.

Declared location feature (below 500 characters):

> User-enabled background route recording for Run. After the user enables sharing and grants precise/background location, the phone records timestamped route points while FreeAppStore is closed or not in use. Run reads only that same account's points for an active recording. Restricting updates to the frontmost companion screen would leave gaps when the user locks the phone or switches to Run in the browser.

The demonstration must show the actual Android app's prominent disclosure, the subsequent runtime
permission prompt, and the declared feature working while the companion is not visible. Use an
isolated emulator and an ordinary review account. Identify simulated coordinates as a demonstration;
do not present them as a person's real exercise. Do not record passwords or personal information.
The preferred duration is 30 seconds or less. Keep the original recording and capture provenance.

Source: `MainActivity.kt` (disclosure and permission flow), `LocationService.kt`,
`CompanionRepository.kt`, backend native grants/location routes, and Run's same-account location
consumer. [Google's background-location requirements](https://support.google.com/googleplay/android-developer/answer/9799150).

## Foreground services

The current manifest declares location and data-sync foreground services:

| Service | Console use case | Demonstration |
| --- | --- | --- |
| Location | User-initiated location sharing | The user enables Run, allows location, observes the ongoing notification and background route updates, then can pause sharing. |
| Data sync | Network upload/download; local audio processing (Other, if offered by the Console) | The user selects Contribute and Run now, the installed model generates actual published work, AAC encoding completes, and the result uploads with its real activity outcome. |

Places uses the Google geofencing API; it does not run the location foreground service. Do not select
the foreground-service Geofencing use case merely because Places exists. Never substitute a fake
completed job, synthetic activity screen or iOS recording for an Android feature demonstration.
Text-to-audio synthesis is not transcoding existing media. Match the actual task and manifest type;
do not select a media-transcoding category merely because generated audio is encoded as AAC.

Source: `AndroidManifest.xml`, `ContributeWorker.kt`, `Generation.kt`, `Kokoro.kt`, `AacEncoder.kt`,
`Places.kt`. [Google's foreground-service declarations](https://support.google.com/googleplay/android-developer/answer/13392821).

## Data safety mapping

The Store works without connecting an account. Account and opt-in feature data can therefore be
optional under Google's definition. These data are not processed ephemerally: the server retains
account, contribution and location records. Retention and deletion limits remain described in the
public privacy policy and [data reconciliation](../../../docs/native-store-data-reconciliation.md).

| Data type | Collection/sharing | Source-backed purposes |
| --- | --- | --- |
| Name, email | Collected; optional account connection; not exposed by native contribution owner views | Account management and app functionality |
| User IDs/login | Collected and shared with the selected contribution publisher | Account management, app functionality, security/abuse prevention and linked contribution metrics |
| Precise location, fitness info | Collected after optional per-app consent; the explicit user-directed Run transfer supports Google's sharing exception for that flow | App functionality: same-account run/walk route recording |
| Other audio | Collected and shared: accepted generated audio is public and can be reused in the shared library | App functionality |
| Other user-generated content | Collected and shared: optional quality report notes reach the selected app's publisher | App functionality |
| App interactions, diagnostics | Collected and shared: contribution activity and attempt records reach the selected publisher | App functionality and Analytics, including monitoring job health and diagnosing failures |
| Device or other IDs | Collected: device association and pairing/security identifiers; unique native device IDs and credentials are not exposed by contribution owner views | App functionality, account management and security/abuse prevention |

The publisher-visible runner type and device model are diagnostic context, not proof that a unique
native device identifier is shared. Do not include native credentials in public review material.
The consent exception for Run does not justify excluding unrelated publisher-visible contribution
diagnostics from sharing. There is no evidence of advertising identifiers, contacts, SMS, calendar,
microphone recording or uploaded camera frames in the native companion.

[Google's Data safety definitions](https://support.google.com/googleplay/android-developer/answer/10787469)
explicitly cover optional signed-in features and define Analytics to include diagnosing bugs and
monitoring app health. A separate analytics SDK is not required for that purpose to apply.

Run recording also supports the **Activity and Fitness** health declaration. This does not imply
medical functionality, Health Connect access or collection of heart rate, symptoms or diagnoses.
[Google's health declaration categories](https://support.google.com/googleplay/android-developer/answer/14738291).
The listing includes the nonmedical-device disclaimer and clinician reminder required by the
[Health Content and Services policy](https://support.google.com/googleplay/android-developer/answer/16679511),
whose scope includes optional health features in apps with another primary purpose.
