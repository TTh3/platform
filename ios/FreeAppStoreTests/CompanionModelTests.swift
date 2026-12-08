import XCTest
@testable import FreeAppStore

/// The screen model's activation path (#624), against a temporary store and the stubbed API.
@MainActor
final class CompanionModelTests: XCTestCase {
    private let secure = SecureStore(service: "online.freeappstore.companion.modeltests")
    private var directory: URL!
    private var local: LocalStore!
    private var repository: CompanionRepository!

    override func setUpWithError() throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        local = try LocalStore(directory: directory)
        try secure.clear()
        repository = CompanionRepository(local: local, secure: secure, api: FasApi(configuration: configuration))
        StubProtocol.seen = []
    }

    override func tearDownWithError() throws {
        try secure.clear()
        local.close()
        try? FileManager.default.removeItem(at: directory)
    }

    private let me: [String: Any] = ["user": ["id": "u1", "name": "Alex"], "device": ["id": "d1", "label": "iPhone"], "apps": [Any]()]

    /// Contribute names apps this phone is not connected to: a connected app's name, else the readable id.
    func testAppNameFallsBackToAReadableId() throws {
        let apps: [[String: Any]] = [["id": "ski", "name": "Ski Tracker", "purpose": "Routes", "disclosure": "D", "version": "v", "grant": ["id": "g1", "consent_at": 1]]]
        try local.saveApps(try JSONSerialization.data(withJSONObject: apps))
        try local.markExpired(userId: "u1")
        let model = CompanionModel(repository: repository)
        XCTAssertEqual(model.appName("ski"), "Ski Tracker")
        XCTAssertEqual(model.appName("books"), "Books")
        XCTAssertEqual(model.appName("word-guess"), "Word Guess")
    }

    /// An offline activation must not leave its error on screen once a background sync succeeds.
    func testAnOfflineActivationClearsOnceABackgroundSyncSucceeds() async throws {
        try secure.write(["token": "ndev_test", "userId": "u1"])
        let model = CompanionModel(repository: repository)
        StubProtocol.handler = { _ in .init(offline: true) }
        await model.catchUp()
        XCTAssertEqual(model.message, "Waiting to sync. Location stays on this phone.")
        StubProtocol.handler = { [me] _ in .init(json: me) }
        try await repository.sync() // the collector's sync, not a button
        model.refresh()
        XCTAssertEqual(model.message, "")
    }

    /// #638: after a relaunch the expired state shows, with nothing enabled, the app kept for its history, and no
    /// red sync error; a later 401 from a button is not shown as an error either.
    func testAnExpiredConnectionShowsAfterRelaunchWithoutAnError() async throws {
        let apps: [[String: Any]] = [["id": "ski", "name": "Ski", "purpose": "Routes", "disclosure": "D", "version": "v", "grant": ["id": "g1", "consent_at": 1]]]
        try local.saveApps(try JSONSerialization.data(withJSONObject: apps))
        try local.markExpired(userId: "u1")
        let model = CompanionModel(repository: repository)
        XCTAssertTrue(model.expired)
        XCTAssertFalse(model.signedIn)
        let ski = try XCTUnwrap(model.apps.first)
        XCTAssertFalse(model.enabled(ski))
        XCTAssertEqual(model.state(ski, running: false), .expired)
        await model.catchUp()
        XCTAssertEqual(model.message, "")
        XCTAssertEqual(StubProtocol.seen.count, 0, "no credential, no request")
    }

    func testTheExpiryNoteShowsOnlyInTheLastWeek() throws {
        try secure.write(["token": "ndev_test", "userId": "u1"])
        local.deviceExpiresAt = CompanionRepository.now() + 3 * 86_400_000 - 60_000
        let model = CompanionModel(repository: repository)
        XCTAssertEqual(model.expiresInDays, 3)
        local.deviceExpiresAt = CompanionRepository.now() + 30 * 86_400_000
        model.refresh()
        XCTAssertNil(model.expiresInDays)
    }

    /// A rejected pairing is reported once; the next activation shows nothing and sends nothing.
    func testARejectedPairingIsShownOnceThenCleared() async throws {
        try secure.write(["pairId": String(repeating: "a", count: 64), "verifier": String(repeating: "b", count: 64)])
        let model = CompanionModel(repository: repository)
        XCTAssertEqual(model.pairingCode, "AAAAAAAA")
        StubProtocol.handler = { _ in .init(status: 403, json: ["error": "Invalid or expired connection."]) }
        await model.catchUp()
        XCTAssertEqual(model.message, "Invalid or expired connection.")
        XCTAssertEqual(model.pairingCode, "")
        await model.catchUp()
        XCTAssertEqual(model.message, "")
        XCTAssertEqual(StubProtocol.seen.count, 1)
    }

    // MARK: Pairing by code (#845)

    func testOnlyFreeAppStorePairLinksCarryACode() {
        func code(_ link: String) -> String? { CompanionModel.pairCode(URL(string: link)!) }
        XCTAssertEqual(code("freeappstore://native/pair?code=ABCDEFGHJKMNPQRS"), "ABCDEFGHJKMNPQRS")
        XCTAssertEqual(code("freeappstore://native/pair?other=1&code=abcd-efgh"), "abcd-efgh")
        XCTAssertNil(code("freeappstore://native/pair"))
        XCTAssertNil(code("freeappstore://native/pair?code="))
        XCTAssertNil(code("freeappstore://native/connected?code=ABCD"))
        XCTAssertNil(code("freeappstore://evil/pair?code=ABCD"))
        XCTAssertNil(code("https://native/pair?code=ABCD"))
        XCTAssertNil(code("https://freeappstore.online/native/pair?code=ABCD"))
    }

    /// A link only asks; nothing is sent until the user says yes.
    func testAPairLinkAsksAndNeverPairsByItself() async throws {
        let model = CompanionModel(repository: repository)
        model.handle(URL(string: "freeappstore://native/pair?code=ABCDEFGHJKMNPQRS")!)
        XCTAssertEqual(model.linkedPairCode, "ABCDEFGHJKMNPQRS")
        XCTAssertEqual(StubProtocol.seen.count, 0)
        XCTAssertEqual(try secure.read(), [:], "the code is never stored")
    }

    func testAPairLinkWhileConnectedIsRefused() throws {
        try secure.write(["token": "ndev_test", "userId": "u1"])
        let model = CompanionModel(repository: repository)
        model.handle(URL(string: "freeappstore://native/pair?code=ABCDEFGHJKMNPQRS")!)
        XCTAssertNil(model.linkedPairCode)
        XCTAssertTrue(model.message.contains("already connected"))
    }
}
