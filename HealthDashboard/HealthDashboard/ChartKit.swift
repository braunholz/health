import SwiftUI
import Charts
import UIKit

// MARK: - Orientation (portrait app, landscape only for full-screen charts on iPhone)

final class AppDelegate: NSObject, UIApplicationDelegate {
    static var orientationLock: UIInterfaceOrientationMask = .portrait

    /// Also runs on background launches (HealthKit background delivery): the observer queries of the morning brief
    /// (B14 v2) must be set up here, before HealthKit hands over the new samples.
    func application(_ application: UIApplication,
                     didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        BriefConfig.migrate()
        BriefTrigger.install()
        return true
    }

    func application(_ application: UIApplication,
                     supportedInterfaceOrientationsFor window: UIWindow?) -> UIInterfaceOrientationMask {
        UIDevice.current.userInterfaceIdiom == .pad ? .all : AppDelegate.orientationLock
    }
}

@MainActor
enum Orientation {
    /// True while a full-screen chart is shown. Guards against SwiftUI calling
    /// onAppear again during a rotation, which used to restart the rotation (loop).
    private(set) static var inChartMode = false

    private static var scene: UIWindowScene? {
        let scenes = UIApplication.shared.connectedScenes.compactMap { $0 as? UIWindowScene }
        return scenes.first { $0.activationState == .foregroundActive } ?? scenes.first
    }

    /// Locks the interface to exactly `mask` and asks the scene to rotate there.
    /// The lock is exact (not "all but upside down"), so the physical device
    /// orientation can no longer rotate the screen back and fight the request.
    private static func apply(_ mask: UIInterfaceOrientationMask) {
        guard UIDevice.current.userInterfaceIdiom == .phone else { return }
        guard AppDelegate.orientationLock != mask else { return }   // nothing to do: no re-request
        AppDelegate.orientationLock = mask
        guard let scene else { return }
        for window in scene.windows {
            var vc = window.rootViewController
            while let controller = vc {                                // root and every presented controller
                controller.setNeedsUpdateOfSupportedInterfaceOrientations()
                vc = controller.presentedViewController
            }
        }
        scene.requestGeometryUpdate(.iOS(interfaceOrientations: mask)) { _ in }
    }

    /// Full-screen chart opened: landscape (left or right, whichever way the phone is turned).
    static func enterChartMode() {
        guard !inChartMode else { return }
        inChartMode = true
        apply(.landscape)
    }

    /// The rotate button in the full-screen chart.
    static func rotate(toLandscape: Bool) {
        guard inChartMode else { return }
        apply(toLandscape ? .landscape : .portrait)
    }

    /// Full-screen chart closed: back to the portrait app. Safe to call twice.
    static func leaveChartMode() {
        guard inChartMode else { return }
        inChartMode = false
        apply(.portrait)
    }
}

// MARK: - Card with an expand button that opens the chart full screen

struct ChartCard<Content: View>: View {
    let title: String
    var subtitle: String? = nil
    /// Replaces the plain title, e.g. a Menu that switches the chart's metric.
    var titleMenu: AnyView? = nil
    @ViewBuilder var content: (_ expanded: Bool) -> Content

    @EnvironmentObject private var store: DataStore
    @EnvironmentObject private var health: HealthSync
    @State private var fullScreen = false

    var body: some View {
        Card {
            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .top) {
                    VStack(alignment: .leading, spacing: 2) {
                        if let titleMenu { titleMenu } else {
                            Text(L(title)).font(.subheadline.weight(.semibold))
                        }
                        if let subtitle {
                            Text(L(subtitle)).font(.caption).foregroundColor(.secondary)
                        }
                    }
                    Spacer()
                    Button { fullScreen = true } label: {
                        Image(systemName: "arrow.up.left.and.arrow.down.right")
                            .font(.footnote.weight(.semibold))
                            .padding(7)
                            .background(Circle().fill(Color(.tertiarySystemFill)))
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Show \(title) full screen")
                }
                content(false)
                Text("Tap a bar or point for details")
                    .font(.caption2)
                    .foregroundColor(.secondary)
            }
        }
        .fullScreenCover(isPresented: $fullScreen, onDismiss: { Orientation.leaveChartMode() }) {
            FullScreenChart(title: title, subtitle: subtitle) { content(true) }
                .environmentObject(store)
                .environmentObject(health)
        }
    }
}

struct FullScreenChart<Content: View>: View {
    let title: String
    let subtitle: String?
    @ViewBuilder var content: () -> Content

    @Environment(\.dismiss) private var dismiss
    @State private var landscape = true

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 6) {
                if let subtitle {
                    Text(L(subtitle)).font(.footnote).foregroundColor(.secondary)
                }
                content()
            }
            .padding(.horizontal, 16)
            .padding(.bottom, 8)
            .background(Palette.background)
            .navigationTitle(L(title))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("Done") {
                        Orientation.leaveChartMode()
                        dismiss()
                    }
                }
                ToolbarItem(placement: .topBarLeading) {
                    Button {
                        landscape.toggle()
                        Orientation.rotate(toLandscape: landscape)
                    } label: {
                        Image(systemName: landscape ? "iphone" : "iphone.landscape")
                    }
                    .accessibilityLabel(landscape ? "Rotate to portrait" : "Rotate to landscape")
                }
            }
        }
        // Enter once; leaving is tied to Done / dismissal, never to onDisappear,
        // which SwiftUI may fire during the rotation itself.
        .onAppear { Orientation.enterChartMode() }
    }
}

/// Chart and detail panel side by side in landscape, stacked in portrait.
struct AdaptiveChartLayout<Main: View, Side: View>: View {
    @ViewBuilder var main: () -> Main
    @ViewBuilder var side: () -> Side

    var body: some View {
        GeometryReader { geo in
            if geo.size.width > geo.size.height * 1.15 {
                HStack(alignment: .top, spacing: 16) {
                    main()
                    ScrollView { side() }
                        .frame(width: min(320, geo.size.width * 0.36))
                }
            } else {
                VStack(spacing: 12) {
                    main().frame(height: geo.size.height * 0.55)
                    ScrollView { side() }
                }
            }
        }
    }
}

// MARK: - Selection on a chart: tap inline, tap or drag (scrub) full screen

extension View {
    /// `snap` maps the raw value under the finger to a value the chart actually plots (nil: nothing there). Without it the
    /// selection is a Date somewhere between two points, which never equals a data point: highlights that look the value
    /// up with `==` showed nothing, and a second tap could not clear the selection.
    func chartTapSelection<X: Plottable & Equatable>(_ selection: Binding<X?>, scrub: Bool,
                                                     snap: ((X) -> X?)? = nil) -> some View {
        chartOverlay { proxy in
            GeometryReader { geo in
                let pick: (CGPoint) -> X? = { location in
                    guard let anchor = proxy.plotFrame else { return nil }
                    let plot = geo[anchor]
                    let x = location.x - plot.origin.x
                    guard x >= 0, x <= plot.width, let raw = proxy.value(atX: x, as: X.self) else { return nil }
                    return snap.map { $0(raw) } ?? raw
                }
                if scrub {
                    Rectangle().fill(.clear).contentShape(Rectangle())
                        .gesture(DragGesture(minimumDistance: 0).onChanged { value in
                            if let v = pick(value.location), v != selection.wrappedValue { selection.wrappedValue = v }
                        })
                } else {
                    Rectangle().fill(.clear).contentShape(Rectangle())
                        .onTapGesture { location in
                            let v = pick(location)
                            selection.wrappedValue = (v == selection.wrappedValue) ? nil : v
                        }
                }
            }
        }
        .sensoryFeedback(.selection, trigger: selection.wrappedValue)
    }

    /// Date axis: snaps to the nearest plotted date.
    func chartTapSelection(_ selection: Binding<Date?>, scrub: Bool, snapTo dates: [Date]) -> some View {
        chartTapSelection(selection, scrub: scrub, snap: { raw in nearest(dates, to: raw) { $0 } })
    }

    /// Category axis: only categories the chart plots.
    func chartTapSelection(_ selection: Binding<String?>, scrub: Bool, snapTo labels: [String]) -> some View {
        chartTapSelection(selection, scrub: scrub, snap: { raw in labels.contains(raw) ? raw : nil })
    }
}

/// Selection marks that stay visible on the Golden Hour card in light and dark mode
/// (the former `Color.primary.opacity(0.1–0.2)` 1 pt rule disappeared on the cream and charcoal cards).
enum ChartHighlight {
    static var rule: Color { Palette.chartSelection }
    static let ruleStyle = StrokeStyle(lineWidth: 1.5)
    /// Callouts are kept inside the chart: above the plot they were cut off by the card's clip shape.
    static let calloutOverflow = AnnotationOverflowResolution(x: .fit(to: .chart), y: .fit(to: .chart))
}

/// Small floating card shown above the selected bar or point.
struct ChartCallout<Content: View>: View {
    @ViewBuilder var content: () -> Content

    var body: some View {
        VStack(alignment: .leading, spacing: 3) { content() }
            .font(.caption)
            .monospacedDigit()
            .padding(8)
            .background(Palette.cardBackground, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous).strokeBorder(Palette.hairline, lineWidth: 1))
            .shadow(color: .black.opacity(0.12), radius: 4, y: 1)
            .allowsHitTesting(false)
    }
}

struct CalloutRow: View {
    let color: Color?
    let label: String
    let value: String

    var body: some View {
        HStack(spacing: 6) {
            if let color { Circle().fill(color).frame(width: 7, height: 7) }
            Text(L(label)).foregroundColor(.secondary)
            Spacer(minLength: 8)
            Text(value).fontWeight(.semibold)
        }
    }
}

/// Nearest element by date.
func nearest<T>(_ items: [T], to date: Date, by key: (T) -> Date) -> T? {
    items.min { abs(key($0).timeIntervalSince(date)) < abs(key($1).timeIntervalSince(date)) }
}

// MARK: - Chart style (V8): token colours, hairline grid, tabular axis labels, rounded bar tops, plain finding titles

/// One look for every Swift Chart, the same values as the web's `plotBase()` in dashboard.html.
/// One y-axis per chart: two measures on different scales go into two aligned charts, never a second axis.
enum ChartStyle {
    /// Gridlines: hairline colour at 0.5 pt, recessive.
    static var grid: Color { Palette.hairline }
    static let gridStroke = StrokeStyle(lineWidth: Tokens.Stroke.hairline)
    /// Zero line of a signed series (form): one step stronger than the grid.
    static var zero: Color { Tokens.Colors.tertiary }
    static var label: Color { Tokens.Colors.secondary }
    static let labelFont = Font.caption2.monospacedDigit()
    /// Bar tops: 2 pt (Tokens.Radius.bar).
    static let barRadius: CGFloat = Tokens.Radius.bar

    /// Zone ramp Z1–Z7: one hue, light to dark by intensity (status colours never stand for a zone).
    static let zones: [Color] = [Tokens.Colors.zone1, Tokens.Colors.zone2, Tokens.Colors.zone3, Tokens.Colors.zone4,
                                 Tokens.Colors.zone5, Tokens.Colors.zone6, Tokens.Colors.zone7]
    static func zone(_ index: Int) -> Color { zones[max(0, min(zones.count - 1, index))] }
    /// Easy / Z3 / Z4+ on the same ramp.
    static let bands: [Color] = [Tokens.Colors.zone2, Tokens.Colors.zone4, Tokens.Colors.zone6]

    /// Plain chart title that states the finding of a fitness (CTL) series, oldest value first. Same rule as
    /// `fitnessFinding()` on the web: a change of 3 or more over the series is rising / falling.
    static func fitnessFinding(_ values: [Double]) -> String? {
        guard let first = values.first, let last = values.last, values.count >= 2 else { return nil }
        let d = last - first
        return d >= 3 ? "Your fitness is rising" : d <= -3 ? "Your fitness is falling" : "Your fitness is holding steady"
    }
}

extension View {
    /// Hairline y gridlines, tabular labels in the secondary ink, axis on the leading side.
    func chartYAxisStyle(desiredCount: Int = 4) -> some View {
        chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: desiredCount)) { _ in
                AxisGridLine(stroke: ChartStyle.gridStroke).foregroundStyle(ChartStyle.grid)
                AxisValueLabel().font(ChartStyle.labelFont).foregroundStyle(ChartStyle.label)
            }
        }
    }

    /// No vertical gridlines (time reads from the labels), tabular labels.
    func chartXAxisStyle() -> some View {
        chartXAxis {
            AxisMarks { _ in
                AxisValueLabel().font(ChartStyle.labelFont).foregroundStyle(ChartStyle.label)
            }
        }
    }

    func chartAxesStyle() -> some View { chartXAxisStyle().chartYAxisStyle() }
}
