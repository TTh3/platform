import SwiftUI
import UIKit
import UserNotifications

@main
struct FreeAppStoreApp: App {
    @UIApplicationDelegateAdaptor(AppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup { ContentView(model: delegate.model, collector: delegate.model.collector, catalogue: delegate.catalogue) }
    }
}

@MainActor
final class AppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let model = CompanionModel()
    let catalogue = CatalogueStore()

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        // A relaunch after iOS terminated the app arrives with launchOptions[.location] (significant-change
        // delivery, Always only). The collector exists from here on and resumes only if a credential exists,
        // collection is not paused and an app still has a grant.
        model.collector.evaluate()
        model.contribute.register()
        model.places.sync() // a background relaunch for a region crossing reaches the monitor's delegate
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    /// A place's notification (#895) shows even while the app is open.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification) async -> UNNotificationPresentationOptions {
        notification.request.identifier.hasPrefix(PlaceRules.notificationPrefix) ? [.banner, .sound] : []
    }

    /// The overnight summary (#844) opens Contribute's Activity; a place's notification (#895) opens its app.
    nonisolated func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse) async {
        if response.notification.request.identifier.hasPrefix(PlaceRules.notificationPrefix),
           let text = response.notification.request.content.userInfo["url"] as? String, let url = URL(string: text) {
            await MainActor.run { UIApplication.shared.open(url) }
            return
        }
        guard response.notification.request.identifier == ContributeRunner.summaryId else { return }
        await MainActor.run { model.showActivity = true }
    }
}
