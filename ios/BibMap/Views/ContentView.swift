import CoreLocation
import SwiftUI

struct ContentView: View {
    @EnvironmentObject private var tracker: Tracker
    @EnvironmentObject private var uploader: Uploader
    @State private var token = Tracker.shared.savedToken
    @State private var confirmStop = false
    @State private var showDebug = false

    var body: some View {
        NavigationStack {
            Group {
                if tracker.isTracking { trackingView } else { joinView }
            }
            .padding()
            .navigationTitle("BibMap")
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    ShareLink(item: AppLog.fileURL) { Image(systemName: "doc.text") }
                }
                #if DEBUG
                ToolbarItem(placement: .topBarTrailing) {
                    Button { showDebug = true } label: { Image(systemName: "gearshape") }
                }
                #endif
            }
            .sheet(isPresented: $showDebug) { DebugSettingsView() }
        }
        .onAppear {
            if tracker.authorization == .notDetermined { tracker.requestPermission() }
        }
    }

    // MARK: - Join

    private var joinView: some View {
        VStack(spacing: 20) {
            Spacer()
            TextField("Kod uczestnika", text: $token)
                .textInputAutocapitalization(.characters)
                .autocorrectionDisabled()
                .font(.title2.monospaced())
                .multilineTextAlignment(.center)
                .padding()
                .background(.quaternary, in: RoundedRectangle(cornerRadius: 12))

            permissionInfo

            Button {
                tracker.start(token: token.trimmingCharacters(in: .whitespaces))
            } label: {
                Text("Start").font(.title.bold()).frame(maxWidth: .infinity).padding()
            }
            .buttonStyle(.borderedProminent)
            .tint(.green)
            .disabled(!canStart)

            Text("Konfiguracja: \(TrackingConfig.current.summary)")
                .font(.caption).foregroundStyle(.secondary)
            Spacer()
        }
    }

    private var canStart: Bool {
        let t = token.trimmingCharacters(in: .whitespaces)
        let allowed = CharacterSet.alphanumerics.union(CharacterSet(charactersIn: "-_"))
        let authorized = tracker.authorization == .authorizedWhenInUse || tracker.authorization == .authorizedAlways
        return authorized && !t.isEmpty && t.count <= 64 && t.unicodeScalars.allSatisfy(allowed.contains)
    }

    @ViewBuilder private var permissionInfo: some View {
        switch tracker.authorization {
        case .notDetermined:
            Button("Zezwól na lokalizację") { tracker.requestPermission() }
        case .denied, .restricted:
            VStack(spacing: 8) {
                Text("Brak dostępu do lokalizacji.").foregroundStyle(.red)
                Button("Otwórz Ustawienia") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
                }
            }
        default:
            // Says plainly that nothing is tracked here: a green "location OK" looked like tracking was on.
            VStack(spacing: 6) {
                Label("Śledzenie wyłączone", systemImage: "location.slash").font(.headline)
                if uploader.pending > 0 {
                    Text("Czekają na wysłanie: \(uploader.pending). Nie zamykaj aplikacji, dopóki nie wrócisz do zasięgu.")
                        .font(.footnote.bold()).foregroundStyle(.orange).multilineTextAlignment(.center)
                } else {
                    Text("Aplikacja nie pobiera teraz lokalizacji. Możesz ją zamknąć. Śledzenie zacznie się dopiero po naciśnięciu Start.")
                        .font(.footnote).foregroundStyle(.secondary).multilineTextAlignment(.center)
                }
            }
        }
    }

    // MARK: - Tracking

    private var trackingView: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Circle().fill(.green).frame(width: 12, height: 12)
                Text("Nadaję jako \(tracker.savedToken)").font(.title3.bold())
            }
            Text("Konfiguracja: \(tracker.config.summary)").font(.caption).foregroundStyle(.secondary)

            GroupBox("GPS") {
                if let fix = tracker.lastFix {
                    row("Ostatni odczyt", fix.timestamp.formatted(date: .omitted, time: .standard))
                    row("Dokładność", "\(Int(fix.horizontalAccuracy)) m")
                } else {
                    row("Ostatni odczyt", "czekam na GPS…")
                }
                row("Zapisane pozycje", "\(tracker.keptCount)")
            }

            GroupBox("Wysyłka") {
                row("W buforze", "\(uploader.pending)")
                row("Ostatnia wysyłka", uploader.lastUploadAt?.formatted(date: .omitted, time: .standard) ?? "–")
                if let err = uploader.lastError {
                    Text(err).font(.caption).foregroundStyle(.red).lineLimit(3)
                }
                Button("Wyślij teraz") { uploader.flushNow() }.padding(.top, 4)
            }

            Spacer()

            Button(role: .destructive) { confirmStop = true } label: {
                Text("Zakończ śledzenie").font(.title2.bold()).frame(maxWidth: .infinity).padding()
            }
            .buttonStyle(.bordered)
            .confirmationDialog("Zakończyć śledzenie?", isPresented: $confirmStop, titleVisibility: .visible) {
                Button("Zakończ", role: .destructive) { tracker.stop() }
            }

            Text("Śledzenie działa też przy zablokowanym ekranie i w innych aplikacjach. Wyłącza je tylko ten przycisk.")
                .font(.footnote).foregroundStyle(.secondary)
        }
    }

    private func row(_ label: String, _ value: String) -> some View {
        HStack {
            Text(label).foregroundStyle(.secondary)
            Spacer()
            Text(value).monospacedDigit()
        }
    }
}
