import SwiftUI
import WidgetKit

private struct LaunchEntry: TimelineEntry {
    let date: Date
}

private struct LaunchProvider: TimelineProvider {
    func placeholder(in context: Context) -> LaunchEntry {
        LaunchEntry(date: .now)
    }

    func getSnapshot(in context: Context, completion: @escaping (LaunchEntry) -> Void) {
        completion(placeholder(in: context))
    }

    func getTimeline(in context: Context, completion: @escaping (Timeline<LaunchEntry>) -> Void) {
        completion(Timeline(entries: [placeholder(in: context)], policy: .never))
    }
}

private struct LaunchView: View {
    @Environment(\.widgetFamily) private var family

    var body: some View {
        Group {
            if family == .accessoryCircular {
                Image(systemName: "key.fill")
                    .font(.title2)
                    .accessibilityLabel("Keynivo")
            } else {
                Label("Keynivo", systemImage: "key.fill")
            }
        }
        .containerBackground(for: .widget) {
            Color.clear
        }
    }
}

@main
struct KeynivoWatchComplication: Widget {
    var body: some WidgetConfiguration {
        StaticConfiguration(kind: "KeynivoLaunch", provider: LaunchProvider()) { _ in
            LaunchView()
        }
        .configurationDisplayName("Keynivo")
        .description("Open Keynivo on your Apple Watch.")
        .supportedFamilies([.accessoryCircular, .accessoryInline, .accessoryRectangular])
    }
}
