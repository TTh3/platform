import Foundation
import SQLite3

/// Durable queue and settings in one SQLite file, ported from PAS android LocalStore.kt.
/// The file stays writable while the phone is locked (completeUntilFirstUserAuthentication) and is excluded
/// from backup. Settings share the database so `block()` and its queue rewrite are one transaction.
final class LocalStore: @unchecked Sendable {
    static let fileName = "fas-native.sqlite"
    /// Applied to the directory and the db, -wal and -shm files: writable while locked, unlike `.complete`.
    static let fileProtection = FileProtectionType.completeUntilFirstUserAuthentication
    static var defaultDirectory: URL {
        FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("fas-native", isDirectory: true)
    }

    let fileURL: URL
    /// This phone's kept attempt audio (#827): cleared with the record.
    private let attemptAudio: AttemptAudio
    private var db: OpaquePointer?
    private let lock = NSRecursiveLock()

    init(directory: URL = LocalStore.defaultDirectory, attemptAudio: AttemptAudio = AttemptAudio(dir: AttemptAudio.defaultDirectory)) throws {
        self.attemptAudio = attemptAudio
        let protection: [FileAttributeKey: Any] = [.protectionKey: Self.fileProtection]
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true, attributes: protection)
        var dir = directory
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try dir.setResourceValues(values)
        fileURL = directory.appendingPathComponent(Self.fileName)
        guard sqlite3_open_v2(fileURL.path, &db, SQLITE_OPEN_READWRITE | SQLITE_OPEN_CREATE | SQLITE_OPEN_FULLMUTEX, nil) == SQLITE_OK else {
            sqlite3_close(db); db = nil
            throw CompanionError("Could not open the location queue on this phone.")
        }
        try exec("PRAGMA journal_mode=WAL")
        try exec("PRAGMA synchronous=FULL")
        try exec("CREATE TABLE IF NOT EXISTS points(id TEXT PRIMARY KEY, at INTEGER NOT NULL, payload TEXT NOT NULL)")
        try exec("CREATE INDEX IF NOT EXISTS points_at ON points(at)")
        try exec("CREATE TABLE IF NOT EXISTS settings(key TEXT PRIMARY KEY, value TEXT NOT NULL)")
        // On-device sharing history (#621): never uploaded, same protected file as the queue.
        try exec("""
            CREATE TABLE IF NOT EXISTS share_events(id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, app_id TEXT,
              kind TEXT NOT NULL, detail TEXT NOT NULL DEFAULT '')
            """)
        try exec("CREATE INDEX IF NOT EXISTS share_events_app_at ON share_events(app_id, at)")
        try exec("""
            CREATE TABLE IF NOT EXISTS share_points(app_id TEXT NOT NULL, point_id TEXT NOT NULL, at INTEGER NOT NULL,
              lat REAL NOT NULL, lng REAL NOT NULL, accuracy REAL NOT NULL, sent_at INTEGER, PRIMARY KEY(app_id, point_id))
            """)
        try exec("CREATE INDEX IF NOT EXISTS share_points_app_at ON share_points(app_id, at)")
        // acknowledge() by point id, refresh()'s per-app last upload and pending count, expire() by age (#625).
        try exec("CREATE INDEX IF NOT EXISTS share_points_point ON share_points(point_id)")
        try exec("CREATE INDEX IF NOT EXISTS share_points_app_sent ON share_points(app_id, sent_at)")
        try exec("CREATE INDEX IF NOT EXISTS share_points_at ON share_points(at)")
        // This phone's contribution record (#733): one row per job it ever started, so none is generated twice.
        try exec("""
            CREATE TABLE IF NOT EXISTS generation_jobs(job_id TEXT PRIMARY KEY, app_id TEXT NOT NULL, job_key TEXT NOT NULL,
              at INTEGER NOT NULL, status TEXT NOT NULL, reason TEXT NOT NULL DEFAULT '')
            """)
        try exec("CREATE INDEX IF NOT EXISTS generation_jobs_at ON generation_jobs(at)")
        // Migration 1 (#820): what the Activity screen shows, added to a record kept since #733.
        if (try query("PRAGMA user_version") { sqlite3_column_int64($0, 0) }.first ?? 0) < 1 {
            try transaction {
                for column in ["input TEXT NOT NULL DEFAULT ''", "set_id TEXT NOT NULL DEFAULT ''", "duration_ms INTEGER NOT NULL DEFAULT 0",
                               "bytes INTEGER NOT NULL DEFAULT 0", "wer REAL"] {
                    try exec("ALTER TABLE generation_jobs ADD COLUMN \(column)")
                }
                try exec("PRAGMA user_version = 1")
            }
        }
        // Migration 2 (#827): the record of the job's last attempt on this phone, as JSON.
        if (try query("PRAGMA user_version") { sqlite3_column_int64($0, 0) }.first ?? 0) < 2 {
            try transaction {
                try exec("ALTER TABLE generation_jobs ADD COLUMN record TEXT")
                try exec("PRAGMA user_version = 2")
            }
        }
        // Migration 3 (#831): the upload's submission id and this phone's report on it. The `wer` column of migration 1
        // stays, unused: the server no longer measures an error rate.
        if (try query("PRAGMA user_version") { sqlite3_column_int64($0, 0) }.first ?? 0) < 3 {
            try transaction {
                for column in ["submission_id TEXT NOT NULL DEFAULT ''", "report_good INTEGER", "report_note TEXT", "reported_at INTEGER"] {
                    try exec("ALTER TABLE generation_jobs ADD COLUMN \(column)")
                }
                try exec("PRAGMA user_version = 3")
            }
        }
        try exec("CREATE TABLE IF NOT EXISTS generation_claims(job_id TEXT NOT NULL, claim_id TEXT NOT NULL, PRIMARY KEY(job_id, claim_id))")
        try exec("CREATE TABLE IF NOT EXISTS generation_attempt_history AS SELECT * FROM generation_jobs WHERE 0")
        for path in [fileURL.path, fileURL.path + "-wal", fileURL.path + "-shm"] where FileManager.default.fileExists(atPath: path) {
            try FileManager.default.setAttributes(protection, ofItemAtPath: path)
        }
    }

    deinit { close() }

    func close() {
        lock.lock(); defer { lock.unlock() }
        if db != nil { sqlite3_close(db); db = nil }
    }

    // MARK: Settings

    var paused: Bool { setting("paused").map { $0 == "1" } ?? true }
    /// Durable: a failed write throws, like Android's `check(commit())`. A change is recorded as `paused_all` /
    /// `resumed_all`, or as `stopped` with `reason` when the system forces the stop.
    func setPaused(_ value: Bool, stopped reason: String? = nil) throws {
        lock.lock(); defer { lock.unlock() }
        try transaction {
            if value != paused { try record(value ? (reason == nil ? .pausedAll : .stopped) : .resumedAll, detail: reason ?? "") }
            try setSetting("paused", value ? "1" : "0")
        }
    }
    var lastSync: Int64 {
        get { setting("lastSync").flatMap { Int64($0) } ?? 0 }
        set { try? setSetting("lastSync", String(newValue)) }
    }
    /// When the last sync was tried, and its failure text (`""` after a success). `message` stays as it is.
    var lastSyncAttempt: Int64 {
        get { setting("lastSyncAttempt").flatMap { Int64($0) } ?? 0 }
        set { try? setSetting("lastSyncAttempt", String(newValue)) }
    }
    var lastSyncError: String {
        get { setting("lastSyncError") ?? "" }
        set { try? setSetting("lastSyncError", newValue) }
    }
    var message: String {
        get { setting("message") ?? "" }
        set { try? setSetting("message", newValue) }
    }
    var userName: String {
        get { setting("userName") ?? "" }
        set { try? setSetting("userName", newValue) }
    }
    /// `{ user, device }` from the last `/native/me` (#829), "" until known.
    var profile: String {
        get { setting("profile") ?? "" }
        set { try? setSetting("profile", newValue) }
    }
    var deviceLabel: String {
        get { setting("deviceLabel") ?? "" }
        set { try? setSetting("deviceLabel", newValue) }
    }
    /// `device.expiresAt` from `GET /native/me`, 0 until known.
    var deviceExpiresAt: Int64 {
        get { setting("deviceExpiresAt").flatMap { Int64($0) } ?? 0 }
        set { try? setSetting("deviceExpiresAt", String(newValue)) }
    }

    /// The account whose device connection expired or was revoked (#638), nil while connected or never paired. It
    /// survives relaunch; only pairing or `clear()` resets it.
    var expiredUser: String? { setting("expiredUser") }
    var expired: Bool { expiredUser != nil }

    /// Records `expired` once and remembers `userId`, so pairing that account again keeps the history.
    func markExpired(userId: String, detail: String = "") throws {
        lock.lock(); defer { lock.unlock() }
        try transaction {
            if !expired { try record(.expired, detail: detail) }
            try setSetting("expiredUser", userId)
        }
    }

    func blocked() -> Set<String> { ids("blocked") }

    func block(_ appId: String) throws {
        lock.lock(); defer { lock.unlock() }
        try transaction {
            if !blocked().contains(appId) { try record(.disabled, appId: appId) }
            try saveIds("blocked", blocked().union([appId]))
            // A disabled app is not "paused": re-enabling it starts sharing.
            try saveIds("pausedApps", pausedApps().subtracting([appId]))
            // Never shared, and now never will be.
            try exec("DELETE FROM share_points WHERE app_id = ? AND sent_at IS NULL", [appId])
            // Discard only this recipient. Other enabled apps retain their own queued copy.
            guard let revoked = apps().first(where: { $0.id == appId })?.grantId else { return }
            for p in try pending(limit: LocationPolicy.MAX_QUEUE) where p.grants.contains(revoked) {
                let keep = p.with(grants: p.grants.filter { $0 != revoked })
                if keep.grants.isEmpty { try exec("DELETE FROM points WHERE id = ?", [p.id]) }
                else { try exec("UPDATE points SET payload = ? WHERE id = ?", [try json(keep), p.id]) }
            }
        }
    }

    func unblock(_ appId: String) throws {
        lock.lock(); defer { lock.unlock() }
        try saveIds("blocked", blocked().subtracting([appId]))
    }

    /// Apps the user paused on this phone. A local recipient filter only: the grant, consent and platform
    /// copy are untouched, and resuming needs no new disclosure.
    func pausedApps() -> Set<String> { ids("pausedApps") }

    /// Never rewrites the queue: points recorded before the pause were authorized when taken and still upload.
    func pause(_ appId: String) throws {
        lock.lock(); defer { lock.unlock() }
        guard !pausedApps().contains(appId) else { return }
        try transaction {
            try record(.paused, appId: appId)
            try saveIds("pausedApps", pausedApps().union([appId]))
        }
    }

    func resume(_ appId: String) throws {
        lock.lock(); defer { lock.unlock() }
        guard pausedApps().contains(appId) else { return }
        try transaction {
            try record(.resumed, appId: appId)
            try saveIds("pausedApps", pausedApps().subtracting([appId]))
        }
    }

    /// Apps that must not receive new fixes: revoked, or paused by the user.
    func excluded() -> Set<String> { blocked().union(pausedApps()) }

    func apps() -> [ConnectedApp] {
        guard let raw = setting("apps")?.data(using: .utf8) else { return [] }
        return (try? JSONDecoder().decode([ConnectedApp].self, from: raw)) ?? []
    }

    /// One app's grant from `PUT …/location`, in the stored `/native/me` shape, ahead of the next `/native/me` (#660).
    func saveGrant(_ appId: String, _ grant: [String: Any]) throws {
        let raw = setting("apps")?.data(using: .utf8) ?? Data("[]".utf8)
        var apps = (try JSONSerialization.jsonObject(with: raw) as? [[String: Any]]) ?? []
        for i in apps.indices where apps[i]["id"] as? String == appId { apps[i]["grant"] = grant }
        try saveApps(try JSONSerialization.data(withJSONObject: apps))
    }

    /// The `apps` array of `GET /native/me`, stored as received. A held grant that the server dropped or
    /// replaced (publisher change, disclosure revision, app-account deletion) is recorded as `grant_lost`.
    func saveApps(_ json: Data) throws {
        lock.lock(); defer { lock.unlock() }
        let incoming = (try? JSONDecoder().decode([ConnectedApp].self, from: json)) ?? []
        try transaction {
            let blocked = blocked()
            let previous = apps()
            for old in previous where old.grantId != nil && !blocked.contains(old.id) {
                let grant = incoming.first(where: { $0.id == old.id })?.grantId
                if grant != old.grantId { try record(.grantLost, appId: old.id, detail: grant == nil ? "revoked" : "replaced") }
            }
            // A grant back after `grant_lost`, for example after re-consent on another path.
            for new in incoming where new.grantId != nil && !blocked.contains(new.id) && previous.first(where: { $0.id == new.id })?.grantId == nil {
                let last = try query("""
                    SELECT kind FROM share_events WHERE app_id = ? AND kind IN ('enabled', 'disabled', 'grant_lost', 'grant_restored')
                    ORDER BY at DESC, id DESC LIMIT 1
                    """, [new.id]) { String(cString: sqlite3_column_text($0, 0)) }.first
                if last == ShareEvent.Kind.grantLost.rawValue { try record(.grantRestored, appId: new.id) }
            }
            try setSetting("apps", String(decoding: json, as: UTF8.self))
        }
    }

    // MARK: Queue

    func enqueue(_ point: TrackPoint) throws {
        lock.lock(); defer { lock.unlock() }
        let apps = apps()
        let allowed = Set(LocationPolicy.recipients(apps, blocked: excluded(), at: point.at))
        let retained = point.with(grants: point.grants.filter { allowed.contains($0) })
        if paused || retained.grants.isEmpty { return }
        guard try count() < LocationPolicy.MAX_QUEUE else {
            try? record(.queueFull)
            throw QueueFullError()
        }
        try transaction {
            try exec("INSERT INTO points(id, at, payload) VALUES (?, ?, ?)", [retained.id, retained.at, try json(retained)])
            // History is keyed by app id: grant ids change with every new consent.
            for app in apps where app.grantId.map(retained.grants.contains) == true {
                try exec("INSERT OR IGNORE INTO share_points(app_id, point_id, at, lat, lng, accuracy) VALUES (?, ?, ?, ?, ?, ?)",
                         [app.id, retained.id, retained.at, retained.lat, retained.lng, retained.accuracy])
            }
        }
    }

    func pending(limit: Int = 100) throws -> [TrackPoint] {
        try query("SELECT payload FROM points ORDER BY at, id LIMIT ?", [Int64(limit)]) { row in
            try JSONDecoder().decode(TrackPoint.self, from: Data(String(cString: sqlite3_column_text(row, 0)).utf8))
        }
    }

    /// `sent_at` means the server acknowledged it, which includes points it discarded for a revoked recipient.
    func acknowledge(_ ids: [String], now: Int64 = CompanionRepository.now()) throws {
        lock.lock(); defer { lock.unlock() }
        try transaction {
            for id in ids {
                try exec("DELETE FROM points WHERE id = ?", [id])
                try exec("UPDATE share_points SET sent_at = ? WHERE point_id = ? AND sent_at IS NULL", [now, id])
            }
        }
    }

    func expire(now: Int64) throws {
        lock.lock(); defer { lock.unlock() }
        let cutoff = now - LocationPolicy.HISTORY_MS
        try transaction {
            try exec("DELETE FROM points WHERE at < ?", [now - LocationPolicy.RETENTION_MS])
            try exec("DELETE FROM share_points WHERE sent_at IS NULL AND at < ?", [now - LocationPolicy.RETENTION_MS]) // its queue copy just expired
            try exec("DELETE FROM share_points WHERE at < ?", [cutoff])
            try exec("DELETE FROM share_points WHERE rowid IN (SELECT rowid FROM share_points ORDER BY at DESC LIMIT -1 OFFSET ?)",
                     [Int64(LocationPolicy.HISTORY_MAX_POINTS)])
            // Keep the newest event of each (app, kind) before the cutoff, so state at the window start is known.
            try exec("""
                DELETE FROM share_events WHERE at < ? AND id NOT IN
                  (SELECT MAX(id) FROM share_events WHERE at < ? GROUP BY app_id, kind)
                """, [cutoff, cutoff])
        }
    }

    func count() throws -> Int { try query("SELECT COUNT(*) FROM points") { Int(sqlite3_column_int64($0, 0)) }.first ?? 0 }

    /// Disconnect, or pairing a different account: everything.
    func clear() throws {
        lock.lock(); defer { lock.unlock() }
        try transaction {
            try clearConnection()
            try exec("DELETE FROM share_events")
            try exec("DELETE FROM share_points")
            try exec("DELETE FROM generation_jobs")
            try exec("DELETE FROM generation_claims")
            try exec("DELETE FROM generation_attempt_history")
        }
        attemptAudio.clear()
    }

    /// Pairing the same account after an expiry (#638): the queue and the settings, which hold the old device's
    /// grants, go; the sharing history and activity log stay. Queued points were tagged with grants the new device
    /// will never hold, so they can never upload.
    func clearForReconnect() throws {
        lock.lock(); defer { lock.unlock() }
        try transaction { try clearConnection() }
    }

    private func clearConnection() throws {
        try exec("DELETE FROM points")
        try exec("DELETE FROM share_points WHERE sent_at IS NULL") // never shared, and now never will be
        try exec("DELETE FROM settings")
    }

    // MARK: Sharing history (#621)

    /// `detail` is cut to 120 characters: a short code or the server's `error` text, never a body or coordinates.
    func record(_ kind: ShareEvent.Kind, appId: String? = nil, detail: String = "", at: Int64 = CompanionRepository.now()) throws {
        try exec("INSERT INTO share_events(at, app_id, kind, detail) VALUES (?, ?, ?, ?)", [at, appId ?? NSNull(), kind.rawValue, String(detail.prefix(120))])
    }

    /// Records `sync_failed` once per run of identical failures (an offline walk retries about every 15 s).
    /// Returns whether it was recorded, so related events are de-duplicated the same way.
    @discardableResult
    func syncFailed(_ detail: String) throws -> Bool {
        lock.lock(); defer { lock.unlock() }
        let failures = setting("syncFailures").flatMap { Int($0) } ?? 0
        let new = failures == 0 || setting("lastSyncFailure") != String(detail.prefix(120))
        try transaction {
            if new { try record(.syncFailed, detail: detail) }
            try setSetting("syncFailures", String(failures + 1))
            try setSetting("lastSyncFailure", String(detail.prefix(120)))
        }
        return new
    }

    /// Ends a failure run with `sync_recovered`.
    func syncSucceeded() throws {
        lock.lock(); defer { lock.unlock() }
        let failures = setting("syncFailures").flatMap { Int($0) } ?? 0
        guard failures > 0 else { return }
        try transaction {
            try record(.syncRecovered, detail: "after \(failures) attempt\(failures == 1 ? "" : "s")")
            try setSetting("syncFailures", "0")
            try setSetting("lastSyncFailure", "")
        }
    }

    /// Oldest first. Kinds this build does not know are skipped.
    func events() throws -> [ShareEvent] {
        try query("SELECT id, at, app_id, kind, detail FROM share_events ORDER BY at, id") { row -> ShareEvent? in
            guard let kind = ShareEvent.Kind(rawValue: String(cString: sqlite3_column_text(row, 3))) else { return nil }
            let appId = sqlite3_column_type(row, 2) == SQLITE_NULL ? nil : String(cString: sqlite3_column_text(row, 2))
            return ShareEvent(id: sqlite3_column_int64(row, 0), at: sqlite3_column_int64(row, 1), appId: appId, kind: kind,
                              detail: String(cString: sqlite3_column_text(row, 4)))
        }.compactMap { $0 }
    }

    /// When the server last acknowledged a point for this app, or nil.
    func lastUpload(_ appId: String) throws -> Int64? {
        try query("SELECT MAX(sent_at) FROM share_points WHERE app_id = ?", [appId]) { row in
            sqlite3_column_type(row, 0) == SQLITE_NULL ? nil : sqlite3_column_int64(row, 0)
        }.first ?? nil
    }

    /// This app's points still waiting to upload.
    func pendingCount(_ appId: String) throws -> Int {
        try query("SELECT COUNT(*) FROM share_points WHERE app_id = ? AND sent_at IS NULL", [appId]) { Int(sqlite3_column_int64($0, 0)) }.first ?? 0
    }

    /// This app's shared points in `[from, to]`, oldest first.
    func track(appId: String, from: Int64, to: Int64) throws -> [TrackSample] {
        try query("SELECT at, lat, lng, accuracy, sent_at FROM share_points WHERE app_id = ? AND at BETWEEN ? AND ? ORDER BY at", [appId, from, to]) { row in
            TrackSample(at: sqlite3_column_int64(row, 0), lat: sqlite3_column_double(row, 1), lng: sqlite3_column_double(row, 2),
                        accuracy: sqlite3_column_double(row, 3), sentAt: sqlite3_column_type(row, 4) == SQLITE_NULL ? nil : sqlite3_column_int64(row, 4))
        }
    }

    /// Deletes the history, keeps the queue (pending uploads still go), and re-seeds the current state at `now`.
    /// `history_cleared` comes first: it ends open sessions, and the seeded `enabled` rows then start new ones.
    func clearHistory(now: Int64 = CompanionRepository.now()) throws {
        lock.lock(); defer { lock.unlock() }
        try transaction {
            try exec("DELETE FROM share_events")
            try exec("DELETE FROM share_points")
            try record(.historyCleared, at: now)
            try seed(now: now, consentTime: false, detail: "")
        }
    }

    /// Upgrade path: a phone with grants but no history gets sessions that start at each grant's consent time.
    func seedIfEmpty(now: Int64 = CompanionRepository.now()) throws {
        lock.lock(); defer { lock.unlock() }
        guard try query("SELECT COUNT(*) FROM share_events") { sqlite3_column_int64($0, 0) }.first == 0 else { return }
        try transaction { try seed(now: now, consentTime: true, detail: "seeded") }
    }

    private func seed(now: Int64, consentTime: Bool, detail: String) throws {
        guard !expired else { return } // the expired device's grants share nothing
        let blocked = blocked(), paused = pausedApps()
        for app in apps() where app.grantId != nil && !blocked.contains(app.id) {
            try record(.enabled, appId: app.id, detail: detail, at: consentTime ? min(app.consentAt, now) : now)
        }
        for app in apps() where app.grantId != nil && !blocked.contains(app.id) && paused.contains(app.id) {
            try record(.paused, appId: app.id, detail: detail, at: now)
        }
        if self.paused { try record(.pausedAll, detail: detail, at: now) }
    }

    // MARK: Contribute (#733)

    /// Apps this phone contributes to. A setting, so Disconnect clears it.
    func contributeApps() -> Set<String> { ids("contributeApps") }

    func setContributing(_ appId: String, _ on: Bool) throws {
        lock.lock(); defer { lock.unlock() }
        try saveIds("contributeApps", on ? contributeApps().union([appId]) : contributeApps().subtracting([appId]))
    }

    /// The voice packages (`VoicePackage.key`) the user asked for; a contribute run downloads them. Before there were
    /// several, the only one was Kokoro v1.0, a `modelWanted` of "1".
    func wantedModels() -> Set<String> {
        if setting("wantedModels") == nil, setting("modelWanted") == "1" { return [VoicePackage.standard.key] }
        return ids("wantedModels")
    }

    func setModelWanted(_ key: String, _ on: Bool) {
        lock.lock(); defer { lock.unlock() }
        let wanted = wantedModels()
        try? saveIds("wantedModels", on ? wanted.union([key]) : wanted.subtracting([key]))
    }

    /// The mode and conditions (#830). Before they existed the only one was `chargingOnly` (#820), which carries over.
    var contributePrefs: ContributePrefs {
        get {
            if let raw = setting("contributePrefs"), let prefs = try? JSONDecoder().decode(ContributePrefs.self, from: Data(raw.utf8)) { return prefs }
            var prefs = ContributePrefs()
            prefs.chargingOnly = setting("chargingOnly") != "0"
            return prefs
        }
        set { try? setSetting("contributePrefs", String(decoding: (try? JSONEncoder().encode(newValue)) ?? Data(), as: UTF8.self)) }
    }

    /// Mobile data Contribute used this month (#830): the model download and uploads, counted on this phone. A new month
    /// starts again from 0.
    func cellularBytes(month: String) -> Int64 {
        setting("cellularMonth") == month ? Int64(setting("cellularBytes") ?? "") ?? 0 : 0
    }

    func addCellular(_ bytes: Int64, month: String) {
        lock.lock(); defer { lock.unlock() }
        let used = cellularBytes(month: month)
        try? setSetting("cellularMonth", month)
        try? setSetting("cellularBytes", String(used + max(bytes, 0)))
    }

    /// The overnight summary (#844): it covers work since `summaryFrom`, and is due at `summaryAt` (ms epoch, 0 for none).
    var summaryFrom: Int64 {
        get { Int64(setting("summaryFrom") ?? "") ?? 0 }
        set { try? setSetting("summaryFrom", String(newValue)) }
    }
    var summaryAt: Int64 {
        get { Int64(setting("summaryAt") ?? "") ?? 0 }
        set { try? setSetting("summaryAt", String(newValue)) }
    }

    /// Newest first; only `jobId`'s row when given, only rows since `since` when given.
    func contributions(limit: Int = 30, jobId: String? = nil, since: Int64 = 0) throws -> [Contribution] {
        try query("""
            SELECT job_id, app_id, job_key, at, status, reason, input, set_id, duration_ms, bytes, record, submission_id,
              report_good, report_note, reported_at FROM generation_jobs
            WHERE (?1 IS NULL OR job_id = ?1) AND at >= ?3 ORDER BY at DESC LIMIT ?2
            """, [jobId ?? NSNull(), Int64(limit), since]) { row in
            Contribution(jobId: String(cString: sqlite3_column_text(row, 0)), appId: String(cString: sqlite3_column_text(row, 1)),
                         key: String(cString: sqlite3_column_text(row, 2)), at: sqlite3_column_int64(row, 3),
                         status: String(cString: sqlite3_column_text(row, 4)), reason: String(cString: sqlite3_column_text(row, 5)),
                         input: String(cString: sqlite3_column_text(row, 6)), setId: String(cString: sqlite3_column_text(row, 7)),
                         durationMs: sqlite3_column_int64(row, 8), bytes: sqlite3_column_int64(row, 9),
                         record: sqlite3_column_type(row, 10) == SQLITE_NULL ? nil : AttemptRecord.decode(String(cString: sqlite3_column_text(row, 10))),
                         submissionId: String(cString: sqlite3_column_text(row, 11)),
                         report: sqlite3_column_type(row, 12) == SQLITE_NULL ? nil
                            : SubmissionReport(good: sqlite3_column_int64(row, 12) != 0,
                                               note: sqlite3_column_type(row, 13) == SQLITE_NULL ? nil : String(cString: sqlite3_column_text(row, 13)),
                                               at: sqlite3_column_int64(row, 14)))
        }
    }

    /// Closes every job left `generating` as not done, `skipped` with reason `interrupted` (#835). Called when the app
    /// starts and when a run starts or ends, when no run is live: such a row was left by a crash, a kill or a thrown error.
    func closeInterrupted() throws {
        try exec("UPDATE generation_jobs SET status = 'skipped', reason = 'interrupted' WHERE status = 'generating'")
    }

    /// How many jobs since `from` are in each status.
    func contributionCounts(since from: Int64) throws -> [String: Int] {
        Dictionary(uniqueKeysWithValues: try query("SELECT status, COUNT(*) FROM generation_jobs WHERE at >= ? GROUP BY status", [from]) {
            (String(cString: sqlite3_column_text($0, 0)), Int(sqlite3_column_int64($0, 1)))
        })
    }

    /// Every app this phone has a job of, opted in or not.
    func contributionApps() throws -> Set<String> {
        Set(try query("SELECT DISTINCT app_id FROM generation_jobs") { String(cString: sqlite3_column_text($0, 0)) })
    }

    /// Jobs this phone generated for the app since `from`, uploaded or on their way.
    func contributedSince(_ appId: String, from: Int64) throws -> Int {
        try query("SELECT COUNT(*) FROM generation_jobs WHERE app_id = ? AND at >= ? AND status NOT IN ('generating', 'skipped', 'failed')", [appId, from]) {
            Int(sqlite3_column_int64($0, 0))
        }.first ?? 0
    }

    // MARK: SQLite

    private func setting(_ key: String) -> String? {
        (try? query("SELECT value FROM settings WHERE key = ?", [key]) { String(cString: sqlite3_column_text($0, 0)) })?.first
    }
    func setSetting(_ key: String, _ value: String) throws {
        try exec("INSERT INTO settings(key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", [key, value])
    }
    /// A set of app ids, stored as a sorted JSON array.
    private func ids(_ key: String) -> Set<String> {
        guard let raw = setting(key)?.data(using: .utf8), let ids = try? JSONDecoder().decode([String].self, from: raw) else { return [] }
        return Set(ids)
    }
    private func saveIds(_ key: String, _ ids: Set<String>) throws {
        try setSetting(key, String(decoding: try JSONEncoder().encode(ids.sorted()), as: UTF8.self))
    }
    private func json(_ point: TrackPoint) throws -> String { String(decoding: try JSONEncoder().encode(point), as: UTF8.self) }

    private func transaction(_ body: () throws -> Void) throws {
        try exec("BEGIN IMMEDIATE")
        do { try body(); try exec("COMMIT") } catch { try? exec("ROLLBACK"); throw error }
    }

    private func exec(_ sql: String, _ args: [Any] = []) throws {
        _ = try query(sql, args) { _ in () }
    }

    private func query<T>(_ sql: String, _ args: [Any] = [], row: (OpaquePointer) throws -> T) throws -> [T] {
        lock.lock(); defer { lock.unlock() }
        var statement: OpaquePointer?
        guard sqlite3_prepare_v2(db, sql, -1, &statement, nil) == SQLITE_OK, let statement else { throw storageError() }
        defer { sqlite3_finalize(statement) }
        let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)
        for (i, arg) in args.enumerated() {
            let index = Int32(i + 1)
            let rc: Int32
            switch arg {
            case let value as Int64: rc = sqlite3_bind_int64(statement, index, value)
            case let value as String: rc = sqlite3_bind_text(statement, index, value, -1, transient)
            case let value as Double: rc = sqlite3_bind_double(statement, index, value)
            case is NSNull: rc = sqlite3_bind_null(statement, index)
            default: preconditionFailure("Unsupported SQLite binding")
            }
            guard rc == SQLITE_OK else { throw storageError() }
        }
        var rows: [T] = []
        while true {
            switch sqlite3_step(statement) {
            case SQLITE_ROW: rows.append(try row(statement))
            case SQLITE_DONE: return rows
            default: throw storageError()
            }
        }
    }

    /// Never includes SQL arguments, which can hold coordinates.
    private func storageError() -> CompanionError {
        CompanionError("Could not save location on this phone (SQLite \(sqlite3_extended_errcode(db))).")
    }
}

extension LocalStore: ContributionLog {
    /// A job this phone stopped part-way (#841) is not handled: the server gives it back only after such an interruption.
    func handled(_ jobId: String) -> Bool {
        guard let row = try? contributions(limit: 1, jobId: jobId).first else { return false }
        return !GenerationPolicy.retryable(row)
    }

    func beginAttempt(_ jobId: String, claimId: String) throws -> Bool {
        lock.lock(); defer { lock.unlock() }
        var started = false
        try transaction {
            let duplicate = try query("SELECT 1 FROM generation_claims WHERE job_id = ? AND claim_id = ?", [jobId, claimId]) { _ in true }.first ?? false
            if duplicate { return }
            try exec("INSERT INTO generation_attempt_history SELECT * FROM generation_jobs WHERE job_id = ?", [jobId])
            try exec("INSERT OR REPLACE INTO generation_claims(job_id, claim_id) VALUES (?, ?)", [jobId, claimId])
            started = true
        }
        return started
    }

    func record(_ contribution: Contribution) throws {
        try exec("""
            INSERT OR REPLACE INTO generation_jobs(job_id, app_id, job_key, at, status, reason, input, set_id, duration_ms, bytes, record,
              submission_id, report_good, report_note, reported_at)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
            """, [contribution.jobId, contribution.appId, String(contribution.key.prefix(200)), contribution.at, contribution.status,
                  String(contribution.reason.prefix(120)), contribution.input, contribution.setId, contribution.durationMs, contribution.bytes,
                  contribution.record?.json ?? NSNull(), contribution.submissionId, contribution.report.map { Int64($0.good ? 1 : 0) } ?? NSNull(),
                  contribution.report?.note ?? NSNull(), contribution.report?.at ?? NSNull()])
    }

    /// This phone's report on the job's upload (#831), kept with its row so it shows offline.
    func saveReport(_ jobId: String, _ report: SubmissionReport) throws {
        try exec("UPDATE generation_jobs SET report_good = ?, report_note = ?, reported_at = ? WHERE job_id = ?",
                 [Int64(report.good ? 1 : 0), report.note ?? NSNull(), report.at, jobId])
    }

    func saveAttempt(_ jobId: String, _ record: AttemptRecord) throws {
        try exec("UPDATE generation_jobs SET record = ? WHERE job_id = ?", [record.json, jobId])
    }

    func updateStatus(_ jobId: String, status: String, reason: String, submissionId: String?, durationMs: Int64?, input: String?,
                      report: SubmissionReport?) throws {
        try exec("""
            UPDATE generation_jobs SET status = ?, reason = ?, submission_id = COALESCE(?, submission_id), duration_ms = COALESCE(?, duration_ms),
              input = CASE WHEN input = '' THEN COALESCE(?, '') ELSE input END WHERE job_id = ?
            """, [status, String(reason.prefix(120)), submissionId ?? NSNull(), durationMs ?? NSNull(), input ?? NSNull(), jobId])
        if let report { try saveReport(jobId, report) }
    }
}
