import CoreLocation
import MapKit
import SwiftUI

/// Places for one app (#895): where the phone should notify the user to open it. Set up here only; the app never
/// sees them.
struct PlacesSection: View {
    let appId: String
    let appName: String
    @ObservedObject var monitor: PlaceMonitor
    @State private var editing: Place?

    var body: some View {
        let places = monitor.forApp(appId)
        GroupBox {
            VStack(alignment: .leading, spacing: 8) {
                Text("Places").font(.headline)
                Text("Get a notification that opens \(appName) when you arrive at or leave a place. Places stay on this phone: nothing is uploaded and \(appName) never sees them.")
                    .font(.footnote).foregroundStyle(.secondary)
                ForEach(places) { place in
                    HStack {
                        Button { editing = place } label: {
                            VStack(alignment: .leading) {
                                Text(place.name)
                                Text("\(place.trigger.label) · \(place.radius) m\(place.paused ? " · paused" : "")").font(.footnote).foregroundStyle(.secondary)
                            }
                        }
                        Spacer()
                        Toggle("Active", isOn: Binding(get: { !place.paused }, set: { on in var p = place; p.paused = !on; monitor.save(p) }))
                            .labelsHidden()
                    }
                }
                if !places.isEmpty && !monitor.ready {
                    Text("Places need location set to Always, with Precise Location on.").font(.footnote).foregroundStyle(.red)
                    Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) } }
                }
                if monitor.places.count >= PlaceRules.max {
                    Text("You have \(PlaceRules.max) places, the most iOS can watch. Delete one to add another.").font(.footnote)
                } else {
                    Button("Add a place") {
                        editing = Place(id: "", appId: appId, appName: appName, name: "", lat: 0, lng: 0, radius: PlaceRules.defaultRadius)
                    }.buttonStyle(.bordered)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .sheet(item: $editing) { place in PlaceEditor(place: place, monitor: monitor) }
    }
}

private struct PlaceEditor: View {
    @State var place: Place
    @ObservedObject var monitor: PlaceMonitor
    @Environment(\.dismiss) private var dismiss
    @State private var picked: CLLocationCoordinate2D?
    @State private var locating = false
    @State private var problem = ""
    @State private var radiusText: String
    private let isNew: Bool

    init(place: Place, monitor: PlaceMonitor) {
        _place = State(initialValue: place)
        self.monitor = monitor
        isNew = place.id.isEmpty
        _picked = State(initialValue: place.id.isEmpty ? nil : place.coordinate)
        _radiusText = State(initialValue: String(place.radius))
    }

    private var radius: Int? { Int(radiusText).flatMap { PlaceRules.validRadius($0) ? $0 : nil } }

    var body: some View {
        NavigationStack {
            Form {
                Section { TextField("Name, for example Home", text: $place.name) }
                Section("Location") {
                    MapReader { proxy in
                        Map(initialPosition: picked.map { .region(MKCoordinateRegion(center: $0, latitudinalMeters: 2_000, longitudinalMeters: 2_000)) } ?? .automatic) {
                            if let picked {
                                Marker(place.name.isEmpty ? "Place" : place.name, coordinate: picked)
                                MapCircle(center: picked, radius: CLLocationDistance(radius ?? place.radius)).foregroundStyle(.blue.opacity(0.2))
                            }
                        }
                        .onTapGesture { point in if let c = proxy.convert(point, from: .local) { picked = c } }
                    }
                    .frame(height: 260)
                    Text("Tap the map to place it.").font(.footnote).foregroundStyle(.secondary)
                    Button(locating ? "Locating…" : "Use my current location") {
                        locating = true; problem = ""
                        Task {
                            let fix = await monitor.currentLocation()
                            locating = false
                            if let fix { picked = fix } else { problem = "Could not read your location. Check that Location Services is on and allowed." }
                        }
                    }.disabled(locating)
                    if !problem.isEmpty { Text(problem).foregroundStyle(.red).font(.footnote) }
                }
                Section("Radius in metres (\(PlaceRules.minRadius)–\(PlaceRules.maxRadius))") {
                    TextField("Radius", text: $radiusText).keyboardType(.numberPad)
                }
                Section { Picker("Notify when you", selection: $place.trigger) { ForEach(PlaceTrigger.allCases) { Text($0.label).tag($0) } }.pickerStyle(.inline) }
                Section("Notification text (optional)") {
                    TextField("\(place.appName): you arrived at \(place.name.isEmpty ? "this place" : place.name)", text: $place.message)
                }
                if !isNew { Section { Button("Delete place", role: .destructive) { monitor.delete(place.id); dismiss() } } }
            }
            .navigationTitle(isNew ? "Add a place" : "Edit place")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Save") {
                        guard let picked, let radius else { return }
                        place.id = place.id.isEmpty ? UUID().uuidString : place.id
                        place.name = place.name.trimmingCharacters(in: .whitespacesAndNewlines)
                        place.lat = picked.latitude; place.lng = picked.longitude; place.radius = radius
                        if monitor.save(place) { dismiss() } else { problem = "You can have up to \(PlaceRules.max) places." }
                    }
                    .disabled(place.name.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || picked == nil || radius == nil)
                }
            }
        }
    }
}
