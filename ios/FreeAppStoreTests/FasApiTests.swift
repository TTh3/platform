import XCTest
@testable import FreeAppStore

/// Serves canned responses so FasApi and CompanionRepository run against no network.
final class StubProtocol: URLProtocol {
    struct Stub { var status = 200; var json: Any = [String: Any](); var redirect: URL?; var offline = false; var headers: [String: String] = [:] }
    nonisolated(unsafe) static var handler: (URLRequest) -> Stub = { _ in Stub() }
    nonisolated(unsafe) static var seen: [URLRequest] = []

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func stopLoading() {}
    override func startLoading() {
        Self.seen.append(request)
        let stub = Self.handler(request)
        if stub.offline { client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet)); return }
        let headers = stub.headers.merging(stub.redirect.map { ["Location": $0.absoluteString] } ?? [:]) { $1 }
        let response = HTTPURLResponse(url: request.url!, statusCode: stub.status, httpVersion: "HTTP/1.1", headerFields: headers)!
        if let target = stub.redirect { client?.urlProtocol(self, wasRedirectedTo: URLRequest(url: target), redirectResponse: response) }
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: try! JSONSerialization.data(withJSONObject: stub.json))
        client?.urlProtocolDidFinishLoading(self)
    }
}

final class FasApiTests: XCTestCase {
    private let secure = SecureStore(service: "online.freeappstore.companion.apitests")
    private var directory: URL!
    private var local: LocalStore!
    private var api: FasApi!
    private let me: [String: Any] = [
        "user": ["id": "u1", "name": "Alex"], "device": ["id": "d1", "label": "iPhone (iOS 18.0)", "expiresAt": 1],
        "apps": [["id": "ski", "name": "Ski", "capability": "location.background", "version": "v", "purpose": "Routes",
                  "disclosure": "Disclosure", "grant": ["id": "g1", "app_id": "ski", "consent_at": 1, "contract_version": "v", "publisher_id": "p"]]],
    ]

    override func setUpWithError() throws {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [StubProtocol.self]
        api = FasApi(configuration: configuration)
        StubProtocol.seen = []
        directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString, isDirectory: true)
        local = try LocalStore(directory: directory)
        try secure.clear()
    }

    override func tearDownWithError() throws {
        try secure.clear()
        local.close()
        try? FileManager.default.removeItem(at: directory)
    }

    /// Signed in, one granted app, collection on, two queued points.
    private func connected() async throws -> CompanionRepository {
        try secure.write(["token": "ndev_test", "userId": "u1"])
        try local.saveApps(try JSONSerialization.data(withJSONObject: me["apps"]!))
        try local.setPaused(false)
        let now = CompanionRepository.now() // sync expires anything older than 7 days first
        try local.enqueue(TrackPoint(id: "a", at: now - 1_000, lat: 1, lng: 2, accuracy: 5, grants: ["g1"]))
        try local.enqueue(TrackPoint(id: "b", at: now, lat: 1, lng: 2, accuracy: 5, grants: ["g1"]))
        return CompanionRepository(local: local, secure: secure, api: api)
    }

    private func respond(me meStatus: Int = 200, locations: StubProtocol.Stub) {
        StubProtocol.handler = { [me] request in
            switch request.url!.path {
            case "/v1/native/me": return meStatus == 200 ? .init(json: me) : .init(status: meStatus, json: ["error": "Device connection expired or was disconnected."])
            case "/v1/native/locations": return locations
            default: return .init(status: 404)
            }
        }
    }

    func testOnlyNativePathsOnTheFixedOriginAreAllowed() {
        XCTAssertEqual(FasApi.endpoint("/native/me")?.absoluteString, "https://api.freeappstore.online/v1/native/me")
        XCTAssertNil(FasApi.endpoint("/apps/ski/native/locations"))
        XCTAssertNil(FasApi.endpoint("/auth/session"))
        XCTAssertNil(FasApi.endpoint("native/me"))
    }

    func testRedirectIsRefused() async throws {
        StubProtocol.handler = { _ in .init(status: 302, redirect: URL(string: "https://attacker.example/steal")!) }
        do {
            _ = try await api.request("GET", "/native/me", token: "ndev_test")
            XCTFail("A redirect must not succeed")
        } catch let failure as ApiFailure {
            XCTAssertEqual(failure.status, 302)
        }
        XCTAssertEqual(StubProtocol.seen.map { $0.url!.host }, ["api.freeappstore.online"])
    }

    func testPendingCompleteLeavesPairingPending() async throws {
        try secure.write(["pairId": String(repeating: "a", count: 64), "verifier": String(repeating: "b", count: 64)])
        StubProtocol.handler = { _ in .init(status: 202, json: ["pending": true]) }
        let repository = CompanionRepository(local: local, secure: secure, api: api)
        let finished = try await repository.finishSignIn()
        XCTAssertFalse(finished)
        XCTAssertNil(repository.token())
        XCTAssertEqual(repository.pairingCode(), "AAAAAAAA")
        XCTAssertEqual(StubProtocol.seen.map(\.url!.path), ["/v1/native/auth/complete"])
    }

    /// #623: a proof the server rejected is forgotten, so the next activation neither re-requests nor shows a stale code.
    func testRejectedPairingProofIsCleared() async throws {
        for status in [403, 409] {
            try secure.write(["pairId": String(repeating: "a", count: 64), "verifier": String(repeating: "b", count: 64)])
            StubProtocol.seen = []
            StubProtocol.handler = { _ in .init(status: status, json: ["error": "Invalid or expired connection."]) }
            let repository = CompanionRepository(local: local, secure: secure, api: api)
            do { _ = try await repository.finishSignIn(); XCTFail("\(status) must fail") } catch let failure as ApiFailure { XCTAssertEqual(failure.status, status) }
            XCTAssertEqual(try secure.read(), [:])
            XCTAssertEqual(repository.pairingCode(), "")
            let finished = try await repository.finishSignIn()
            XCTAssertFalse(finished)
            XCTAssertEqual(StubProtocol.seen.count, 1, "no second request")
        }
    }

    /// A network failure or a server error keeps the proof: the pairing may still complete.
    func testTransientCompleteFailureKeepsThePairingProof() async throws {
        try secure.write(["pairId": String(repeating: "a", count: 64), "verifier": String(repeating: "b", count: 64)])
        let repository = CompanionRepository(local: local, secure: secure, api: api)
        for stub in [StubProtocol.Stub(offline: true), StubProtocol.Stub(status: 503), StubProtocol.Stub(status: 429)] {
            StubProtocol.handler = { _ in stub }
            do { _ = try await repository.finishSignIn(); XCTFail("must fail") } catch {}
            XCTAssertEqual(repository.pairingCode(), "AAAAAAAA")
        }
    }

    /// #659: the exchange is single use, so a failed `/native/me` right after it keeps the credential, and the next
    /// try finishes without exchanging again (which would be a 409).
    func testCredentialSurvivesAFailedMeAfterTheExchange() async throws {
        try secure.write(["pairId": String(repeating: "a", count: 64), "verifier": String(repeating: "b", count: 64)])
        let repository = CompanionRepository(local: local, secure: secure, api: api)
        StubProtocol.handler = { request in
            request.url!.path == "/v1/native/auth/complete" ? .init(json: ["token": "ndev_new", "deviceId": "d1"]) : .init(offline: true)
        }
        do { _ = try await repository.finishSignIn(); XCTFail("must fail offline") } catch {}
        XCTAssertNil(repository.token())
        XCTAssertEqual(repository.pairingCode(), "AAAAAAAA")
        StubProtocol.handler = { [me] request in
            request.url!.path == "/v1/native/auth/complete" ? .init(status: 409, json: ["error": "Connection already used. Start again."]) : .init(json: me)
        }
        let finished = try await repository.finishSignIn()
        XCTAssertTrue(finished)
        XCTAssertEqual(repository.token(), "ndev_new")
        XCTAssertEqual(try secure.read(), ["token": "ndev_new", "userId": "u1"])
        XCTAssertEqual(StubProtocol.seen.map(\.url!.path), ["/v1/native/auth/complete", "/v1/native/me", "/v1/native/me"])
        XCTAssertEqual(StubProtocol.seen.last?.value(forHTTPHeaderField: "Authorization"), "Bearer ndev_new")
    }

    /// #660: re-enabling an app that is still turning off keeps the new grant when `/native/me` fails after the PUT.
    func testReEnablingWhileTurningOffSurvivesAFailedMe() async throws {
        let repository = try await connected()
        try local.block("ski")
        StubProtocol.handler = { request in
            switch request.httpMethod! {
            case "PUT": return .init(json: ["grant": ["id": "g2", "app_id": "ski", "consent_at": 2, "contract_version": "v", "publisher_id": "p"]])
            case "DELETE": return .init(json: ["revoked": true])
            default: return .init(offline: true)
            }
        }
        try await repository.enable(local.apps()[0])
        XCTAssertEqual(StubProtocol.seen.map { "\($0.httpMethod!) \($0.url!.path)" },
                       ["DELETE /v1/native/apps/ski/location", "PUT /v1/native/apps/ski/location", "GET /v1/native/me"])
        XCTAssertEqual(local.blocked(), [])
        XCTAssertEqual(local.apps().first?.grantId, "g2")
        XCTAssertFalse(try local.events().contains { $0.kind == .grantLost })
        XCTAssertEqual(try local.events().last?.kind, .enabled)
    }

    func testFullAcknowledgementEmptiesTheQueue() async throws {
        let repository = try await connected()
        respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
        try await repository.sync()
        XCTAssertEqual(StubProtocol.seen.map(\.url!.path), ["/v1/native/me", "/v1/native/locations"])
        XCTAssertEqual(try local.count(), 0)
        XCTAssertGreaterThan(local.lastSync, 0)
        XCTAssertEqual(local.userName, "Alex")
        XCTAssertEqual(local.deviceLabel, "iPhone (iOS 18.0)")
        XCTAssertEqual(Profile(json: local.profile)?.name, "Alex") // #829
        XCTAssertEqual(Profile(json: local.profile)?.deviceLabel, "iPhone (iOS 18.0)")
    }

    func testAckMismatchKeepsTheQueueAndSetsTheMessage() async throws {
        let repository = try await connected()
        respond(locations: .init(json: ["acknowledged": ["a"]]))
        do {
            try await repository.sync()
            XCTFail("A partial acknowledgement must fail the sync")
        } catch {
            XCTAssertEqual(error.localizedDescription, "Upload was not fully acknowledged. Device copy retained.")
        }
        XCTAssertEqual(try local.count(), 2)
        XCTAssertEqual(local.message, "Waiting to sync. Location stays on this phone.")
        XCTAssertEqual(local.lastSync, 0)
    }

    // MARK: Connection expired (#638)

    private func assertExpired(_ repository: CompanionRepository, file: StaticString = #filePath, line: UInt = #line) throws {
        XCTAssertTrue(local.expired, file: file, line: line)
        XCTAssertEqual(local.expiredUser, "u1", file: file, line: line)
        XCTAssertNil(repository.token(), "the credential is dropped, so collection stops", file: file, line: line)
        XCTAssertEqual(try secure.read(), [:], file: file, line: line)
        XCTAssertEqual(local.message, "", "the expired card says it, not a sync error", file: file, line: line)
    }

    func testUnauthorizedMeExpiresTheConnectionAndKeepsEverything() async throws {
        let repository = try await connected()
        respond(me: 401, locations: .init())
        do { try await repository.sync(); XCTFail("401 must fail the sync") } catch let failure as ApiFailure { XCTAssertEqual(failure.status, 401) }
        try assertExpired(repository)
        XCTAssertEqual(try local.count(), 2, "kept until Reconnect")
        XCTAssertEqual(local.apps().map(\.id), ["ski"], "kept so the history still shows the app")
        XCTAssertEqual(try logged([.expired, .syncFailed, .stopped]), ["expired:"])
        // Nothing more is sent: there is no credential.
        StubProtocol.seen = []
        try await repository.sync()
        XCTAssertEqual(StubProtocol.seen.count, 0)
    }

    /// #946: the account is deleted with the device credential, then the phone forgets everything.
    func testDeleteAccountCallsTheServerThenClearsThePhone() async throws {
        let repository = try await connected()
        StubProtocol.handler = { _ in .init(json: ["ok": true]) }
        try await repository.deleteAccount()
        let request = try XCTUnwrap(StubProtocol.seen.last)
        XCTAssertEqual(request.httpMethod, "DELETE")
        XCTAssertEqual(request.url?.path, "/v1/native/me")
        XCTAssertEqual(request.value(forHTTPHeaderField: "Authorization"), "Bearer ndev_test")
        XCTAssertNil(repository.token())
        XCTAssertEqual(try local.count(), 0)
        XCTAssertEqual(local.apps(), [])
    }

    /// #946: a failed deletion (offline, or refused) leaves the signed-in phone untouched, so the user can retry.
    func testDeleteAccountFailureKeepsThePhoneSignedIn() async throws {
        let repository = try await connected()
        for stub in [StubProtocol.Stub(offline: true), StubProtocol.Stub(status: 500), StubProtocol.Stub(status: 401, json: ["error": "Device connection expired or was disconnected."])] {
            StubProtocol.handler = { _ in stub }
            do { try await repository.deleteAccount(); XCTFail("must fail") } catch {}
            XCTAssertEqual(repository.token(), "ndev_test", "\(stub.status)")
            XCTAssertEqual(try local.count(), 2)
        }
    }

    func testUnauthorizedUploadExpiresTheConnection() async throws {
        let repository = try await connected()
        respond(locations: .init(status: 401, json: ["error": "Device connection expired or was disconnected."]))
        do { try await repository.sync(); XCTFail("401 must fail the sync") } catch {}
        try assertExpired(repository)
    }

    func testUnauthorizedGrantChangeExpiresTheConnection() async throws {
        let repository = try await connected()
        StubProtocol.handler = { _ in .init(status: 401, json: ["error": "Device connection expired or was disconnected."]) }
        let app = local.apps()[0]
        do { try await repository.enable(app); XCTFail("401 must fail") } catch {}
        try assertExpired(repository)
        try secure.write(["token": "ndev_test", "userId": "u1"])
        try local.clearForReconnect()
        try local.saveApps(try JSONSerialization.data(withJSONObject: me["apps"]!))
        try local.block("ski") // the queued DELETE
        do { try await repository.sync(); XCTFail("401 must fail") } catch {}
        XCTAssertNil(repository.token())
        XCTAssertTrue(local.expired)
    }

    /// Network errors, 429 and 5xx are sync failures: the connection stays.
    func testTransientFailuresNeverExpireTheConnection() async throws {
        let repository = try await connected()
        for stub in [StubProtocol.Stub(offline: true), StubProtocol.Stub(status: 429), StubProtocol.Stub(status: 500), StubProtocol.Stub(status: 503), StubProtocol.Stub(status: 403)] {
            StubProtocol.handler = { _ in stub }
            do { try await repository.sync(); XCTFail("must fail") } catch {}
            XCTAssertFalse(local.expired, "\(stub.status)")
            XCTAssertEqual(repository.token(), "ndev_test")
        }
        XCTAssertEqual(try local.count(), 2)
    }

    func testExpiredSurvivesARelaunch() async throws {
        let repository = try await connected()
        respond(me: 401, locations: .init())
        do { try await repository.sync() } catch {}
        local.close()
        local = try LocalStore(directory: directory)
        let relaunched = CompanionRepository(local: local, secure: SecureStore(service: secure.service), api: api)
        XCTAssertTrue(local.expired)
        XCTAssertNil(relaunched.token())
        XCTAssertEqual(try local.count(), 2)
    }

    /// The pairing exchange for `userId`, after which `/native/me` reports no grants (they belonged to the old device).
    private func pairAgain(userId: String) async throws -> Bool {
        try secure.write(["pairId": String(repeating: "a", count: 64), "verifier": String(repeating: "b", count: 64)])
        var fresh = me
        fresh["user"] = ["id": userId, "name": "Alex"]
        fresh["apps"] = [["id": "ski", "name": "Ski", "version": "v", "purpose": "Routes", "disclosure": "Disclosure", "grant": NSNull()]]
        StubProtocol.handler = { [fresh] request in
            request.url!.path == "/v1/native/auth/complete" ? .init(json: ["token": "ndev_new"]) : .init(json: fresh)
        }
        return try await CompanionRepository(local: local, secure: secure, api: api).finishSignIn()
    }

    func testReconnectKeepsHistoryAndClearsTheQueueAndGrants() async throws {
        let repository = try await connected()
        respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
        try await repository.sync()
        try local.enqueue(TrackPoint(id: "c", at: CompanionRepository.now(), lat: 1, lng: 2, accuracy: 5, grants: ["g1"]))
        try local.record(.enabled, appId: "ski")
        respond(me: 401, locations: .init())
        do { try await repository.sync() } catch {}
        XCTAssertTrue(local.expired)
        let finished = try await pairAgain(userId: "u1")
        XCTAssertTrue(finished)
        XCTAssertEqual(repository.token(), "ndev_new")
        XCTAssertFalse(local.expired)
        XCTAssertEqual(try local.count(), 0, "points tagged with the old grants can never upload")
        XCTAssertNil(local.apps().first?.grantId)
        XCTAssertEqual(try local.events().map(\.kind), [.resumedAll, .enabled, .expired], "no grant_lost noise for the old device's grants")
        XCTAssertEqual(try local.track(appId: "ski", from: 0, to: .max).count, 2, "uploaded history kept, the unsent point dropped")
        XCTAssertTrue(local.paused)
    }

    /// A different account after an expiry never sees the previous account's history.
    func testReconnectWithAnotherAccountClearsEverything() async throws {
        let repository = try await connected()
        respond(me: 401, locations: .init())
        do { try await repository.sync() } catch {}
        let finished = try await pairAgain(userId: "u2")
        XCTAssertTrue(finished)
        XCTAssertEqual(try local.events(), [])
        XCTAssertEqual(try local.count(), 0)
        XCTAssertFalse(local.expired)
    }

    func testRenewingEarlyUploadsFirstThenKeepsHistory() async throws {
        let repository = try await connected()
        respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
        try await repository.renew()
        XCTAssertEqual(StubProtocol.seen.map(\.url!.path), ["/v1/native/me", "/v1/native/locations"])
        try assertExpired(repository)
        XCTAssertEqual(try logged([.expired]), ["expired:renew"])
        XCTAssertEqual(try local.track(appId: "ski", from: 0, to: .max).count, 2)
    }

    func testDisconnectStillWipesEverything() async throws {
        for expire in [false, true] {
            let repository = try await connected()
            respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
            try await repository.sync()
            if expire { respond(me: 401, locations: .init()); do { try await repository.sync() } catch {} }
            StubProtocol.handler = { _ in .init(json: ["disconnected": true]) }
            try await repository.disconnect()
            XCTAssertEqual(try local.events(), [], "expired: \(expire)")
            XCTAssertEqual(try local.track(appId: "ski", from: 0, to: .max), [])
            XCTAssertEqual(try local.count(), 0)
            XCTAssertEqual(local.apps(), [])
            XCTAssertFalse(local.expired)
            XCTAssertNil(repository.token())
        }
    }

    func testExpiryWarningOnlyInTheLastSevenDays() {
        let day: Int64 = 86_400_000
        XCTAssertNil(CompanionRepository.expiresInDays(0, now: 1))
        XCTAssertNil(CompanionRepository.expiresInDays(10 * day, now: 0))
        XCTAssertNil(CompanionRepository.expiresInDays(7 * day, now: 0))
        XCTAssertEqual(CompanionRepository.expiresInDays(7 * day - 1, now: 0), 7)
        XCTAssertEqual(CompanionRepository.expiresInDays(day, now: 0), 1)
        XCTAssertEqual(CompanionRepository.expiresInDays(1, now: 0), 1)
        XCTAssertNil(CompanionRepository.expiresInDays(5, now: 5))
    }

    func testMeStoresTheDeviceExpiry() async throws {
        let repository = try await connected()
        respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
        try await repository.sync()
        XCTAssertEqual(local.deviceExpiresAt, 1)
    }

    func testQuotaKeepsTheQueue() async throws {
        let repository = try await connected()
        respond(locations: .init(status: 429, json: ["error": "Upload limit reached. Retry later."]))
        do { try await repository.sync(); XCTFail("429 must fail the sync") } catch let failure as ApiFailure { XCTAssertEqual(failure.status, 429) }
        XCTAssertEqual(try local.count(), 2)
        XCTAssertFalse(local.paused)
        XCTAssertEqual(local.message, "Upload limit reached. Retry later.")
    }

    /// #622: a failure is kept for the sync health line until the next success, without touching lastSync.
    func testSyncHealthRecordsTheFailureUntilTheNextSuccess() async throws {
        let repository = try await connected()
        respond(locations: .init(status: 429, json: ["error": "Upload limit reached. Retry later."]))
        do { try await repository.sync(); XCTFail("429 must fail the sync") } catch {}
        XCTAssertEqual(local.lastSyncError, "Upload limit reached. Retry later.")
        XCTAssertGreaterThan(local.lastSyncAttempt, 0)
        XCTAssertEqual(local.lastSync, 0)
        respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
        try await repository.sync()
        XCTAssertEqual(local.lastSyncError, "")
        XCTAssertEqual(local.lastSyncAttempt, local.lastSync)
    }

    // MARK: Activity log (#624)

    private func logged(_ kinds: Set<ShareEvent.Kind> = [.syncFailed, .syncRecovered, .uploadRejected, .quota, .stopped]) throws -> [String] {
        try local.events().filter { kinds.contains($0.kind) }.map { "\($0.kind.rawValue):\($0.detail)" }
    }

    func testAnOfflineRunLogsOneFailureAndOneRecovery() async throws {
        let repository = try await connected()
        StubProtocol.handler = { _ in .init(offline: true) }
        for _ in 0..<3 { do { try await repository.sync(); XCTFail("offline must fail") } catch {} }
        respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
        try await repository.sync()
        let log = try logged()
        XCTAssertEqual(log.count, 2, "\(log)")
        XCTAssertTrue(log[0].hasPrefix("sync_failed:0 "), log[0])
        XCTAssertEqual(log[1], "sync_recovered:after 3 attempts")
    }

    func testQuotaIsLogged() async throws {
        let repository = try await connected()
        respond(locations: .init(status: 429, json: ["error": "Upload limit reached. Retry later."]))
        do { try await repository.sync() } catch {}
        XCTAssertEqual(try logged(), ["sync_failed:429 Upload limit reached. Retry later.", "quota:429"])
    }

    func testAckMismatchIsLoggedAsRejected() async throws {
        let repository = try await connected()
        respond(locations: .init(json: ["acknowledged": ["a"]]))
        do { try await repository.sync() } catch {}
        XCTAssertEqual(try logged([.uploadRejected]), ["upload_rejected:partial_ack"])
    }

    /// #621: the sharing history is local only. Clearing, expiring and seeding it make no request.
    func testHistoryMaintenanceMakesNoRequest() async throws {
        _ = try await connected()
        StubProtocol.seen = []
        try local.seedIfEmpty()
        try local.expire(now: CompanionRepository.now())
        try local.clearHistory()
        XCTAssertEqual(StubProtocol.seen.count, 0)
        XCTAssertEqual(try local.count(), 2)
    }

    // MARK: Versions (#833) and pairing by code (#845)

    func testEveryRequestCarriesTheVersionAndTheClient() async throws {
        let repository = try await connected()
        respond(locations: .init(json: ["acknowledged": ["a", "b"]]))
        try await repository.sync()
        XCTAssertEqual(StubProtocol.seen.count, 2)
        for request in StubProtocol.seen {
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-FAS-Client"), "ios")
            XCTAssertEqual(request.value(forHTTPHeaderField: "X-FAS-App-Version"), AppInfo.current.label)
        }
        XCTAssertNotNil(AppInfo.current.label.range(of: #"^[A-Za-z0-9 .,()+\-_]{1,64}$"#, options: .regularExpression),
                        "the backend ignores a label outside this set")
    }

    private func respondToCode(_ code: StubProtocol.Stub, me meStub: StubProtocol.Stub? = nil) {
        StubProtocol.handler = { [me] request in
            switch request.url!.path {
            case "/v1/native/auth/code": return code
            case "/v1/native/me": return meStub ?? .init(json: me)
            default: return .init(status: 404)
            }
        }
    }

    func testACodeSignsInLikeTheBrowserFlow() async throws {
        respondToCode(.init(json: ["token": "ndev_code", "deviceId": "d2"]))
        let repository = CompanionRepository(local: local, secure: secure, api: api)
        try await repository.signIn(code: " abcd-efgh-jkmn-pqrs\n", label: "iPhone (iOS 18.0)")
        XCTAssertEqual(repository.token(), "ndev_code")
        XCTAssertEqual(try secure.read(), ["token": "ndev_code", "userId": "u1"], "the code is never kept")
        XCTAssertEqual(local.userName, "Alex")
        XCTAssertEqual(StubProtocol.seen.map(\.url!.path), ["/v1/native/auth/code", "/v1/native/me"])
        let pair = StubProtocol.seen[0]
        XCTAssertEqual(pair.httpMethod, "POST")
        XCTAssertNil(pair.value(forHTTPHeaderField: "Authorization"))
        XCTAssertEqual(pair.value(forHTTPHeaderField: "Content-Type"), "application/json")
        XCTAssertEqual(pair.value(forHTTPHeaderField: "X-FAS-Client"), "ios")
        XCTAssertEqual(pair.value(forHTTPHeaderField: "X-FAS-App-Version"), AppInfo.current.label)
        let body = try JSONSerialization.jsonObject(with: ContributeTests.FakeServer.body(pair)) as? [String: String]
        XCTAssertEqual(body, ["code": "abcd-efgh-jkmn-pqrs", "label": "iPhone (iOS 18.0)"], "sent as typed; the server normalizes it")
        XCTAssertEqual(StubProtocol.seen[1].value(forHTTPHeaderField: "Authorization"), "Bearer ndev_code")
    }

    func testRejectedCodesSayWhatToDo() async throws {
        let repository = CompanionRepository(local: local, secure: secure, api: api)
        for status in [400, 401, 403, 429] {
            respondToCode(.init(status: status, json: ["error": "server text"]))
            do { try await repository.signIn(code: "ABCDEFGHJKMNPQRS", label: "iPhone"); XCTFail("\(status) must fail") } catch {
                XCTAssertEqual(error.localizedDescription, CompanionRepository.codeFailure(status))
            }
            XCTAssertEqual(try secure.read(), [:])
        }
        XCTAssertTrue(CompanionRepository.codeFailure(403).contains("expired or was already used"))
        XCTAssertTrue(CompanionRepository.codeFailure(429).contains("Too many tries"))
        StubProtocol.seen = []
        do { try await repository.signIn(code: "  ", label: "iPhone"); XCTFail("an empty code must fail") } catch {}
        XCTAssertEqual(StubProtocol.seen.count, 0, "an empty code is not sent")
    }

    /// The code is spent once redeemed, so a failed `/native/me` must not lose the credential: the next activation finishes.
    func testACodeCredentialSurvivesAFailedMe() async throws {
        respondToCode(.init(json: ["token": "ndev_code", "deviceId": "d2"]), me: .init(offline: true))
        let repository = CompanionRepository(local: local, secure: secure, api: api)
        do { try await repository.signIn(code: "ABCDEFGHJKMNPQRS", label: "iPhone"); XCTFail("must fail offline") } catch {}
        XCTAssertNil(repository.token())
        XCTAssertEqual(try secure.read(), ["credential": "ndev_code"])
        respondToCode(.init(status: 403))
        let finished = try await repository.finishSignIn()
        XCTAssertTrue(finished)
        XCTAssertEqual(repository.token(), "ndev_code")
        XCTAssertEqual(StubProtocol.seen.last?.url?.path, "/v1/native/me", "the code is not sent again")
    }

    func testACodeNeverReplacesAConnection() async throws {
        let repository = try await connected()
        do { try await repository.signIn(code: "ABCDEFGHJKMNPQRS", label: "iPhone"); XCTFail("must fail") } catch {}
        XCTAssertEqual(StubProtocol.seen.count, 0)
        XCTAssertEqual(repository.token(), "ndev_test")
    }
}
