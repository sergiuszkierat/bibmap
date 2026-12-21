import Foundation

/// Tracking settings: defaults from TrackingConfig.plist, optionally overridden on the Debug screen.
struct TrackingConfig: Codable, Equatable {
    var serverURL: String
    var sampleIntervalSec: Double
    var uploadIntervalSec: Double
    var minDistanceM: Double
    var heartbeatSec: Double
    var maxAccuracyM: Double
    var lowBatteryPercent: Double
    var lowBatterySampleSec: Double
    var lowBatteryUploadSec: Double

    static let defaults: TrackingConfig = {
        guard let url = Bundle.main.url(forResource: "TrackingConfig", withExtension: "plist"),
              let data = try? Data(contentsOf: url),
              let cfg = try? PropertyListDecoder().decode(TrackingConfig.self, from: data)
        else { fatalError("TrackingConfig.plist is missing or invalid") }
        return cfg
    }()

    private static let overridesKey = "trackingConfigOverrides"

    /// The settings in force: Debug-screen overrides if saved, otherwise the plist defaults.
    static var current: TrackingConfig {
        if let data = UserDefaults.standard.data(forKey: overridesKey),
           let cfg = try? JSONDecoder().decode(TrackingConfig.self, from: data) {
            return cfg
        }
        return defaults
    }

    static var hasOverrides: Bool { UserDefaults.standard.data(forKey: overridesKey) != nil }

    static func saveOverrides(_ cfg: TrackingConfig) {
        if cfg == defaults {
            resetOverrides()
        } else if let data = try? JSONEncoder().encode(cfg) {
            UserDefaults.standard.set(data, forKey: overridesKey)
        }
    }

    static func resetOverrides() {
        UserDefaults.standard.removeObject(forKey: overridesKey)
    }

    /// Low battery switches to the slower profile. `batteryLevel` is 0...1, or negative when unknown.
    func isLowBattery(_ batteryLevel: Float) -> Bool {
        batteryLevel >= 0 && Double(batteryLevel) * 100 < lowBatteryPercent
    }

    func sampleInterval(batteryLevel: Float) -> Double {
        isLowBattery(batteryLevel) ? lowBatterySampleSec : sampleIntervalSec
    }

    func uploadInterval(batteryLevel: Float) -> Double {
        isLowBattery(batteryLevel) ? lowBatteryUploadSec : uploadIntervalSec
    }

    /// Short label shown on screen and written to the log, e.g. "20s/60s d10m acc50m".
    var summary: String {
        "\(Int(sampleIntervalSec))s/\(Int(uploadIntervalSec))s d\(Int(minDistanceM))m acc\(Int(maxAccuracyM))m"
    }
}
