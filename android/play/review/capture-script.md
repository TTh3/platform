# Android permission-review capture script

Prepared for [platform #934](https://github.com/freeappstore-online/platform/issues/934)
on 2026-12-05. This is a capture procedure, not evidence that a video has been
recorded or that Google has approved a declaration. Record completed observations,
file hashes and public playback URLs separately when the actual capture succeeds.

Use the signed release APK from the same CI run as the submitted AAB. Current
candidate: version `0.2.0`, code `82`, source `c1174669`,
[CI run 47470847934](https://github.com/freeappstore-online/platform/actions/runs/47470847934),
artifact `freeappstore-android-release-82`. Compare its `release.json` hashes and
upload certificate before installing on the dedicated emulator. APK installation
does not prove Play delivery; the candidate AAB and Play track are verified separately.

The verified CI APK is at
`build/android-939-release-82/freeappstore-android-release-82/app/build/outputs/apk/release/app-release.apk`.
The AAB is in the same artifact under `app/build/outputs/bundle/release/`.
Downloaded APK/AAB/mapping hashes and source, package/version, both signatures,
pinned upload certificate, APK 16 KB zip alignment, and bundled CMUdict resource,
BSD license and attribution were checked. Actions verified version 82 on the
internal Play track with status `completed`; production review remains tracked in #934.

The same run generated 18 actual Android AAC fixtures and nine real Kokoro word
fixtures, including the six words rejected in #939. Their exact bytes and actual
sentence metadata passed the unchanged backend verdict on the runner. These use
CI fixture transport; fresh live job receipts must be recorded separately.

Historical source movies and the first edited data-sync video remain **signed77
footage from emulator-5582**. Preserve their bytes, captions and observed outcomes. Their
original candidate/environment and source-specific versions are retained in
`capture-provenance.json`; add new signed82 takes as separate evidence.
The completed review videos linked in the README separately identify the original
permission steps and the updated signed82 runtime; do not relabel either source.

## Capture environment

- Dedicated AVD `fas_play_review_34`, Android 14 / API 34 Google APIs x86_64,
  1080 × 1920 at 420 dpi, serial `emulator-5554`. It contains no personal Google account.
- The verified CI APK was updated with `adb install -r` after CUA paused. Package
  manager reports version 82, the original first-install time, and retained fine,
  coarse and background location grants. No data clear or reset occurred. Confirm
  reviewer pairing and the installed model through the genuine app UI before a take.
- Navigate the real app, Android permissions and browser through CUA in Android
  Studio's Running Devices pane, following the [listing workflow](../README.md).
- Use the ordinary `google-review` identity, not the owner's browser or account.
  Follow [review access](../../../docs/store-review-access.md); obtain the existing
  password through the ops secret-management workflow. Complete sign-in before
  recording. Never record credential entry or export password-bearing UI state.
- Use the real installed model, or download it through the app's normal controls.
  Use actual public curated work; do not
  seed pretend jobs, change local databases, grant permissions through ADB, or
  substitute generated screens, notifications, logs or audio.
- Record directly from the named emulator with Android `screenrecord`; export the
  original MP4, inspect every frame and validate it with `ffprobe`. If a second
  take or an explanatory edit is necessary, preserve the source and disclose the
  edit in the capture record. Keep runtime permission/disclosure order intact.

## Clip 1: Run route recording

Declare **one core feature**: route recording for Run while the companion is closed
or not in use. The disclosure also names Places because that is another actual
background-location use. Do not add Places as a second declared feature in this
video, and do not claim Places uses the location foreground service.

Before recording, connect the reviewer account and have Run accessible in the
same emulator browser. A fresh permission-setup take starts from the companion's
Sharing screen with permission genuinely ungranted. The current signed82
continuation retains its existing grants: keep the original signed77 permission
source explicitly labelled, then record the actual signed82 Run benefit separately.
Do not silently reset the app or relabel an old prompt as a new take.
Aim for at most 30 seconds where the real flow permits;
retain a longer truthful recording if the Android steps need more time.

The completed capture used a separately authenticated host Chrome Run view while
the Android companion recorded in the background. Host views are genuine,
explicitly labeled screenshot stills; they are not continuous host video. Host
location permission stayed ungranted, and the actual resulting pause/permission
notice and GPS-gap warnings remain visible beside the imported `0.08 km` route.
The isolated Android browser's first-run Terms were not accepted.

| Sequence | Real UI and evidence to retain |
| --- | --- |
| Enable | The user selects Run in Sharing and enables its location access. Show the app's location disclosure legibly **before** any Android permission prompt. |
| Permission | Show the actual Android runtime request, choose Precise / while using, then follow the app's normal background-location setup and choose Allow all the time. Do not bypass these steps. |
| Start | Show Run enabled and the real sharing state. If required by Run's UI, start its route recording under the same reviewer account. |
| Background | Leave the companion using Home, then show the real persistent location notification and its Pause all action. Demonstrate points arriving while the companion is not visible, then show the resulting real route/history in the companion or Run. |
| Control | Show the user's pause control stopping sharing if time permits. |

For an emulator route, use a short sequence of emulator-supplied GPS coordinates
away from the owner's home/work, after normal permission and consent. Clearly
identify the footage as an **Android emulator demonstration with simulated GPS**
in the video title/description and capture record. Location points must still pass
through the real Android location service, durable queue, API and user-scoped
recipient flow; do not insert coordinates directly into application/backend data.
Record timestamps of fixes while the companion was not foregrounded and verify
that the final UI actually displays those received points.

The successful capture supplied six public-park fixes 11 seconds apart, with the
official emulator command's optional velocity set to 3 knots (about 1.54 m/s).
The first trial omitted velocity and reported zero speed, so the genuine native
stationary guard correctly ignored its movement. Preserve that trial separately;
do not weaken the guard or count those inputs as a completed route. Exact fixes,
timestamps and actual Android readback are in `capture-provenance.json`.

Source: `MainActivity.kt` disclosure/permission flow, `LocationService.kt`
`FOREGROUND_SERVICE_TYPE_LOCATION`, `CompanionRepository.kt` consent/sync, and the
Run app's actual recording flow. The notification alone proves a running service,
not receipt or a completed route; show the resulting benefit too.

## Clip 2: Contribute Run now

Prepare the real voice model and opt into a public app with compatible open work
before recording, while respecting actual consent and download controls. Do not
capture the password or substitute an old successful job for the current run.

| Sequence | Real UI and evidence to retain |
| --- | --- |
| Initiate | Show the selected app, installed model and the user pressing **Run now**. |
| Process | Show the real generating state/progress and, where visible, the foreground contribution notification with its stop control. This is local inference and AAC encoding. |
| Transfer | Continue through the actual upload and show the resulting submitted job/activity with its real server verdict. A pending verdict remains pending; do not label it accepted. |
| Background/control | Where practical, show that the notification remains while the companion is backgrounded and demonstrate Stop after the completed job. |

Keep source evidence with the capture: `ContributeWorker.kt` passes
`FOREGROUND_SERVICE_TYPE_DATA_SYNC`; `Contributor` / `Generation.kt` runs the model,
AAC encoder and actual upload. A visible job count alone does not establish media
conversion or upload; retain the real run's stage/attempt evidence without tokens.
Current Google's general guidance lists media transcoding under `MEDIA_PROCESSING`;
the live Console task labels and the app's actual manifest must determine the
submitted type. Do not claim a service permission the binary does not contain.

## Playback and declaration handoff

Upload only the reviewed videos to a durable public playback destination. Google's
background-location guidance prefers YouTube and also accepts public Drive MP4
links. Verify signed-out playback, no login or access-request requirement, and no
password, personal account, unrelated notifications or owner's data in any frame.
Supply the Run clip for background location and the location FGS trigger; supply
the Contribute clip for the actual user-triggered data-sync processing/transfer
tasks. A saved URL or declaration remains subject to Google's review.

Official requirements checked 2026-12-05:
[background location](https://support.google.com/googleplay/android-developer/answer/9799150)
and [foreground services](https://support.google.com/googleplay/android-developer/answer/13392821).
