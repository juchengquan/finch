import GRDB
import XCTest
@testable import FinchCore

/// The per-step shape harness on every committed era, FinchCore side
/// (plans/2026-12-15-contract-and-versions-design.md §5.1.1, §5.3). It runs on BOTH
/// post-frozen states of each era (the web's and FinchCore's) and compares with the
/// manifest the web wrote, so the steps, the dump and the re-derive are equal across the
/// engines. The freshness of the committed iOS post-frozen files is `swift run contract-eras --check`.
final class ContractErasTests: XCTestCase {
    private let regenerate = "cd ios && swift run contract-eras; cd frontend && bun scripts/write-contract-fixtures.ts"

    func testEveryCommittedEraKeepsTheRulesAndMatchesTheManifest() throws {
        let manifest = try XCTUnwrap(ContractFixtures.json("fixtures/eras/manifest.json") as? [String: Any])
        let eras = try XCTUnwrap(manifest["eras"] as? [String: Any])
        let names = try ContractEras.eraNames(in: ContractFixtures.eras)
        XCTAssertGreaterThanOrEqual(names.count, 9)
        XCTAssertEqual(Set(eras.keys), Set(names))
        XCTAssertEqual(manifest["now"] as? String, ContractShape.harnessNow)
        XCTAssertEqual(manifest["instance_id"] as? String, ContractShape.harnessInstanceId)
        for era in names {
            for kind in ContractEras.postFrozenKinds {
                let file = ContractFixtures.eras.appendingPathComponent("\(era).\(kind).sqlite3")
                let result = try ContractEras.runHarness(postFrozen: file)
                XCTAssertEqual(result.problems, [], "\(era) \(kind)")
                let want = try XCTUnwrap((eras[era] as? [String: Any])?[kind] as? [String: [String: String]], "\(era) \(kind)")
                XCTAssertEqual(Set(result.versions.keys), Set([Schema.frozenVersion] + ContractSteps.all.map(\.version)))
                for (v, h) in result.versions {
                    XCTAssertEqual(h.dump, want[v]?["dump"], "\(era) \(kind) \(v) dump; \(regenerate)")
                    XCTAssertEqual(h.rederive, want[v]?["rederive"], "\(era) \(kind) \(v) re-derive; \(regenerate)")
                }
                let committed = try ContractFixtures.text("fixtures/eras/\(era).\(kind).after.dump")
                XCTAssertTrue(result.finalDump == committed, "\(era).\(kind).after.dump differs from FinchCore's dump; \(regenerate)")
            }
        }
    }

    /// A pending row's pending_kind depends on "today"; dated before 2000 or after 2090 it
    /// is the same whatever day the tests run (§5.3).
    func testEveryPendingRowIsDatedOutsideTheTestWindow() throws {
        for era in try ContractEras.eraNames(in: ContractFixtures.eras) {
            for suffix in ["", ".web-post-frozen", ".ios-post-frozen"] {
                let file = ContractFixtures.eras.appendingPathComponent("\(era)\(suffix).sqlite3")
                var config = Configuration()
                config.readonly = true
                let q = try DatabaseQueue(path: file.path, configuration: config)
                let inside = try q.read {
                    try String.fetchAll($0, sql: """
                        SELECT id || ' ' || date FROM entries
                         WHERE status = 'pending' AND date >= '2000-01-01' AND date <= '2090-12-31'
                        """)
                }
                try q.close()
                XCTAssertEqual(inside, [], file.lastPathComponent)
            }
        }
    }
}
