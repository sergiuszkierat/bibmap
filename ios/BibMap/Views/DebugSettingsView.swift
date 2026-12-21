#if DEBUG
import SwiftUI

/// Debug-only screen: override TrackingConfig.plist values without rebuilding.
/// Changes apply from the next Start.
struct DebugSettingsView: View {
    @Environment(\.dismiss) private var dismiss
    @State private var cfg = TrackingConfig.current

    var body: some View {
        NavigationStack {
            Form {
                Section("Serwer") {
                    TextField("serverURL", text: $cfg.serverURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                Section {
                    stepper("Próbkowanie", value: $cfg.sampleIntervalSec, range: 1...600, step: 5, unit: "s")
                    stepper("Wysyłka", value: $cfg.uploadIntervalSec, range: 5...1800, step: 15, unit: "s")
                    stepper("Min. dystans", value: $cfg.minDistanceM, range: 0...200, step: 5, unit: "m")
                    stepper("Heartbeat na postoju", value: $cfg.heartbeatSec, range: 30...1800, step: 30, unit: "s")
                    stepper("Maks. niedokładność", value: $cfg.maxAccuracyM, range: 10...500, step: 10, unit: "m")
                } header: {
                    Text("Śledzenie")
                } footer: {
                    Text("Na iOS próbkowanie tylko przerzedza odczyty w aplikacji – GPS i tak pracuje. Baterię oszczędza głównie rzadsza wysyłka.")
                }
                Section("Niska bateria") {
                    stepper("Próg", value: $cfg.lowBatteryPercent, range: 0...100, step: 5, unit: "%")
                    stepper("Próbkowanie", value: $cfg.lowBatterySampleSec, range: 1...1800, step: 10, unit: "s")
                    stepper("Wysyłka", value: $cfg.lowBatteryUploadSec, range: 5...3600, step: 30, unit: "s")
                }
                Section {
                    Button("Przywróć domyślne (plist)") { cfg = TrackingConfig.defaults }
                    Button("Wyczyść log", role: .destructive) { AppLog.clear() }
                } footer: {
                    Text("Zmiany działają od następnego Startu.")
                }
            }
            .navigationTitle("Debug")
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Anuluj") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    Button("Zapisz") {
                        TrackingConfig.saveOverrides(cfg)
                        AppLog.write("CONFIG saved \(cfg.summary) server=\(cfg.serverURL)")
                        dismiss()
                    }
                }
            }
        }
    }

    private func stepper(_ title: String, value: Binding<Double>, range: ClosedRange<Double>, step: Double, unit: String) -> some View {
        Stepper(value: value, in: range, step: step) {
            HStack {
                Text(title)
                Spacer()
                Text("\(Int(value.wrappedValue)) \(unit)").monospacedDigit().foregroundStyle(.secondary)
            }
        }
    }
}
#endif
