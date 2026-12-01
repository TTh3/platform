import CoreLocation
import Foundation
import UIKit
import UserNotifications

/// Which crossing of a place's edge notifies (#895).
enum PlaceTrigger: String, Codable, CaseIterable, Identifiable {
    case enter, exit, both
    var id: String { rawValue }
    var label: String {
        switch self { case .enter: "Arrive"; case .exit: "Leave"; case .both: "Arrive or leave" }
    }
}

/// A place the user set up for one web app (#895), the counterpart of Places.kt. It lives only in this phone's
/// `PlaceStore`: no coordinate, name or trigger is ever uploaded or shown to the app. `message` is the optional
/// custom notification text; `appName` is kept so a background relaunch can word the notification.
struct Place: Codable, Identifiable, Equatable {
    var id: String
    var appId: String
    var appName: String
    var name: String
    var lat: Double
    var lng: Double
    var radius: Int
    var trigger: PlaceTrigger = .enter
    var message = ""
    var paused = false

    var coordinate: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: lat, longitude: lng) }
}

enum PlaceRules {
    /// The iOS per-app limit on monitored regions, applied to the total on both platforms.
    static let max = 20
    static let minRadius = 100
    static let maxRadius = 5_000
    static let defaultRadius = 200

    /// The notification: the user's own text, else "<App name>: you arrived at <place>" (or left).
    static func notificationText(_ place: Place, entering: Bool) -> String {
        let custom = place.message.trimmingCharacters(in: .whitespacesAndNewlines)
        return custom.isEmpty ? "\(place.appName): you \(entering ? "arrived at" : "left") \(place.name)" : custom
    }
    /// Where tapping the notification goes.
    static func appURL(_ appId: String) -> URL? { URL(string: "https://\(appId).freeappstore.online/") }
    /// The places the OS should watch: not paused, at most `max`.
    static func active(_ places: [Place]) -> [Place] { Array(places.filter { !$0.paused }.prefix(max)) }
    static func validRadius(_ radius: Int) -> Bool { (minRadius...maxRadius).contains(radius) }
    static let notificationPrefix = "place-"
}

/// The places, in their own defaults key so signing out or switching account never touches them.
struct PlaceStore {
    private let defaults: UserDefaults
    private let key = "places"
    init(defaults: UserDefaults = .standard) { self.defaults = defaults }

    func all() -> [Place] {
        guard let data = defaults.data(forKey: key) else { return [] }
        return (try? JSONDecoder().decode([Place].self, from: data)) ?? []
    }
    /// Adds or replaces. Returns false when a new place would pass the cap.
    @discardableResult func save(_ place: Place) -> Bool {
        var places = all()
        if let i = places.firstIndex(where: { $0.id == place.id }) { places[i] = place }
        else if places.count >= PlaceRules.max { return false }
        else { places.append(place) }
        write(places); return true
    }
    func delete(_ id: String) { write(all().filter { $0.id != id }) }
    private func write(_ places: [Place]) { defaults.set(try? JSONEncoder().encode(places), forKey: key) }
}

/// Watches the places with CoreLocation region monitoring: the OS does it with no continuous GPS, keeps the
/// regions across restarts and app updates, and relaunches the app in the background for a crossing, which is
/// why this exists from launch. A crossing posts a local notification; nothing leaves the phone.
@MainActor
final class PlaceMonitor: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var places: [Place] = []
    @Published private(set) var authorization: CLAuthorizationStatus
    @Published private(set) var fullAccuracy: Bool
    private let manager = CLLocationManager()
    private let store: PlaceStore
    private var oneFix: [CheckedContinuation<CLLocationCoordinate2D?, Never>] = []

    init(store: PlaceStore = PlaceStore()) {
        self.store = store
        authorization = manager.authorizationStatus
        fullAccuracy = manager.accuracyAuthorization == .fullAccuracy
        super.init()
        manager.delegate = self
        places = store.all()
    }

    /// Region monitoring needs Always access and precise location.
    var ready: Bool { authorization == .authorizedAlways && fullAccuracy }

    func forApp(_ id: String) -> [Place] { places.filter { $0.appId == id } }

    @discardableResult func save(_ place: Place) -> Bool {
        let ok = store.save(place)
        if ok {
            askNotifications()
            if authorization == .notDetermined { manager.requestWhenInUseAuthorization() }
            else if authorization == .authorizedWhenInUse { manager.requestAlwaysAuthorization() }
        }
        sync(); return ok
    }
    func delete(_ id: String) { store.delete(id); sync() }

    /// Makes the monitored regions match the active places. Called at launch (including a background relaunch),
    /// after every edit and every authorization change.
    func sync() {
        places = store.all()
        let wanted = ready ? PlaceRules.active(places) : []
        let wantedIds = Set(wanted.map(\.id))
        for region in manager.monitoredRegions where !wantedIds.contains(region.identifier) { manager.stopMonitoring(for: region) }
        for place in wanted {
            let region = CLCircularRegion(center: place.coordinate, radius: min(Double(place.radius), manager.maximumRegionMonitoringDistance), identifier: place.id)
            region.notifyOnEntry = place.trigger != .exit
            region.notifyOnExit = place.trigger != .enter
            // Replaces a region of the same identifier, so an edit takes effect.
            manager.startMonitoring(for: region)
        }
    }

    /// One fix for "use my current location", nil when it cannot be read.
    func currentLocation() async -> CLLocationCoordinate2D? {
        if authorization == .notDetermined { manager.requestWhenInUseAuthorization() }
        guard authorization != .denied && authorization != .restricted else { return nil }
        return await withCheckedContinuation { continuation in
            oneFix.append(continuation)
            manager.requestLocation()
        }
    }

    private func askNotifications() { UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound]) { _, _ in } }

    private func notify(_ regionId: String, entering: Bool) {
        guard let place = store.all().first(where: { $0.id == regionId && !$0.paused }) else { return }
        let content = UNMutableNotificationContent()
        content.title = place.appName
        content.body = PlaceRules.notificationText(place, entering: entering)
        content.sound = .default
        content.userInfo = ["url": PlaceRules.appURL(place.appId)?.absoluteString ?? ""]
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: PlaceRules.notificationPrefix + place.id, content: content, trigger: nil))
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        MainActor.assumeIsolated {
            authorization = self.manager.authorizationStatus
            fullAccuracy = self.manager.accuracyAuthorization == .fullAccuracy
            sync()
        }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didEnterRegion region: CLRegion) {
        MainActor.assumeIsolated { notify(region.identifier, entering: true) }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didExitRegion region: CLRegion) {
        MainActor.assumeIsolated { notify(region.identifier, entering: false) }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        MainActor.assumeIsolated { finishFix(locations.last?.coordinate) }
    }
    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        MainActor.assumeIsolated { finishFix(nil) }
    }
    private func finishFix(_ coordinate: CLLocationCoordinate2D?) {
        let waiting = oneFix; oneFix = []
        waiting.forEach { $0.resume(returning: coordinate) }
    }
}
