import GRDB
import XCTest
@testable import FinchCore

/// The shape check (plans/2026-12-15-contract-and-versions-design.md §6.5), the same cases as
/// the web's contract-shape.test.ts.
final class ContractShapeTests: XCTestCase {
    private func check(_ sql: String) throws -> ContractShape.Check {
        let q = try DatabaseQueue()
        let fp = try q.writeWithoutTransaction { db -> ContractShape.Fingerprint in
            try ContractShape.applyPragmas(db)
            try BaselineSchema.apply(to: db)
            if !sql.isEmpty { try db.execute(sql: sql) }
            return try ContractShape.fingerprint(db)
        }
        return ContractShape.check(fp, against: try ContractShape.shapeAt(Schema.frozenVersion))
    }

    func testAFreshBaselineFileMatchesWithNothingExtra() throws {
        XCTAssertEqual(try check(""), ContractShape.Check())
    }

    func testCommentsAndSpacingNeverCount() throws {
        XCTAssertEqual(try check("""
            DROP INDEX idx_tags_ledger;
            CREATE INDEX idx_tags_ledger   ON tags( ledger_id ) -- a different comment
            ;
            """).differences, [])
    }

    func testNamesEachMissingChangedOrUnknownObject() throws {
        XCTAssertEqual(try check("""
            DROP TRIGGER tr_entry_pending_kind_insert;
            DROP INDEX idx_rules_ledger_active; CREATE INDEX idx_rules_ledger_active ON rules(ledger_id);
            CREATE INDEX idx_mystery ON tags(name);
            CREATE TABLE mystery (x);
            """).differences.sorted(), [
            "index idx_rules_ledger_active differs",
            "missing trigger tr_entry_pending_kind_insert",
            "unknown index idx_mystery",
            "unknown table mystery",
        ])
    }

    func testRefusesUnknownColumnsInEntriesAndCategoriesOnly() throws {
        let r = try check("""
            ALTER TABLE entries ADD COLUMN foo TEXT;
            ALTER TABLE categories ADD COLUMN bar INTEGER DEFAULT 0;
            ALTER TABLE accounts ADD COLUMN opening_balance_base REAL NOT NULL DEFAULT 0;
            ALTER TABLE budgets ADD COLUMN note2 TEXT;
            """)
        XCTAssertEqual(r.differences.sorted(), ["unknown column categories.bar", "unknown column entries.foo"])
        XCTAssertEqual(r.extras.sorted(), ["column accounts.opening_balance_base", "column budgets.note2"])
    }

    func testAllowsTheKnownExtrasByNameOnly() throws {
        let r = try check("""
            CREATE TABLE grdb_migrations (identifier TEXT NOT NULL PRIMARY KEY);
            CREATE TABLE transactions (id TEXT PRIMARY KEY, account_id TEXT, date TEXT);
            CREATE INDEX idx_txn_account_date ON transactions(account_id, date);
            CREATE INDEX idx_txn_not_listed ON transactions(date);
            CREATE VIRTUAL TABLE transactions_fts USING fts5(id UNINDEXED, description);
            """)
        XCTAssertEqual(r.differences, ["unknown index idx_txn_not_listed"])
        XCTAssertEqual(r.extras.sorted(), ["index idx_txn_account_date", "table grdb_migrations",
                                           "table transactions", "table transactions_fts"])
    }
}
