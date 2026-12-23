import Foundation
import UIKit

/// Sends buffered fixes in batches every `uploadIntervalSec`; retries with backoff when offline.
/// The server ignores duplicates (token + ts), so resending after a lost response is safe.
@MainActor
final class Uploader: ObservableObject {
    static let shared = Uploader()

    @Published private(set) var pending = 0
    @Published private(set) var lastUploadAt: Date?
    @Published private(set) var lastError: String?

    private var task: Task<Void, Never>?
    private var uploading = false
    private static let batchSize = 500

    private struct PositionIn: Encodable {
        let ts: Int64, lat: Double, lon: Double
        let acc: Double?, speed: Double?, battery: Double?
        let stationary: Bool
        let finished: Bool
    }
    private struct PositionBatch: Encodable {
        let token: String
        let positions: [PositionIn]
    }

    private init() { refreshPending() }

    func refreshPending() { pending = PositionStore.shared.count() }

    func start() {
        guard task == nil else { return }
        task = Task { await loop() }
    }

    /// Call whenever the app comes to the front: sends what an earlier session could not (e.g. finished without coverage)
    /// and keeps retrying while the app is open. Does not touch GPS.
    func sendLeftovers() {
        refreshPending()
        guard pending > 0 else { return }
        AppLog.write("LEFTOVERS \(pending) buffered, tracking=\(Tracker.shared.isTracking)")
        start()
        flushNow()
    }

    func flushNow() {
        Task { _ = await uploadAll() }
    }

    private func loop() async {
        var backoff: Double = 0
        while !Task.isCancelled {
            let interval = TrackingConfig.current.uploadInterval(batteryLevel: UIDevice.current.batteryLevel)
            try? await Task.sleep(for: .seconds(backoff > 0 ? backoff : interval))
            let ok = await uploadAll()
            backoff = ok ? 0 : min(max(backoff * 2, 10), 300)
            if !Tracker.shared.isTracking && pending == 0 { break }
        }
        task = nil
    }

    /// Uploads until the buffer is empty. Returns false on network/server error (data stays buffered).
    private func uploadAll() async -> Bool {
        guard !uploading else { return true }
        uploading = true
        defer { uploading = false; refreshPending() }

        while true {
            let batch = PositionStore.shared.oldestBatch(limit: Self.batchSize)
            guard let first = batch.first else { return true }
            let body = PositionBatch(
                token: first.token,
                positions: batch.map { PositionIn(ts: $0.ts, lat: $0.lat, lon: $0.lon, acc: $0.acc, speed: $0.speed, battery: $0.battery, stationary: $0.stationary, finished: $0.finished) })
            switch await post(body) {
            case .ok(let accepted):
                PositionStore.shared.delete(ids: batch.map(\.id))
                lastUploadAt = Date()
                lastError = nil
                AppLog.write("UPLOAD ok sent=\(batch.count) accepted=\(accepted)")
            case .rejected(let message):
                // 4xx: the server will never accept this batch; drop it so it does not block the queue.
                PositionStore.shared.delete(ids: batch.map(\.id))
                lastError = message
                AppLog.write("UPLOAD rejected, dropped \(batch.count): \(message)")
            case .failed(let message):
                lastError = message
                AppLog.write("UPLOAD failed (kept \(batch.count)): \(message)")
                return false
            }
        }
    }

    private enum Result { case ok(Int), rejected(String), failed(String) }

    private func post(_ batch: PositionBatch) async -> Result {
        guard let url = URL(string: TrackingConfig.current.serverURL)?.appendingPathComponent("api/positions") else {
            return .failed("invalid serverURL")
        }
        var req = URLRequest(url: url, timeoutInterval: 30)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            req.httpBody = try JSONEncoder().encode(batch)
            let (data, response) = try await URLSession.shared.data(for: req)
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let text = String(data: data, encoding: .utf8) ?? ""
            switch status {
            case 200..<300:
                let accepted = (try? JSONDecoder().decode([String: Int].self, from: data))?["accepted"] ?? -1
                return .ok(accepted)
            case 400..<500: return .rejected("HTTP \(status) \(text)")
            default: return .failed("HTTP \(status) \(text)")
            }
        } catch {
            return .failed(error.localizedDescription)
        }
    }
}
