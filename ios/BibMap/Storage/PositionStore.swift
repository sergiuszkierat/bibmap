import Foundation
import SQLite3

/// A fix waiting to be uploaded.
struct StoredFix {
    let id: Int64
    let token: String
    let ts: Int64          // epoch ms
    let lat: Double
    let lon: Double
    let acc: Double?
    let speed: Double?
    let battery: Double?
    let stationary: Bool
    let finished: Bool
}

/// Durable buffer: every kept fix is written to SQLite first and deleted only after the server accepted it.
/// Survives no coverage, app kills and reboots. Plain SQLite3 C API to avoid dependencies.
final class PositionStore {
    static let shared = PositionStore()

    private var db: OpaquePointer?
    private let queue = DispatchQueue(label: "PositionStore")
    private static let transient = unsafeBitCast(-1, to: sqlite3_destructor_type.self)

    private init() {
        let dir = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let path = dir.appendingPathComponent("positions.sqlite").path
        guard sqlite3_open(path, &db) == SQLITE_OK else {
            AppLog.write("STORE open failed: \(String(cString: sqlite3_errmsg(db)))")
            return
        }
        exec("""
            create table if not exists fixes (
              id integer primary key autoincrement,
              token text not null,
              ts integer not null,
              lat real not null, lon real not null,
              acc real, speed real, battery real)
            """)
        // Added after the first version; fails harmlessly ("duplicate column") when already there.
        sqlite3_exec(db, "alter table fixes add column stationary integer not null default 0", nil, nil, nil)
        sqlite3_exec(db, "alter table fixes add column finished integer not null default 0", nil, nil, nil)
    }

    func append(token: String, ts: Int64, lat: Double, lon: Double, acc: Double?, speed: Double?, battery: Double?,
                stationary: Bool = false, finished: Bool = false) {
        queue.sync {
            var st: OpaquePointer?
            let sql = "insert into fixes (token, ts, lat, lon, acc, speed, battery, stationary, finished) values (?, ?, ?, ?, ?, ?, ?, ?, ?)"
            guard sqlite3_prepare_v2(db, sql, -1, &st, nil) == SQLITE_OK else { return logError("prepare insert") }
            defer { sqlite3_finalize(st) }
            sqlite3_bind_text(st, 1, token, -1, Self.transient)
            sqlite3_bind_int64(st, 2, ts)
            sqlite3_bind_double(st, 3, lat)
            sqlite3_bind_double(st, 4, lon)
            bindOptional(st, 5, acc)
            bindOptional(st, 6, speed)
            bindOptional(st, 7, battery)
            sqlite3_bind_int(st, 8, stationary ? 1 : 0)
            sqlite3_bind_int(st, 9, finished ? 1 : 0)
            if sqlite3_step(st) != SQLITE_DONE { logError("insert") }
        }
    }

    /// Oldest buffered fixes of the oldest token (a batch never mixes participants).
    func oldestBatch(limit: Int) -> [StoredFix] {
        queue.sync {
            var st: OpaquePointer?
            let sql = """
                select id, token, ts, lat, lon, acc, speed, battery, stationary, finished from fixes
                where token = (select token from fixes order by id limit 1)
                order by id limit ?
                """
            guard sqlite3_prepare_v2(db, sql, -1, &st, nil) == SQLITE_OK else { logError("prepare select"); return [] }
            defer { sqlite3_finalize(st) }
            sqlite3_bind_int(st, 1, Int32(limit))
            var out: [StoredFix] = []
            while sqlite3_step(st) == SQLITE_ROW {
                out.append(StoredFix(
                    id: sqlite3_column_int64(st, 0),
                    token: String(cString: sqlite3_column_text(st, 1)),
                    ts: sqlite3_column_int64(st, 2),
                    lat: sqlite3_column_double(st, 3),
                    lon: sqlite3_column_double(st, 4),
                    acc: optionalDouble(st, 5),
                    speed: optionalDouble(st, 6),
                    battery: optionalDouble(st, 7),
                    stationary: sqlite3_column_int(st, 8) != 0,
                    finished: sqlite3_column_int(st, 9) != 0))
            }
            return out
        }
    }

    func delete(ids: [Int64]) {
        guard !ids.isEmpty else { return }
        queue.sync { exec("delete from fixes where id in (\(ids.map(String.init).joined(separator: ",")))") }
    }

    func count() -> Int {
        queue.sync {
            var st: OpaquePointer?
            guard sqlite3_prepare_v2(db, "select count(*) from fixes", -1, &st, nil) == SQLITE_OK else { return 0 }
            defer { sqlite3_finalize(st) }
            return sqlite3_step(st) == SQLITE_ROW ? Int(sqlite3_column_int64(st, 0)) : 0
        }
    }

    // MARK: - helpers (call on `queue`)

    private func exec(_ sql: String) {
        if sqlite3_exec(db, sql, nil, nil, nil) != SQLITE_OK { logError("exec") }
    }

    private func bindOptional(_ st: OpaquePointer?, _ idx: Int32, _ v: Double?) {
        if let v { sqlite3_bind_double(st, idx, v) } else { sqlite3_bind_null(st, idx) }
    }

    private func optionalDouble(_ st: OpaquePointer?, _ idx: Int32) -> Double? {
        sqlite3_column_type(st, idx) == SQLITE_NULL ? nil : sqlite3_column_double(st, idx)
    }

    private func logError(_ what: String) {
        AppLog.write("STORE \(what) failed: \(String(cString: sqlite3_errmsg(db)))")
    }
}
