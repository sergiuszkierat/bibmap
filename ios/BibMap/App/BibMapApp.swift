import SwiftUI

@main
struct BibMapApp: App {
    init() {
        // iOS may relaunch the app in the background while tracking is on: resume immediately.
        Tracker.shared.resumeIfNeeded()
    }

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(Tracker.shared)
                .environmentObject(Uploader.shared)
        }
    }
}
