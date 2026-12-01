import XCTest
@testable import FreeAppStore

final class PlacesTests: XCTestCase {
    private let home = Place(id: "1", appId: "timer", appName: "Timer", name: "Home", lat: 52.5, lng: 13.4, radius: 200)
    private func store() -> PlaceStore {
        let name = "places-test-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defaults.removePersistentDomain(forName: name)
        return PlaceStore(defaults: defaults)
    }

    func testDefaultTextNamesTheAppAndPlace() {
        XCTAssertEqual(PlaceRules.notificationText(home, entering: true), "Timer: you arrived at Home")
        XCTAssertEqual(PlaceRules.notificationText(home, entering: false), "Timer: you left Home")
        var custom = home; custom.message = "Stand up"
        XCTAssertEqual(PlaceRules.notificationText(custom, entering: true), "Stand up")
    }
    func testOpensTheAppsOwnAddress() { XCTAssertEqual(PlaceRules.appURL("timer")?.absoluteString, "https://timer.freeappstore.online/") }
    func testPausedPlacesAreNotWatchedAndTheCapHolds() {
        var paused = home; paused.id = "2"; paused.paused = true
        XCTAssertEqual(PlaceRules.active([home, paused]), [home])
        let many = (1...25).map { i -> Place in var p = home; p.id = "\(i)"; return p }
        XCTAssertEqual(PlaceRules.active(many).count, 20)
    }
    func testRadiusBounds() {
        XCTAssertFalse(PlaceRules.validRadius(99)); XCTAssertTrue(PlaceRules.validRadius(100))
        XCTAssertTrue(PlaceRules.validRadius(5_000)); XCTAssertFalse(PlaceRules.validRadius(5_001))
    }
    func testStoreRoundTripsReplacesAndEnforcesTheCap() {
        let store = store()
        for i in 1...20 { var p = home; p.id = "\(i)"; XCTAssertTrue(store.save(p)) }
        var extra = home; extra.id = "21"
        XCTAssertFalse(store.save(extra))
        var edited = home; edited.id = "3"; edited.trigger = .both; edited.paused = true
        XCTAssertTrue(store.save(edited)) // editing is not adding
        XCTAssertEqual(store.all().count, 20)
        XCTAssertEqual(store.all().first { $0.id == "3" }, edited)
        store.delete("3")
        XCTAssertEqual(store.all().count, 19)
    }
}
