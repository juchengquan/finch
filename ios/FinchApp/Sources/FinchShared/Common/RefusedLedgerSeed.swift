#if DEBUG
import Foundation
import FinchCore
import GRDB

/// Ledger files this build refuses (version-checks design §2.1, §2.3), made on
/// demand: for the unit tests, and for `-plantRefusedLedger YES`, which plants one
/// as the live file so a UI test can reach the refused state.
///
/// DEBUG only. Never compiled into a build anyone installs.
enum RefusedLedgerSeed {

    /// A version above any this build reads.
    static let tooNewVersion = "2099-01-01T00:00:00Z"

    enum Kind: String {
        /// A ledger stamped by a finch newer than this one: `needsNewerApp`.
        case needsNewerApp
        /// A version field that isn't a version: `unreadableVersion`.
        case unreadableVersion
        /// `categories` without its `system` column: `predatesDoubleEntry`.
        case predatesDoubleEntry
    }

    /// Write a refused ledger of `kind` at `url`, replacing what is there. The newer
    /// ledger is this build's own schema with the two version columns a newer build
    /// adds (design §1.1), stamped above `Schema.version`, so it is a real ledger in
    /// every other respect.
    static func plant(_ kind: Kind, at url: URL) throws {
        let fm = FileManager.default
        for sfx in ["", "-wal", "-shm", "-journal"] { try? fm.removeItem(atPath: url.path + sfx) }
        try fm.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        let q = try DatabaseQueue(path: url.path)
        switch kind {
        case .needsNewerApp:
            try Migrations.runAll(on: q)
            try q.write { db in
                try db.execute(sql: "ALTER TABLE db_metadata ADD COLUMN contract_version TEXT")
                try db.execute(sql: "ALTER TABLE db_metadata ADD COLUMN min_reader_version TEXT")
                try db.execute(sql: """
                    UPDATE db_metadata SET schema_version = ?, contract_version = ?, min_reader_version = ?
                     WHERE id = 1
                    """, arguments: [tooNewVersion, tooNewVersion, tooNewVersion])
            }
        case .unreadableVersion:
            try Migrations.runAll(on: q)
            try q.write { try $0.execute(sql: "UPDATE db_metadata SET schema_version = 'next week' WHERE id = 1") }
        case .predatesDoubleEntry:
            try q.write { try $0.execute(sql: "CREATE TABLE categories (id TEXT PRIMARY KEY, name TEXT)") }
        }
        try q.close()
    }
}
#endif
