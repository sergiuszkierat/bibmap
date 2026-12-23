import CoreLocation

/// Decides from the fixes alone whether the athlete is standing still.
/// iOS has its own `stationary` flag, but it needs the phone itself to lie still: an athlete who stops with the phone
/// in a pocket may never get it (seen on the 2026-12-23 run: over 3 minutes of standing, not reported).
///
/// The limits are constants on purpose: a new key in TrackingConfig would make settings already saved on the Debug
/// screen undecodable, and the phone would silently go back to the default server address.
struct StillDetector {
    enum Change { case stopped, moved }

    static let after: TimeInterval = 90
    static let radiusM: CLLocationDistance = 15

    private(set) var isStill = false
    /// Where the athlete was when the current "no real movement" period began.
    private var anchor: CLLocation?

    /// Feed every fix that is accurate enough. Returns a value only when the state changes.
    mutating func add(_ loc: CLLocation) -> Change? {
        guard let anchor else {
            self.anchor = loc
            guard isStill else { return nil }
            isStill = false
            return .moved
        }
        let distance = loc.distance(from: anchor)
        if isStill {
            // Leaving needs more than the error of the fix, so GPS drift does not flip the state back and forth.
            guard distance > Self.radiusM + max(0, loc.horizontalAccuracy) else { return nil }
            isStill = false
            self.anchor = loc
            return .moved
        }
        if distance > Self.radiusM {
            self.anchor = loc
            return nil
        }
        guard loc.timestamp.timeIntervalSince(anchor.timestamp) >= Self.after else { return nil }
        isStill = true
        return .stopped
    }

    /// iOS reported `stationary` itself. Returns true when that is news.
    mutating func systemReportedStill(at loc: CLLocation?) -> Bool {
        guard !isStill else { return false }
        isStill = true
        anchor = loc
        return true
    }
}
