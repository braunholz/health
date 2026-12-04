import SwiftUI
import MapKit
import CoreLocation

/// Map tab. Observes the track state on its own (`DataStore.trackState`), so loading tracks redraws only this tab.
struct TrackMapView: View {
    @EnvironmentObject var store: DataStore

    var body: some View { TrackMapScreen(trackState: store.trackState) }
}

private struct TrackMapScreen: View {
    @EnvironmentObject var store: DataStore
    @ObservedObject var trackState: TrackState
    @StateObject private var location = LocationModel()
    @State private var range: TimeRange = .year
    @State private var sport: SportFilter = .all

    private static let ranges: [TimeRange] = [.month, .quarter, .half, .year, .threeYears, .all]

    private var visible: [TrackLine] {
        let cutoff = range.cutoff
        return store.tracks.filter { t in
            if let cutoff, (t.date ?? .distantPast) < cutoff { return false }
            switch sport {
            case .all: return true
            case .rides: return t.sport.hasSuffix("Ride")
            case .runs: return t.sport.hasSuffix("Run")
            case .sport(let s): return t.sport == s
            }
        }
    }

    var body: some View {
        let lines = visible
        ZStack(alignment: .top) {
            MapKitView(lines: lines,
                       version: "\(range.rawValue)-\(sport.label)-\(store.tracks.count)",
                       filterKey: "\(range.rawValue)-\(sport.label)",
                       userCoordinate: location.coordinate,
                       centreToken: location.centreToken,
                       centreClose: location.centreClose)
                .ignoresSafeArea(edges: .bottom)

            VStack(spacing: 8) {
                controls
                if !store.tracks.isEmpty {
                    Text("\(lines.count) tracks · \(Fmt.number(lines.map(\.distance).reduce(0, +) / 1000)) km")
                        .font(.caption.weight(.semibold))
                        .padding(.horizontal, 10)
                        .padding(.vertical, 5)
                        .floatingGlass(in: RoundedRectangle.chip) {
                            $0.background(.regularMaterial).clipShape(RoundedRectangle.chip)
                        }
                }
            }
            .padding(.horizontal, 12)
            .padding(.top, 8)
        }
        .overlay(alignment: .bottomTrailing) {
            Button {
                location.centreOnMe()
            } label: {
                Image(systemName: "location.fill")
                    .font(.title3)
                    .padding(12)
                    .floatingGlass(in: Circle(), interactive: true) {
                        $0.background(.regularMaterial).clipShape(Circle())
                    }
            }
            .accessibilityLabel("Go to my location")
            .padding(.trailing, 16)
            .padding(.bottom, 24)
        }
        .overlay {
            if store.tracksLoading && store.tracks.isEmpty {
                ProgressView("Loading routes…")
                    .padding()
                    .background(.regularMaterial)
                    .clipShape(RoundedRectangle(cornerRadius: 12))
            } else if let err = store.tracksError, store.tracks.isEmpty {
                VStack(spacing: 8) {
                    Text("Couldn't load routes").font(.headline)
                    Text(err).font(.footnote).foregroundColor(.secondary).multilineTextAlignment(.center)
                    Button("Try again") { Task { await store.loadTracks(force: true) } }
                        .buttonStyle(.borderedProminent)
                }
                .padding()
                .background(.regularMaterial)
                .clipShape(RoundedRectangle(cornerRadius: 12))
                .padding()
            }
        }
        .navigationTitle("Map")
        .navigationBarTitleDisplayMode(.inline)
        .task { await store.loadTracks() }
        .onAppear { location.startIfAuthorised() }
    }

    private var controls: some View {
        HStack(spacing: 8) {
            Picker("Range", selection: $range) {
                ForEach(Self.ranges) { r in Text(r.label).tag(r) }
            }
            .pickerStyle(.segmented)

            Menu {
                Picker("Sport", selection: $sport) {
                    Text("All sports").tag(SportFilter.all)
                    Text("All rides").tag(SportFilter.rides)
                    Text("All runs").tag(SportFilter.runs)
                    ForEach(store.sportsByFrequency, id: \.self) { s in
                        Label(sportDisplayName(s), systemImage: sportSymbol(s)).tag(SportFilter.sport(s))
                    }
                }
            } label: {
                Image(systemName: "line.3.horizontal.decrease.circle.fill")
                    .font(.title2)
                    .symbolRenderingMode(.hierarchical)
            }
            .accessibilityLabel("Sport filter: \(sport.label)")
        }
        .padding(8)
        .floatingGlass(in: RoundedRectangle(cornerRadius: 12, style: .continuous)) {
            $0.background(.regularMaterial).clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        }
    }
}

// MARK: - Location
// When-in-use only. The position is used to move the map and is never stored or uploaded.

@MainActor
final class LocationModel: NSObject, ObservableObject, CLLocationManagerDelegate {
    @Published private(set) var coordinate: CLLocationCoordinate2D?
    /// Bumped when the map should centre on the user: after a button tap, or on the first fix.
    @Published private(set) var centreToken = 0
    /// True when the last centre request came from the button (close zoom), false for the first fix (default zoom).
    @Published private(set) var centreClose = false
    private var wantsCentre = false
    private let manager = CLLocationManager()

    override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyKilometer
    }

    private var isAuthorised: Bool {
        let status = manager.authorizationStatus
        return status == .authorizedWhenInUse || status == .authorizedAlways
    }

    /// On appear: asks for a fix only if permission already exists. Never prompts.
    func startIfAuthorised() {
        if isAuthorised { manager.requestLocation() }
    }

    /// Button tap: asks for permission the first time, then centres on the next fix.
    func centreOnMe() {
        switch manager.authorizationStatus {
        case .notDetermined:
            wantsCentre = true
            manager.requestWhenInUseAuthorization()
        case .authorizedWhenInUse, .authorizedAlways:
            wantsCentre = true
            manager.requestLocation()
        default:
            wantsCentre = false   // denied or restricted: nothing to do
        }
    }

    nonisolated func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        Task { @MainActor in
            if self.wantsCentre && self.isAuthorised { self.manager.requestLocation() }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didUpdateLocations locations: [CLLocation]) {
        guard let fix = locations.last?.coordinate else { return }
        Task { @MainActor in
            let first = self.coordinate == nil
            self.coordinate = fix
            if self.wantsCentre || first {
                self.centreClose = self.wantsCentre
                self.wantsCentre = false
                self.centreToken += 1
            }
        }
    }

    nonisolated func locationManager(_ manager: CLLocationManager, didFailWithError error: Error) {
        Task { @MainActor in self.wantsCentre = false }
    }
}

// MARK: - MapKit wrapper
// Overlays are rebuilt only when the filter (version) changes, one multi-polyline
// per sport, so thousands of routes stay smooth and SwiftUI state is never
// modified during a view update.

final class SportMultiPolyline: MKMultiPolyline {
    var sport: String = ""
}

struct MapKitView: UIViewRepresentable {
    let lines: [TrackLine]
    let version: String
    /// Range and sport only. The camera fits to the tracks when this changes, never on a reload of the same filter.
    let filterKey: String
    let userCoordinate: CLLocationCoordinate2D?
    let centreToken: Int
    /// Button tap: zoom to about 30 km. Otherwise the default 500 km view.
    let centreClose: Bool

    func makeCoordinator() -> Coordinator { Coordinator() }

    /// Default view: about 500 km either side of the centre (shorter side of the map).
    static let defaultSizeM: CLLocationDistance = 1_000_000
    /// "Go to my location": about 30 km either side of the centre.
    static let closeSizeM: CLLocationDistance = 60_000

    static func region(around c: CLLocationCoordinate2D, sizeM: CLLocationDistance = defaultSizeM) -> MKCoordinateRegion {
        MKCoordinateRegion(center: c, latitudinalMeters: sizeM, longitudinalMeters: sizeM)
    }

    /// Mean start point of the busiest 2-degree cell. Used when the user's location is unknown.
    static func busiestStart(_ lines: [TrackLine]) -> CLLocationCoordinate2D? {
        var cells: [String: (n: Int, lat: Double, lon: Double)] = [:]
        for line in lines {
            guard let s = line.coords.first else { continue }
            let key = "\(Int((s.latitude / 2).rounded(.down)))_\(Int((s.longitude / 2).rounded(.down)))"
            let cell = cells[key] ?? (n: 0, lat: 0, lon: 0)
            cells[key] = (n: cell.n + 1, lat: cell.lat + s.latitude, lon: cell.lon + s.longitude)
        }
        guard let best = cells.values.max(by: { $0.n < $1.n }) else { return nil }
        return CLLocationCoordinate2D(latitude: best.lat / Double(best.n), longitude: best.lon / Double(best.n))
    }

    func makeUIView(context: Context) -> MKMapView {
        let map = MKMapView()
        map.delegate = context.coordinator
        map.showsCompass = true
        map.pointOfInterestFilter = .excludingAll
        map.setRegion(MKCoordinateRegion(
            center: CLLocationCoordinate2D(latitude: 48.8, longitude: 9.1),
            span: MKCoordinateSpan(latitudeDelta: 2.5, longitudeDelta: 2.5)
        ), animated: false)
        return map
    }

    func updateUIView(_ map: MKMapView, context: Context) {
        let c = context.coordinator
        if c.centreToken != centreToken, let here = userCoordinate {
            c.centreToken = centreToken
            map.setRegion(Self.region(around: here, sizeM: centreClose ? Self.closeSizeM : Self.defaultSizeM), animated: true)
        }
        guard c.version != version else { return }
        let filterChanged = c.filterKey != filterKey
        c.version = version
        c.filterKey = filterKey
        map.removeOverlays(map.overlays)
        guard !lines.isEmpty else { return }

        var bySport: [String: [MKPolyline]] = [:]
        var rect = MKMapRect.null
        for line in lines {
            let poly = MKPolyline(coordinates: line.coords, count: line.coords.count)
            bySport[line.sport, default: []].append(poly)
            rect = rect.union(poly.boundingMapRect)
        }
        for (sport, polys) in bySport {
            let multi = SportMultiPolyline(polys)
            multi.sport = sport
            map.addOverlay(multi, level: .aboveRoads)
        }
        if !c.didSetDefault {
            // First load: centre on the user if known, otherwise on the busiest region.
            c.didSetDefault = true
            if let centre = userCoordinate ?? Self.busiestStart(lines) {
                map.setRegion(Self.region(around: centre), animated: false)
            }
        } else if filterChanged && !rect.isNull {
            map.setVisibleMapRect(rect, edgePadding: UIEdgeInsets(top: 110, left: 30, bottom: 40, right: 30), animated: true)
        }
    }

    final class Coordinator: NSObject, MKMapViewDelegate {
        var version = ""
        var filterKey = ""
        var centreToken = 0
        var didSetDefault = false

        func mapView(_ mapView: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
            guard let multi = overlay as? SportMultiPolyline else { return MKOverlayRenderer(overlay: overlay) }
            let r = MKMultiPolylineRenderer(multiPolyline: multi)
            r.strokeColor = UIColor(Palette.sport(multi.sport))
            r.lineWidth = 2
            r.alpha = 0.7
            return r
        }
    }
}
