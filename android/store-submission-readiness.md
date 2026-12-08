# Android submission readiness

Checked **2026-12-05** for `online.freeappstore.companion`, tracked in [#934](https://github.com/freeappstore-online/platform/issues/934). Production **82 / 0.2.0** has been **submitted for review**. Play Console shows **Changes in review**, submission activity **1**, timestamped **5 December 2026, 14:42 Australia/Melbourne** (03:42 UTC). Approval and public production availability are **not yet verified**. Keep #934 open until actual public availability is confirmed. Earlier draft and installation checkpoints below are historical.

## Submitted for review — 2026-12-05 (#934)

The actual **Send changes for review** action and confirmation completed for 11 changes.
Publishing overview then displayed **Changes in review**. Submission activity **1** at
`/publishing/submission-activity/1/details` shows **17 details**, including production
**82 (0.2.0)** with **Start full rollout**, targeted to **Australia, United Kingdom and
United States**, and all submitted declaration/instruction changes. **Managed publishing
is off**. This records a requested rollout under review, not an already published release.

Both English listings, Data safety, Activity and fitness, reviewer access/instructions,
background-location and foreground-service declarations are included. The location and
all three foreground-service video URL fields saved successfully using the direct public
MP4 URLs in the [review packet](play/review/README.md). Drive view-link validation had
returned HTTP 429 despite actual anonymous playback; the direct MP4 URLs were accepted
by the Console checker. Both reviewed files were independently downloaded without
authentication and match their recorded SHA-256 hashes. This is not policy approval.

Before the production save, release validation showed **zero errors** and one
**nonblocking native debug-symbols warning**. At submission, Google's quick checks were
running with a displayed estimate of up to 14 minutes. Their result and Google's subsequent
review/approval state must be checked separately. A subsequent fresh Publishing overview
still showed **Changes in review**, production82 and managed publishing off; the quick-check
banner was no longer shown and no error banner appeared. This does not establish completed
human review or approval. Public listing availability and delivery to a user's phone remain
unverified.

The submitted binary is CI-signed 82, source `c1174669`, from
[Actions run 47470847934](https://github.com/freeappstore-online/platform/actions/runs/47470847934).
Its APK/AAB signatures, upload certificate, source/version and resource attribution were
verified; the internal track was independently confirmed `completed`. Real signed 82
emulator generation uploaded all six formerly failing words to **Being checked**. The
location demonstration imported an actual `0.08 km` route from simulated public-park GPS
while the companion was backgrounded, then used the actual pause control. Original
signed 77 permission steps and updated 82 runtime footage are explicitly distinguished;
host Run screenshots are labeled as stills with actual permission/gap warnings retained.
All app builds and compiled checks ran on GitHub Actions. See
[capture provenance](play/review/capture-provenance.json) for exact evidence and limits.

## Historical Console preparation

### Earlier production draft checks — 2026-12-05 (#934)

At this earlier checkpoint, the Console identified the app as **Draft**, with production
**Inactive**. Internal version **77** was the selected production candidate; internal distribution is not a public
production release. At the start of this check, App content listed three declarations
needing attention: **Data safety**, **Location permissions** and **Foreground service
permissions**. The dashboard showed 10 of 11 setup tasks complete.

The subsequent [GitHub Actions run](https://github.com/freeappstore-online/platform/actions/runs/47460577113)
passed its build, emulator and signed-release gates and published internal **78 / 0.2.0**.
A fresh Publisher API read verified internal 78 as `completed` and production 77 still
`draft`. That run followed an IDE-metadata exclusion change; it did not change Android
runtime source. The saved production candidate and review-capture artifact remain 77.

**Data safety is now completed and saved**, confirmed by the Console's “Change saved.
Send for review in Publishing overview” result. This change has **not** yet been sent for
review. The preview lists the following saved disclosure:

| Type | Collection / sharing | Purposes |
| --- | --- | --- |
| Name; Email address | Collected only | App functionality; Account management |
| User IDs | Collected and shared | App functionality; Account management; Analytics; Fraud prevention, security and compliance |
| Precise location; Fitness info | Collected only | App functionality |
| Other audio files; Other user-generated content | Collected and shared | App functionality |
| App interactions; Diagnostics | Collected and shared | App functionality; Analytics |
| Device or other IDs | Collected only | App functionality; Account management; Fraud prevention, security and compliance |

Every selected type is **optional** and **not processed ephemerally**. Store browsing
works signed out; authenticated contribution, pairing and location features are optional.
The form retains encrypted-in-transit **Yes**, OAuth and username/other-authentication
account creation, and `https://freeappstore.online/delete-account` for account and partial
data deletion requests. The source-backed transfer exception for user-enabled Run location
does not extend to publisher-visible contribution identity, reports and diagnostics.
Publisher responses contain generic runner type/device model, not the unique native
device credential, so device IDs are not marked shared.

**Health apps was corrected and saved** from “My app does not have any health features”
to **Activity and fitness** only, reflecting Run exercise/route recording. The regional
requirements step explicitly says no regional requirements currently apply. The Console
confirmed this change is saved in Publishing overview, ready for review. App content now
has **two** declarations needing attention: Location permissions and Foreground service
permissions.

The live background-location form requires an app-purpose text (500 characters), **one**
core background-location feature text (500 characters), and a working review-video URL.
Run route recording is the proposed single core feature; the prominent disclosure must
still cover both Run and Places. The foreground-service form identifies undeclared
`FOREGROUND_SERVICE_DATA_SYNC` and `FOREGROUND_SERVICE_LOCATION`, asks for task categories,
and reveals a required demonstration-video URL for each selected task. The source-backed
task choices are Data sync → Network processing → Other (upload/download), Data sync →
Local processing → Other, and Location → User-initiated location sharing: **three required
URL fields**, with the actual contribution clip reusable for the first two. Text-to-audio
generation is not declared as Media transcoding, and Places does not select the foreground-
service Geofencing category. This inspection was discarded without saving an incomplete
declaration. Actual recordings
and the final saved permission forms remain pending; no illustrative/fabricated footage
has been submitted. See [review packet](play/review/README.md).

The account banner says trader status is due by **February 2027**. Its detail view says
only the account owner can declare it, and the current identity's Get started button is
disabled. This is a confirmed account-owner dependency, but the banner alone does not
establish that production submission is currently blocked. Production eligibility and
publishing-review gates were inspected after saving Data safety: the Production page
offers an enabled **Create new release** button, with no tester-count/application-for-access
gate shown. The dashboard exposes the five production tasks (countries, create, preview,
send for review, publish). The initial country list was empty. Following the authorized
initial English-language launch configuration, **Australia, United Kingdom and United
States** were saved and independently read back as **Targeted (3)** (the United States
entry includes seven locations). Publishing overview has **Managed publishing off** and
**Send app for review** disabled until the required dashboard tasks are complete. It lists
the saved Data safety and Health apps changes alongside the existing listing/content
changes. The subsequent saved production draft and its validation result are recorded below.

**All countries (#954, 2026-12-07):** Production → Countries/regions was changed from Targeted (3) to
all 178 countries/regions plus *rest of world* (new countries are included automatically). Publishing
overview showed exactly two pending changes ("Add 174 countries/regions" and "Add rest of world"),
both sent for review with managed publishing off. They go live in the new countries once Google
approves.

The reviewed full-description source now describes Places and publisher-visible
contribution diagnostics/public audio reuse. A bounded text-only Publisher API attempt
accepted the temporary edit's listing PUTs, but `edits.validate` returned **HTTP 403**.
The edit was deleted without a commit, so this attempt did not change the live listings
or images. Both English locales were subsequently saved through Console with the approved
full description. The subsequent policy follow-up added the same personal-activity,
nonmedical-device and qualified-clinician guidance paragraph to both locales; the Console
reports **2,540 characters** after trimming the final newline. Each save, including that
follow-up, was confirmed by “Change saved. Send for review in Publishing overview.” A fresh
Publisher API read independently confirms both locale descriptions exactly match the
2,540-character source after `trimEnd`; the default language remains en-GB. Titles, short descriptions,
images and their existing asset labels were not edited. No service-account grants were
expanded to bypass the validation failure.

**Production release `77 (0.2.0)` is now saved as a draft**, using the existing library
bundle 77 (minimum API 29, target SDK 36). The Console assigned release ID **1**, production
track ID **4699810133561993026**. First-release notes were supplied for both English locales.
The preview identifies exactly **two blocking errors**:

1. Permissions in the release have not been declared; its action opens the background-
   location declaration.
2. The app must declare its foreground-service permissions.

There is also one **nonblocking warning**: native-code debug symbols have not been uploaded.
No tester-count, production-access application, trader-status or additional account gate
appeared in this release validation. The draft cannot be saved from Preview and confirm
until the two permission declarations are complete. The saved prepare-stage draft persists;
it has **not** been submitted for review, approved, rolled out or made publicly available.

The dedicated API 34 emulator installed the verified signed APK from [bundle-77 CI](https://github.com/freeappstore-online/platform/actions/runs/47454595837), without a local build. Initial CUA
attempts encountered Android System UI unresponsiveness and host-window targeting/focus
problems, without producing review footage. Subsequently, maximizing Android Studio using
its native “zoom the window” accessibility action restored host pointer control, verified
by opening its device chooser. The actual guest permission/feature flow and two real
demonstrations remain in progress; accessible recordings are still required before the
permission forms can be completed. Capture provenance and troubleshooting evidence are in
[review capture provenance](play/review/capture-provenance.json).

### Live installation check — 2026-11-29

The Publisher API and owner Console independently confirm internal release **68 / 0.2.0**
is active, fully rolled out and available to internal testers (14,637 supported devices).
The selected owner-testing list now contains the two explicitly requested Google accounts;
the Console confirmed the saved count of two. The join URL remains
`https://play.google.com/apps/internaltest/4701334236045250583`.

The Google-generated universal APK was downloaded through the Publisher API, without
installing it on the owner's phone. `apksigner` verifies its v3 signature and Google source
stamp; the signing certificate matches `generatedApks.list`. It identifies package
`online.freeappstore.companion`, version 68, minimum API 29 and target API 36, and contains
ARM64. Its ZIP passes 16 KB alignment validation and every ARM64 ELF LOAD segment has
at least 16 KB alignment. These checks do not prove delivery to a particular Pixel.
The owner subsequently confirmed that installation on the Pixel succeeds. No phone was
attached through ADB, so the original device error and its exact cause were not established.
The added account's invitation was independently visible in the browser; acceptance was
not performed by the agent. Local artifact evidence is retained in `build/play-verification/`.

The live dashboard now reports **10 of 11** setup tasks complete; dedicated sign-in
details and the recorded 18+ audience were saved on 2026-11-29. Data safety remains
unfinished. Both English listing titles are saved as **FreeAppStore: Apps & Tools**,
independently verified through the Publisher API. Production has no release, and the
trader-status banner remains visible. Internal availability is not public-review readiness.

Publishing overview lists both English locales with all required listing information, but submission is disabled until these dashboard tasks are complete:

| Task | Prepared state |
| --- | --- |
| App category and contact details | App; Productivity; `support@freeappstore.online`; `https://freeappstore.online`. Saved through owner Console: category pending review, contact details confirmed **Change published**. Dashboard marks this task completed. Support phone left empty; no number invented. |
| Sign-in details | Store browsing works signed out. Contribute and Sharing require account connection. Dedicated `google-review` credentials and 467-character feature instructions saved in the private Console form after explicit owner approval. Optional partner-device feedback testing switched off and saved. Task complete. |
| Target audience | An earlier [release record](https://github.com/freeappstore-online/platform/issues/654#issuecomment-7117273501) records the owner decision as 18+ only. Saved **18 and over** in Console; task complete. Optional Play blocking of minors was not selected. The audience choice is not a content-rating audit. |
| Data safety | Draft saved with precise location, name, email, user IDs, fitness info, other audio, app interactions, other user-generated content, diagnostics and device/other IDs. Purpose/sharing reconciliation remains unfinished; not submitted. |

Privacy policy, ads, content rating, government, financial features, health and listing setup are marked completed in the dashboard. This reports saved Console state, not a fresh certification of those older answers. Trader status is still called out in the account banner.

## Android data inventory and proposed form mapping

Google's [Data safety definitions](https://support.google.com/googleplay/android-developer/answer/10787469) cover data sent off-device, including pseudonymous identifiers and optional features. They differ from Apple's categories and purposes. The rows below derive from Android code and the shared backend, not from an Apple-label copy. Collection is not ephemeral: account rows, job records and location queues persist. Optional authenticated features can be avoided while using Store; do not describe that as no collection.

| Proposed Google type | Actual flow and purpose |
| --- | --- |
| Personal info: Name, Email address, User IDs | Account authentication/profile and device association. `CompanionRepository.kt`, backend `routes/native.ts` `/me`, `routes/auth.ts`. App functionality and account management. The app does not require a phone number or postal address. |
| Device or other IDs | Native-device ID/credential and account-linked runner; stable hashed-IP pairing identifier with UTC-day counter. Device connection, security and abuse prevention. No advertising identifier. `FasApi.kt`, backend `native-auth.ts`, `native-companion.ts`. |
| Precise location | `LocationService.kt` → `CompanionRepository.sync` uploads coordinates, accuracy and timestamp only after per-app consent and Android fine/background permissions. App functionality. Approximate-only permission does not start this collector; do not infer approximate-location collection from the manifest's coarse permission alone. Check any infrastructure IP geolocation separately. |
| Audio files: Other audio files | On-device synthesized narration uploaded with sentence timings under the connected account. `Generation.kt`, `Kokoro.kt`, generation result endpoint. App functionality. This is not microphone recording, music-library access or a user's recorded voice. |
| App activity: Other user-generated content | Optional quality-report note and submitted review content in `GenerationApi.report`; the selected app's publisher can see it. App functionality. |
| App activity: App interactions | Account-linked job claims, uploads, quality choices, outcomes and device last-seen activity. App functionality; operational analytics when used to inspect usage or job health. Catalogue search, favourites and recents stay on-device. |
| App info and performance: Diagnostics | Attempt error class/message, stage duration, CPU, memory, battery/charging, network, thermal state, app/OS/device version and execution context. `AttemptProbes.kt`, `Generation.kt` `Attempt.json`, backend generation events. App functionality and Analytics: Google's definition includes diagnosing bugs and monitoring app health even without an analytics SDK. No crash-reporting SDK or uploaded crash stack was found. |

**Actual recipients matter.** App publishers can be third parties, not merely service providers: generation owner endpoints expose contributor user ID/login, reports and attempt records. Prepare **Shared** for those identifiers, report content, interactions and diagnostics; do not claim “no sharing” solely because the first upload goes to FreeAppStore. Accepted audio is publicly available. User-selected location recipient apps and explicit Share record exports also transfer data. Google's user-initiated/consented-transfer exception may apply to a particular flow; do not apply it to unrelated publisher-visible diagnostics by assumption. Reconcile recipient ownership and actual disclosure before final form submission.

**Not collected by these native features:** QR camera frames remain local; no microphone permission; no contacts/calendar/SMS/installed-app inventory; local catalogue search/favourites/recents are not uploaded history. External browser apps have their own data behavior. Android uses native location APIs, a locally rendered route map, CameraX/ZXing and offline Sherpa inference; no advertising, analytics or crash-reporting SDK appears in `app/build.gradle.kts`. This dependency observation does not negate the explicit backend telemetry above.

**Security and deletion:** native API uses fixed-origin HTTPS with redirects refused, and the manifest disables cleartext traffic and Android backup. Existing model downloads verify a pinned hash. The app's signed-in Settings includes **Delete account**, confirming and deleting the account in the app (`DELETE /native/me` with the device credential, any sign-in provider, #953). The public [deletion resource](https://freeappstore.online/delete-account) was fetched successfully and names the companion, describes the web path, support fallback and retained records. This supports an available deletion-request path; no real account was deleted during verification. Sign out only revokes the device and is not account deletion. Do not claim an independent MASA/security-lab badge from the repository audit.

Retention and linked-data details: [device data inventory](../docs/device-data.md), [native companion lifecycle](../docs/native-companion.md), [privacy policy](https://freeappstore.online/privacy). Active location rows expire after seven days and generation attempts after fourteen days, with a cleanup job every fifteen minutes; managed database recovery history can retain older copies for up to thirty days depending on plan; submissions/reports last until account or app removal. Accepted narration can remain public without the contributor after account deletion, while publisher blocks/audit entries can retain the user ID until app removal. Do not promise every record is erased immediately.

## Earlier preparation notes (2026-11-29)

1. **Intended audience:** the recorded 18+ owner decision is now saved in Console. Review eligible catalogue and book content against the existing content rating. An age-target choice does not establish rights to or suitability of every live catalogue item.
2. **Durable reviewer access:** as of 2026-11-29, `google-review` is provisioned, live native pairing/Run authentication are verified, and private Play Console credentials/instructions are saved. See [review access and evidence](../docs/store-review-access.md). Its password remains encrypted in ops. An expiring one-use pair code or production CI OAuth token is not reviewer access. The saved instructions explain sign-in, model download, variable real work, Run now, optional location permission and the same-account receiving-app flow. Full physical-device feature review remains separate. Do not use the owner's credentials or fabricate jobs.
3. **Data reconciliation:** [source and configuration reconciliation](../docs/native-store-data-reconciliation.md) establishes stable IP hashes, normal 27–51-hour active counters and backup inclusion; Cloudflare log/lifecycle reads returned 403. Run is the sole curated, same-user location recipient, attributed to the platform owner; saved workout summaries remain local to its browser. Prepare optional linked Fitness info for exercise-recording functionality alongside Precise location under Google's definition. Independent Contribute publishers can receive identity/reports/diagnostics and need separate sharing treatment. Remaining owner facts are actual secondary uses, legal controller relationships and the specific inaccessible infrastructure settings—not what the native payload contains.
4. **Permission review:** background location and foreground location/data-sync services are declared. Background location also serves **Places** (#895): geofences the user sets up for an app, kept on the phone, that notify them to open it (add this to the declaration's use description and the demonstration video, and to the prominent disclosure, which now says so). Prepare a real demonstration of the disclosure, runtime permissions, enabled recipient, persistent notification/pause and benefit while the app is not visible. Any requested review video must show the running app, not illustrative artwork. The sign-in/recipient access dependency must be resolved first.
5. **Account/legal facts:** trader details, distribution rights and selected territories must match the real owner/publisher arrangements. No legal agreements or new security permissions were accepted during listing work.

Google's [account-deletion requirements](https://support.google.com/googleplay/android-developer/answer/13327111) and [User Data policy](https://support.google.com/googleplay/android-developer/answer/10144311) should be checked alongside the actual Console form. Keep incomplete declarations as preparation until these remaining facts are resolved; saved artwork does not authorize inaccurate answers or bypass review.
