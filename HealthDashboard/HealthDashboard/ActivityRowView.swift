import SwiftUI

struct ActivityRowView: View {
    let activity: Activity

    var body: some View {
        HStack(alignment: .center, spacing: 12) {
            ZStack {
                Circle()
                    .fill(activity.sportColor.opacity(0.18))
                    .frame(width: 42, height: 42)
                Image(systemName: activity.symbol)
                    .foregroundColor(activity.sportColor)
                    .font(.system(size: 18))
            }

            VStack(alignment: .leading, spacing: 3) {
                Text(activity.name ?? sportDisplayName(activity.sport_type))
                    .font(.subheadline.weight(.semibold))
                    .lineLimit(1)
                Text(subtitle)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .lineLimit(1)
                Text(stats)
                    .font(.caption)
                    .foregroundColor(.secondary)
                    .monospacedDigit()
                    .lineLimit(1)
            }

            Spacer(minLength: 4)

            VStack(alignment: .trailing, spacing: 3) {
                if let tss = activity.tss, tss > 0 {
                    Text("\(Int(tss.rounded()))")
                        .font(.subheadline.weight(.semibold))
                        .monospacedDigit()
                    Text(Terms.t("TSS")).font(.caption2).foregroundColor(.secondary)
                }
            }
        }
        .padding(12)
        .background(Palette.cardBackground)
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .opacity(activity.isCommute ? 0.75 : 1)
        .accessibilityElement(children: .combine)
    }

    private var subtitle: String {
        var parts = [Fmt.dayMonth(activity.date)]
        parts.append(sportDisplayName(activity.sport_type))
        if activity.isCommute { parts.append("commute") }
        return parts.joined(separator: " · ")
    }

    private var stats: String {
        var parts: [String] = []
        if activity.distanceKm > 0 { parts.append(String(format: "%.1f km", activity.distanceKm)) }
        if let mt = activity.moving_time, mt > 0 { parts.append(Fmt.duration(mt)) }
        if let e = activity.total_elevation_gain, e > 0 { parts.append(String(format: "%.0f m", e)) }
        if let hr = activity.average_heartrate, hr > 0 { parts.append("♥ \(Int(hr))") }
        if let pace = activity.paceText { parts.append(pace) }          // B85: runs show pace, not watts
        else if let w = activity.average_watts, w > 0, activity.sport_type != "EBikeRide" { parts.append("\(Int(w)) W") }
        return parts.joined(separator: " · ")
    }
}
