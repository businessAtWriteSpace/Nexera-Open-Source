import SwiftUI

@main
struct KeynivoWatchApp: App {
    @Environment(\.scenePhase) private var scenePhase
    @StateObject private var vault = WatchVaultModel()

    var body: some Scene {
        WindowGroup {
            WatchVaultView(state: vault.state)
                .onChange(of: scenePhase, initial: true) { _, phase in
                    vault.setVisible(phase == .active)
                }
        }
        .backgroundTask(.watchConnectivity) {
            await vault.finishBackgroundDelivery()
        }
        .backgroundTask(.appRefresh(WatchVaultModel.cloudRefreshID)) {
            await vault.finishCloudRefresh()
        }
    }
}

private struct WatchVaultView: View {
    let state: WatchVaultModel.State
    @State private var pageSelection = WatchPageSelection()

    var body: some View {
        content.onChange(of: visibleIDs, initial: true) { _, ids in
            if let ids { pageSelection.update(ids) }
        }
    }

    private var visibleIDs: [String]? {
        switch state {
        case .vault(let entries): entries.map(\.id)
        case .setup: []
        default: nil
        }
    }

    @ViewBuilder private var content: some View {
        switch state {
        case .loading:
            StatusView(symbol: "lock.shield", title: "Keynivo")
        case .setup:
            StatusView(symbol: "applewatch", title: "Finish setup on your iPhone",
                       detail: "Open Keynivo, then go to Manage account → Apple Watch.")
        case .locked:
            StatusView(symbol: "lock.fill", title: "Unlock your Apple Watch",
                       detail: "Your authenticator codes are protected while the watch is locked.")
        case .unavailable:
            StatusView(symbol: "arrow.triangle.2.circlepath", title: "Sync from your iPhone",
                       detail: "Open Apple Watch settings in Keynivo to sync your codes again.")
        case .vault(let entries):
            if entries.isEmpty {
                StatusView(symbol: "key.fill", title: "No authenticators yet",
                           detail: "Add an authenticator in Keynivo on your iPhone.")
            } else {
                AuthenticatorPages(entries: entries, selection: $pageSelection)
            }
        }
    }
}

private let keynivoGreen = Color(red: 0.329, green: 0.922, blue: 0.698)
// Match the phone app's dark expiry palette in src/theme/tokens.ts.
private let expiringCodeColors = [0xFFC0C7, 0xFFA2AE, 0xFF8295, 0xFF6179, 0xFF425F].map { rgb in
    Color(red: Double((rgb >> 16) & 0xFF) / 255,
          green: Double((rgb >> 8) & 0xFF) / 255,
          blue: Double(rgb & 0xFF) / 255)
}

private func countdownColor(for code: WatchCode?, period: Int) -> Color {
    guard let seconds = code?.secondsRemaining, seconds < period,
          (1...expiringCodeColors.count).contains(seconds) else { return keynivoGreen }
    return expiringCodeColors[expiringCodeColors.count - seconds]
}

private struct StatusView: View {
    let symbol: String
    let title: String
    var detail: String? = nil

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                Image(systemName: symbol)
                    .font(.title3.weight(.semibold))
                    .foregroundStyle(keynivoGreen)
                    .accessibilityHidden(true)
                Text(title)
                    .font(.headline)
                if let detail {
                    Text(detail)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .multilineTextAlignment(.center)
            .frame(maxWidth: .infinity)
            .padding(.horizontal, 6)
            .padding(.top, 12)
        }
    }
}

private struct AuthenticatorPages: View {
    let entries: [WatchAuthenticator]
    @Binding var selection: WatchPageSelection

    @ViewBuilder
    var body: some View {
        if entries.count == 1, let entry = entries.first {
            AuthenticatorCard(entry: entry)
        } else if entries.count <= 5 {
            TabView(selection: currentPage) {
                ForEach(entries) { entry in
                    AuthenticatorCard(entry: entry)
                        .tag(Optional(entry.id))
                }
            }
            .tabViewStyle(.verticalPage)
        } else {
            ScrollView(.vertical) {
                LazyVStack(spacing: 0) {
                    ForEach(entries) { entry in
                        AuthenticatorCard(entry: entry)
                            .containerRelativeFrame([.horizontal, .vertical])
                            .id(entry.id)
                    }
                }
                .scrollTargetLayout()
            }
            .scrollTargetBehavior(.paging)
            .scrollPosition(id: currentPage, anchor: .center)
            .scrollIndicators(.never)
            .safeAreaInset(edge: .bottom, spacing: 0) { pageCounter }
        }
    }

    private var currentPage: Binding<String?> {
        let ids = entries.map(\.id)
        return Binding(get: { selection.preferred(in: ids) }, set: { id in
            // A pager can emit a selection during a reload. Resolve the data change first.
            if selection.ids == ids { selection.select(id) }
        })
    }

    private var pageCounter: some View {
        let currentID = currentPage.wrappedValue
        let index = entries.firstIndex { $0.id == currentID } ?? 0
        return Text("\(index + 1)/\(entries.count)")
            .font(.caption2.monospacedDigit())
            .foregroundStyle(.secondary)
            .padding(.bottom, 2)
            .accessibilityLabel(Text("Service \(index + 1) of \(entries.count)"))
            .accessibilityAdjustableAction { direction in
                switch direction {
                case .increment where index + 1 < entries.count: selection.select(entries[index + 1].id)
                case .decrement where index > 0: selection.select(entries[index - 1].id)
                default: break
                }
            }
    }
}

private struct AuthenticatorCard: View {
    let entry: WatchAuthenticator
    @Environment(\.isLuminanceReduced) private var isLuminanceReduced
    @ScaledMetric(relativeTo: .largeTitle) private var codeSize = 42.0

    var body: some View {
        let now = Date()
        let clockStart = Date(timeIntervalSince1970: now.timeIntervalSince1970.rounded(.down))
        TimelineView(.periodic(from: clockStart, by: 1)) { context in
            let code = isLuminanceReduced ? nil : entry.code(at: context.date)
            ViewThatFits(in: .vertical) {
                card(code: code, serviceLines: 2)
                card(code: code, serviceLines: 1)
            }
        }
        .privacySensitive()
    }

    private func card(code: WatchCode?, serviceLines: Int) -> some View {
        let codeColor = countdownColor(for: code, period: entry.period)
        return VStack(spacing: 0) {
            HStack(alignment: .top, spacing: 6) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(entry.issuer.isEmpty ? "Authenticator" : entry.issuer)
                        .font(.headline)
                        .lineLimit(serviceLines)
                    Text(entry.account)
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .accessibilityElement(children: .combine)

                CountdownRing(code: code, progressColor: codeColor)
            }
            .frame(maxHeight: .infinity, alignment: .top)
            .padding(.top, 6)

            Divider()

            let digits = code?.value ?? String(repeating: "•", count: entry.digits)
            let midpoint = digits.index(digits.startIndex, offsetBy: digits.count / 2)
            Text("\(digits[..<midpoint]) \(digits[midpoint...])")
                .font(.system(size: codeSize, weight: .bold, design: .rounded).monospacedDigit())
                .foregroundStyle(codeColor)
                .lineLimit(1)
                .minimumScaleFactor(0.55)
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .accessibilityLabel(code.map { $0.value.map(String.init).joined(separator: " ") } ?? "Code hidden")
        }
        .padding(.leading, 7)
        .padding(.trailing, 11)
        .padding(.bottom, 4)
    }
}

private struct CountdownRing: View {
    let code: WatchCode?
    let progressColor: Color

    var body: some View {
        ZStack {
            Circle().strokeBorder(keynivoGreen.opacity(0.2), lineWidth: 2)
            Circle()
                .trim(from: 0, to: CGFloat(code?.fractionRemaining ?? 0))
                .stroke(progressColor, style: StrokeStyle(lineWidth: 2, lineCap: .round))
                .rotationEffect(.degrees(-90))
                .padding(1)
            Text(code.map { compactTime($0.secondsRemaining) } ?? "–")
                .font(.caption2.monospacedDigit().weight(.semibold))
                .lineLimit(1)
                .minimumScaleFactor(0.7)
        }
        .frame(width: 35, height: 35)
        .accessibilityLabel("Time remaining")
        .accessibilityValue(code.map { "\($0.secondsRemaining) seconds" } ?? "Hidden")
    }

    private func compactTime(_ seconds: Int) -> String {
        if seconds >= 3_600 { return "\((seconds + 3_599) / 3_600)h" }
        if seconds >= 60 { return "\((seconds + 59) / 60)m" }
        return "\(seconds)s"
    }
}
