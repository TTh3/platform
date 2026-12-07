# Apple submission readiness

Checked 2026-11-28 for FreeAppStore Companion, app `6840294127`, current iPhone release **0.2.0 (62)**. Internal TestFlight shows build 62 **Testing**, and the public App Store draft selects it but remains **Prepare for Submission**. This is an evidence sheet, not a record of submitted privacy/content declarations. Saved artwork/copy is recorded in [store-listing.md](store-listing.md).

## App Privacy: answers supported by implementation

**Data collected: Yes. Linked to the user: Yes for the rows below. Tracking: No. Purpose: App Functionality.** Account/device linkage remains collection even when a feature is optional or the public audio manifest omits the contributor. The app has no advertising, analytics or crash-reporting SDK. Do not equate that with collecting no data. Apple's [privacy instructions](https://developer.apple.com/app-store/app-privacy-details/) require ongoing optional-feature collection to be disclosed.

| Apple data type | Actual flow / evidence |
| --- | --- |
| Name; Email Address | Connected account profile and authentication. `packages/backend/src/routes/native.ts` `/me`, `routes/auth.ts`; local profile in `CompanionRepository.swift`. |
| User ID | Account ID/login on device registration, leases, submissions and reports. App publishers can see contributors to their own jobs. |
| Device ID | Random native-device ID, credential association and runner `ndev:<id>`; no advertising identifier. `routes/native.ts`, `routes/generation.ts`. |
| Precise Location | Enabled, consented route samples: coordinates, accuracy and time. Platform retention seven days; Run can keep the user's saved workout until deleted. `LocationCollector.swift`, `LocationPolicy.swift`, backend `lib/native-companion.ts`. |
| Fitness | Run's route recording: coordinates, accuracy and time of an optional, consented run or walk (Apple counts exercise data as Fitness). Collected only, linked, App Functionality, optional; matches Play's Data safety "Fitness info" and "Activity and fitness" health declaration (#934). Declared in `PrivacyInfo.xcprivacy` (#948). **Add Fitness in App Store Connect App Privacy.** |
| Audio Data | Generated narration uploaded under the connected account. Accepted audio becomes public; the app never records microphone input. `Generation.swift`, `routes/generation.ts`. |
| Other User Content | Contribution quality choice and optional note, plus related submitted metadata, and the reason of a report on a job's text (#948). |
| Performance Data | Generation stage duration, CPU/memory and energy-related measurements in account-linked attempt records. |
| Other Diagnostic Data | Errors, app/OS/device versions, network/thermal state and execution context. Attempt records retained 14 days. |
| Product Interaction | Account-linked job claims, submission/review actions and outcomes; native-device last-seen activity. This describes use of Contribute/device services, beyond technical timings. **Added and archive-verified in build 62; include in App Store Connect App Privacy.** |

Fitness was added to the manifest under [#948](https://github.com/freeappstore-online/platform/issues/948), so the manifest now lists eleven types and matches the App Privacy rows above and the Play declaration. Nine of the others were declared in build 55's manifest. The [PrivacyInfo.xcprivacy](FreeAppStore/PrivacyInfo.xcprivacy) Product Interaction addition under [#866](https://github.com/freeappstore-online/platform/issues/866) was verified in the SDK 26.5 archive before signing/uploading build 62. Apple processed that build and made it available to the internal group. Product Interaction is the more specific usage category; do not also add Other Usage Data for the same records. Apple's [manifest data-type definitions](https://developer.apple.com/documentation/bundleresources/app-privacy-configuration/nsprivacycollecteddatatypes/nsprivacycollecteddatatype) support that classification.

The iOS app has no catalogue, favourites or search (#945). QR camera frames are not retained or uploaded. Offline Sherpa inference does not itself send data. The one link to freeappstore.online opens in the browser. See [data inventory](../docs/device-data.md), [SDK privacy review](Privacy/README.md) and the [public policy](https://freeappstore.online/privacy).

**Reconcile before final declarations:**

- Location collection accepts only fixes with horizontal accuracy at most 100 metres and preserves full coordinates. Merely handling iOS's approximate-permission flag does not establish Coarse Location collection; normal Reduced Accuracy fixes fail that gate. No speculative Coarse Location addition is proposed.
- Run is the sole curated location recipient, attributed to the platform owner in the registry; its saved workouts remain in browser storage. The companion uploads coordinates/time/accuracy specifically for run/walk recording. Optional, linked Fitness for App Functionality is declared alongside Precise Location under Apple's broad exercise definition (manifest and the table above, #948); this is a reasoned mapping, not a claim that workout totals, steps or heart rate are uploaded. See the [source reconciliation](../docs/native-store-data-reconciliation.md#run-versus-independent-publishers).
- Pairing stores a stable unsalted IP hash with a separate UTC-day counter, not a daily-rotating hash. Normal active retention is about 27–51 hours; counters also enter JSON backups of unverified expiry. Cloudflare log/lifecycle metadata reads returned 403. Include the identifier/security collection and use the [specific remaining configuration checks](../docs/native-store-data-reconciliation.md) instead of assuming no provider logs.
- Functionality is supported by account operation, delivery, quality checks and troubleshooting. If operators also use these records for audience/product analytics, add Analytics for the affected types. No such separate use is established by the native code audit. Owner confirmation concerns actual operational use, not permission to omit existing collection.

## Age-rating questionnaire

Use Apple's [current definitions](https://developer.apple.com/help/app-store-connect/reference/app-information/age-ratings-values-and-definitions/); let Apple calculate the rating. The following are implementation-backed answers for native capabilities, not a certification of every live catalogue item or queued book excerpt.

| Field | Prepared answer / limit |
| --- | --- |
| Parental controls; Age assurance | No native parental controls or age-verification mechanism. Contribution limits are not parental controls. |
| Advertising; Messaging/chat; Social media | No native advertising, user-to-user messaging or social feed. The app lists no third-party apps. |
| Unrestricted web access | No embedded general browser; the one freeappstore.online link opens in the external browser. |
| User-generated content | **Yes proposed:** publisher-created narration inputs/audio are part of the experience. This is broader than chat. |
| Shared location | No person/group sharing is implemented: approved Run access is for the same user's account. Recheck if more recipient apps are enabled. |
| Gambling; Simulated gambling; Loot boxes; Contests | None in native functionality. No wagering, randomized purchases or competitions. |
| Dating/relationships; Medical/treatment information | None in native functionality. |
| Health/wellness | Route recording supports exercise, but the native UI does not give lifestyle recommendations. Check displayed job content against this field before selecting a final answer. |
| Profanity, fear/horror, substances, suggestive/sexual content, violence, weapons | **Content inventory required:** backlog previews and generated book narration can contain third-party text. Do not select “None” across all fields from native UI strings alone. Review current eligible content and publisher restrictions, then record frequency. |

No Kids-category claim or fixed 4+ rating is justified by this review. Content restrictions, UGC reporting/moderation and any required regional rating details must match what users can actually encounter.

## Content rights and encryption

**Third-party content: Yes.** The app displays/accesses publisher app assets and text, narration inputs, voice-model data and third-party library components. Before affirming that all necessary rights are held, inventory publisher permissions, book/public-domain territory status, model/voice licences and required notices. The platform's code licence is not proof of rights to every book or model. This is an owner/publisher evidence gap, not a reason to choose “does not contain third-party content.” See Apple's [app information](https://developer.apple.com/help/app-store-connect/reference/app-information/app-information/).

**Encryption:** build 62's verified archive declares `ITSAppUsesNonExemptEncryption=false`, unchanged from build 55. The source uses OS HTTPS, Keychain, secure random generation and CryptoKit SHA-256 for PKCE/download integrity. These support **uses encryption, exempt from Apple's documentation upload**, not “no encryption whatsoever.” No proprietary encryption protocol was found. Include linked libraries when rechecking a new binary. Apple's [export guidance](https://developer.apple.com/documentation/security/complying-with-encryption-export-regulations) distinguishes exemption from all legal/export obligations; regional or government reporting facts remain the account holder's responsibility.

## Review access and owner-only facts

**Update 2026-11-29:** dedicated Apple and Google reviewer accounts are now built,
provisioned and verified against the live native pairing and Run authentication paths.
The missing-login implementation described below is superseded by
[store reviewer access](../docs/store-review-access.md). Private credential placement in
App Store Connect/TestFlight and Play Console is still pending, as are real review work,
physical-device instructions and owner contact/legal declarations. App Store Connect
currently redirects the inspected browser session to owner sign-in.

1. **Supply the dedicated review access in the private console fields.** Contribute and Sharing require account connection. Use the verified `apple-review` account and the password held only in ops. It needs no inbox or 2FA; it uses the normal device approval and account permissions. Current source has no simulated demo mode. Do not supply the owner's personal credentials or a ten-minute single-use pairing code as durable review access. Follow the linked reviewer instructions and verify the real on-device feature paths before submission.
2. Arrange real reviewable contribution work and document model/storage requirements and foreground Run now. If production queue is empty, say so; do not invent completed jobs. Explain optional background location and provide a test path for same-account Run recording. Full steps are in [App Review notes](store-listing.md#app-review-notes). Apple requires usable access to account-based features in its [review instructions](https://developer.apple.com/app-store/review/).
3. **Real review contact required:** use the account holder's real name and review email; review phone has been requested separately. Do not invent a phone or use the support address as proof it reaches the reviewer contact. Public support is `support@freeappstore.online`. Both App Review and external TestFlight review fields need checking.
4. Confirm legal seller, agreements, territories, trader/regional declarations and any China-mainland content/security/AI requirements if that territory is selected. Repo code cannot supply those legal facts. No regional form was submitted by this audit.
5. Accessibility support claims require feature-level testing. Current iPhone screenshots and larger-text checks are not a complete VoiceOver/accessibility certification. Apple confirms TestFlight build 55 installed on the iPhone 15 Pro; the update to build 62 and a fresh contribution upload remain unverified. Screenshot provenance remains the historical build 55 capture.

### Existing review-access arrangements checked

Metadata-only inspection on 2026-11-28 found an existing **canary account** used by production CI. The ops entry `fas/FAS_E2E_GITHUB_TOKEN` is an OAuth device-flow token consumed by `prod-smoke.yml` and `prod-platform-e2e.yml`; it is not a documented reviewer username/password or a durable native sign-in procedure. Its credential was not retrieved, used or transmitted. Reusing a CI credential for reviewers is not part of this release plan.

[Platform #540](https://github.com/freeappstore-online/platform/issues/540#issuecomment-6699371285) records the owner's earlier decision to build a dedicated, revocable reviewer sign-in for one sandbox identity in the **MCP authorization flow**. That issue remains open. The current repository search found no `REVIEWER_LOGIN_ENABLED`, `review-demo` or reviewer-sign-in implementation, and ops metadata contains no reviewer credential entry. The existing decision is useful design context, but does not establish an available native-app review login. The missing fact is whether the owner already has a separate, usable reviewer account outside these documented arrangements; otherwise a supported review-access path must be prepared before external review. No account, authentication bypass or new secret was created during this check.

Build 62 completed the Product Interaction manifest fix, existing test/archive checks, account-backed Xcode upload and internal tester availability verification. [Run 46136360135](https://github.com/freeappstore-online/platform/actions/runs/46136360135) used source `6b5e83ef89e8cc9ada296dd017f53ca4fad4f5bf`; Apple build ID is `077b5fe6-19d5-4901-ae61-ece9ae46ae94`. Its 1218-character What to Test was saved and the 0.2.0 draft build selection was updated. See [release evidence](https://github.com/freeappstore-online/platform/issues/863#issuecomment-7238215894). Nonfatal upload advisories concern SDK 27 from April 2027 and missing Sherpa framework dSYM symbols. External TestFlight review and App Store review remain separate submissions; neither is complete merely because the internal build is Testing.
