import CoreLocation
import UIKit

/// Background GPS tracking with the iOS 17+ API:
/// `CLLocationUpdate.liveUpdates` for fixes + `CLBackgroundActivitySession` to keep receiving them in the background.
/// Started only by the athlete tapping Start ("when in use" permission is enough, blue indicator shows).
@MainActor
final class Tracker: ObservableObject {
    static let shared = Tracker()

    @Published private(set) var isTracking = false
    @Published private(set) var lastFix: CLLocation?
    @Published private(set) var keptCount = 0
    @Published private(set) var authorization: CLAuthorizationStatus
    @Published private(set) var config = TrackingConfig.current

    private let manager = CLLocationManager()
    private let delegate = AuthDelegate()
    private var session: CLBackgroundActivitySession?
    private var task: Task<Void, Never>?
    private var lastKept: CLLocation?
    private var lastRawFixDate: Date?
    private var still = StillDetector()
    private var startedAt = Date.distantPast
    /// Set on Start and when the phone moves again after a stop: the next kept fix is uploaded right away.
    private var flushOnNextKept = false

    private enum Keys {
        static let token = "token"
        static let active = "trackingActive"
    }

    var savedToken: String { UserDefaults.standard.string(forKey: Keys.token) ?? "" }

    private init() {
        authorization = manager.authorizationStatus
        manager.delegate = delegate
        delegate.onChange = { [weak self] status in
            Task { @MainActor in self?.authorization = status }
        }
    }

    func requestPermission() {
        manager.requestWhenInUseAuthorization()
    }

    func start(token: String) {
        guard !isTracking else { return }
        UserDefaults.standard.set(token, forKey: Keys.token)
        UserDefaults.standard.set(true, forKey: Keys.active)
        config = TrackingConfig.current
        UIDevice.current.isBatteryMonitoringEnabled = true
        session = CLBackgroundActivitySession()
        lastKept = nil
        lastRawFixDate = nil
        startedAt = Date()
        still = StillDetector()
        // Send the first good fix right away, so the participant sees themselves on the map within seconds.
        flushOnNextKept = true
        keptCount = 0
        isTracking = true
        AppLog.write("START token=\(token) config=\(config.summary) overrides=\(TrackingConfig.hasOverrides) battery=\(batteryText)")
        task = Task { await self.receiveUpdates() }
        Uploader.shared.start()
    }

    func stop() {
        guard isTracking else { return }
        UserDefaults.standard.set(false, forKey: Keys.active)
        task?.cancel()
        task = nil
        session?.invalidate()
        session = nil
        isTracking = false
        storeFinished()
        AppLog.write("STOP kept=\(keptCount) battery=\(batteryText)")
        Uploader.shared.flushNow()
    }

    /// Call on every app launch: if iOS relaunched us in the background while tracking was on,
    /// the background session and the update stream must be recreated right away.
    func resumeIfNeeded() {
        guard UserDefaults.standard.bool(forKey: Keys.active), !savedToken.isEmpty else { return }
        AppLog.write("RESUME after launch (appState=\(UIApplication.shared.applicationState.rawValue))")
        start(token: savedToken)
    }

    private func receiveUpdates() async {
        do {
            for try await update in CLLocationUpdate.liveUpdates(.fitness) {
                if Task.isCancelled { break }
                if Self.isStationary(update) {
                    let location = update.location ?? lastFix
                    if still.systemReportedStill(at: location) {
                        AppLog.write("STATIONARY: iOS paused GPS until the phone moves")
                        storeStationary(location)
                    }
                    continue
                }
                guard let location = update.location else { continue }
                handle(location)
            }
        } catch {
            AppLog.write("liveUpdates error: \(error.localizedDescription)")
        }
        AppLog.write("liveUpdates stream ended")
    }

    private func handle(_ loc: CLLocation) {
        if let prev = lastRawFixDate {
            let gap = loc.timestamp.timeIntervalSince(prev)
            if gap > 60 { AppLog.write("GAP \(Int(gap))s without fixes (accuracy now \(Int(loc.horizontalAccuracy))m)") }
        }
        lastRawFixDate = loc.timestamp
        lastFix = loc

        // Drop fixes taken before Start: iOS hands out a cached location first, which would be older
        // than this session (and older than a previous "finished" marker, so the map would ignore it).
        guard loc.timestamp >= startedAt.addingTimeInterval(-2) else { return }

        // Drop poor fixes, e.g. the first ones after a cold GPS start (can be 100-2000 m off).
        guard loc.horizontalAccuracy >= 0, loc.horizontalAccuracy <= config.maxAccuracyM else { return }

        switch still.add(loc) {
        case .stopped:
            AppLog.write("STATIONARY: within \(Int(StillDetector.radiusM))m for \(Int(StillDetector.after))s")
            storeStationary(loc)
        case .moved:
            AppLog.write("MOVING again")
            // Keep this very fix, without thinning, and send it now.
            lastKept = nil
            flushOnNextKept = true
        case nil:
            break
        }
        // Nothing more until the athlete moves: the map counts "standing for X min" from the last fix.
        if still.isStill { return }

        let battery = UIDevice.current.batteryLevel
        if let kept = lastKept {
            let dt = loc.timestamp.timeIntervalSince(kept.timestamp)
            if dt < config.sampleInterval(batteryLevel: battery) { return }
            // Hardly moving: keep only a heartbeat so the organizer still sees the phone is alive.
            if loc.distance(from: kept) < config.minDistanceM && dt < config.heartbeatSec { return }
        }
        lastKept = loc
        keptCount += 1
        PositionStore.shared.append(
            token: savedToken,
            ts: Int64(loc.timestamp.timeIntervalSince1970 * 1000),
            lat: loc.coordinate.latitude,
            lon: loc.coordinate.longitude,
            acc: loc.horizontalAccuracy,
            speed: loc.speed >= 0 ? loc.speed : nil,
            battery: battery >= 0 ? Double(battery) : nil)
        if flushOnNextKept {
            // Moving again after a stop: tell the organizer now, not at the next regular upload.
            flushOnNextKept = false
            Uploader.shared.flushNow()
        } else {
            Uploader.shared.refreshPending()
        }
    }

    private static func isStationary(_ update: CLLocationUpdate) -> Bool {
        if #available(iOS 18.0, *) { return update.stationary }
        return update.isStationary
    }

    /// Store one fix marked stationary and send it now, so the organizer sees "standing" instead of "no signal".
    /// If it was iOS that reported it, GPS is paused until the phone moves and the app may be suspended meanwhile.
    private func storeStationary(_ loc: CLLocation?) {
        guard let loc else { return }
        let battery = UIDevice.current.batteryLevel
        let now = Date()
        lastKept = loc
        keptCount += 1
        PositionStore.shared.append(
            token: savedToken,
            // timestamped now (not at the last fix) so it is newer than anything already sent
            ts: Int64(max(now, loc.timestamp).timeIntervalSince1970 * 1000),
            lat: loc.coordinate.latitude,
            lon: loc.coordinate.longitude,
            acc: loc.horizontalAccuracy >= 0 ? loc.horizontalAccuracy : nil,
            speed: 0,
            battery: battery >= 0 ? Double(battery) : nil,
            stationary: true)
        Uploader.shared.flushNow()
    }

    /// On Stop: the last known position marked finished, so the organizer sees "finished"
    /// instead of a participant standing still (or lost) forever.
    private func storeFinished() {
        guard let loc = lastFix ?? lastKept else {
            AppLog.write("STOP without any fix: nothing to mark finished")
            return
        }
        let battery = UIDevice.current.batteryLevel
        PositionStore.shared.append(
            token: savedToken,
            // timestamped now so it is the newest position of this participant
            ts: Int64(max(Date(), loc.timestamp).timeIntervalSince1970 * 1000),
            lat: loc.coordinate.latitude,
            lon: loc.coordinate.longitude,
            acc: loc.horizontalAccuracy >= 0 ? loc.horizontalAccuracy : nil,
            speed: nil,
            battery: battery >= 0 ? Double(battery) : nil,
            finished: true)
    }

    private var batteryText: String {
        let b = UIDevice.current.batteryLevel
        return b < 0 ? "?" : "\(Int(b * 100))%"
    }
}

/// CLLocationManager delegate only for authorization changes (fixes come from liveUpdates).
private final class AuthDelegate: NSObject, CLLocationManagerDelegate {
    var onChange: ((CLAuthorizationStatus) -> Void)?
    func locationManagerDidChangeAuthorization(_ manager: CLLocationManager) {
        onChange?(manager.authorizationStatus)
    }
}
