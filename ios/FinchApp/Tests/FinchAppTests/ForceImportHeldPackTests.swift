import XCTest
import Combine
import UIKit
import FinchCore
@testable import FinchApp

/// Force import swaps in the pack the audit rejected, held since that import. An
/// import that failed before the audit (a pack needing a newer finch, one that
/// couldn't be migrated, one that isn't a pack) left the earlier one held, so Force
/// import swapped in an older backup than the one just tried (#897). Starting any
/// import now lets the held pack go, and the About screen offers Force import only
/// while one is held.
@MainActor
final class ForceImportHeldPackTests: XCTestCase {

    private var live: URL { FinchStore.dataDirectory.appendingPathComponent("finch.sqlite3") }

    private func fixture(_ name: String) throws -> Data {
        try Data(contentsOf: try XCTUnwrap(Bundle(for: Self.self).url(
            forResource: name, withExtension: "finch", subdirectory: "Fixtures/roundtrip")))
    }

    /// This run's staging folders. Not the whole root: the test host's own launch
    /// removes earlier runs' folders in the background, while these tests run.
    private func staged() -> Set<String> {
        let root = FinchStore.importStagingRoot
        return Set(((try? FileManager.default.contentsOfDirectory(atPath: root.path)) ?? [])
            .filter { $0.hasPrefix(FinchStore.stagingRun + "-") })
    }

    /// A pack a newer finch exported: refused before the audit.
    private func tooNewPack() throws -> Data {
        let url = FileManager.default.temporaryDirectory.appendingPathComponent("too-new-\(UUID().uuidString).sqlite3")
        defer { for s in ["", "-wal", "-shm", "-journal"] { try? FileManager.default.removeItem(atPath: url.path + s) } }
        try RefusedLedgerSeed.plant(.needsNewerApp, at: url)
        return try Pack.build(.init(
            dbBytes: try Data(contentsOf: url),
            meta: .init(appVersion: "9", schemaVersion: RefusedLedgerSeed.tooNewVersion,
                        exportedAt: "2099-01-01T00:00:00Z", exportedFrom: nil, rowCounts: [:],
                        packFormatVersion: "2"))).bytes
    }

    /// A pack whose database SQLite can't open: fails as a migration failure.
    private func unmigratablePack() throws -> Data {
        try Pack.build(.init(dbBytes: Data(repeating: 0x42, count: 8192),
                             meta: .init(appVersion: "9", schemaVersion: Schema.version,
                                         exportedAt: "2099-01-01T00:00:00Z", exportedFrom: nil,
                                         rowCounts: [:]))).bytes
    }

    /// A store with the sample ledger live, then the dirty pack rejected by the audit
    /// and held. Returns the held pack's staging folder.
    private func storeHoldingARejectedPack() async throws -> (FinchStore, held: URL) {
        let store = FinchStore()
        try await store.loadPack(from: try fixture("sample"))
        do {
            try await store.loadPack(from: try fixture("dirty"))
            XCTFail("expected the audit gate to stop the import")
        } catch PackError.auditFailed {}
        let held = try XCTUnwrap(store.pendingRejected, "the rejected pack is held").stagedDB
        return (store, held.deletingLastPathComponent())
    }

    /// Force import swaps nothing: the same connection, the same file.
    private func assertForceImportSwapsNothing(_ store: FinchStore,
                                               file: StaticString = #filePath, line: UInt = #line) throws {
        let q = store.dbQueue
        let before = FileManager.default.contents(atPath: live.path)
        try store.forceImportCurrentPack()
        XCTAssertTrue(store.dbQueue === q, "the live connection is the same", file: file, line: line)
        XCTAssertEqual(FileManager.default.contents(atPath: live.path), before, "the live file is untouched",
                       file: file, line: line)
    }

    // MARK: - The held pack

    func test_aRejectedPackFollowedByNothingIsStillOffered() async throws {
        let before = staged()
        let (store, held) = try await storeHoldingARejectedPack()
        XCTAssertTrue(FileManager.default.fileExists(atPath: held.path), "its staging folder is kept")
        XCTAssertEqual(staged().subtracting(before), [held.lastPathComponent])

        try store.forceImportCurrentPack()

        XCTAssertEqual(store.auditProblems.isEmpty, false, "the rejected pack was forced in, problems and all")
        XCTAssertNil(store.pendingRejected)
        XCTAssertEqual(staged(), before)
    }

    /// The issue's case: pack A rejected by the audit, then pack B refused as too new.
    func test_aPackRefusedAsTooNewLetsTheEarlierRejectedPackGo() async throws {
        let before = staged()
        let (store, held) = try await storeHoldingARejectedPack()

        do {
            try await store.loadPack(from: try tooNewPack())
            XCTFail("expected the import to be refused")
        } catch let e as ImportRefused {
            XCTAssertEqual(e.refusal, .needsNewerApp(floor: RefusedLedgerSeed.tooNewVersion))
        }

        XCTAssertNil(store.pendingRejected, "Force import is no longer offered")
        XCTAssertFalse(FileManager.default.fileExists(atPath: held.path), "the held pack's folder is removed")
        XCTAssertEqual(staged(), before)
        try assertForceImportSwapsNothing(store)
    }

    func test_aPackThatCantBeMigratedLetsTheEarlierRejectedPackGo() async throws {
        let before = staged()
        let (store, held) = try await storeHoldingARejectedPack()

        do {
            try await store.loadPack(from: try unmigratablePack())
            XCTFail("expected the import to fail")
        } catch {
            guard case PackError.migrationFailed = error else { return XCTFail("\(error)") }
        }

        XCTAssertNil(store.pendingRejected)
        XCTAssertFalse(FileManager.default.fileExists(atPath: held.path))
        XCTAssertEqual(staged(), before)
        try assertForceImportSwapsNothing(store)
    }

    func test_aFileThatIsntAPackLetsTheEarlierRejectedPackGo() async throws {
        let before = staged()
        let (store, held) = try await storeHoldingARejectedPack()

        do {
            try await store.loadPack(from: Data("not a pack".utf8))
            XCTFail("expected the import to fail")
        } catch {}

        XCTAssertNil(store.pendingRejected)
        XCTAssertFalse(FileManager.default.fileExists(atPath: held.path))
        XCTAssertEqual(staged(), before)
        try assertForceImportSwapsNothing(store)
    }

    /// A clean import already let the held pack go, but left its staging folder.
    func test_aCleanImportLetsTheEarlierRejectedPackGo_folderAndAll() async throws {
        let before = staged()
        let (store, held) = try await storeHoldingARejectedPack()

        try await store.loadPack(from: try fixture("sample"))

        XCTAssertNil(store.pendingRejected)
        XCTAssertFalse(FileManager.default.fileExists(atPath: held.path))
        XCTAssertEqual(staged(), before)
    }

    /// A second rejected pack is the one held; the first one's folder goes.
    func test_aSecondRejectedPackIsTheOneHeld() async throws {
        let before = staged()
        let (store, first) = try await storeHoldingARejectedPack()

        do {
            try await store.loadPack(from: try fixture("dirty"))
            XCTFail("expected the audit gate to stop the import")
        } catch PackError.auditFailed {}

        let second = try XCTUnwrap(store.pendingRejected).stagedDB.deletingLastPathComponent()
        XCTAssertNotEqual(second, first)
        XCTAssertFalse(FileManager.default.fileExists(atPath: first.path))
        XCTAssertEqual(staged().subtracting(before), [second.lastPathComponent])
        try store.forceImportCurrentPack()
        XCTAssertEqual(staged(), before)
    }

    /// The held pack goes when the import starts, not when it fails: while an import
    /// runs, there is nothing to force.
    func test_theHeldPackGoesWhenAnImportStarts() async throws {
        let (store, _) = try await storeHoldingARejectedPack()
        var heldWhenStarted: [Bool] = []
        let c = store.$isImporting.sink { [unowned store] importing in
            if importing { heldWhenStarted.append(store.pendingRejected != nil) }
        }
        defer { c.cancel() }

        try await store.loadPack(from: try fixture("sample"))

        XCTAssertEqual(heldWhenStarted, [false])
    }

    // MARK: - The About screen

    private func sections(_ vc: AboutSettingsVC) -> [AboutSettingsVC.SectionID] {
        vc.dataSource.snapshot().sectionIdentifiers
    }

    func test_theAboutScreenOffersForceImportOnlyWhileAPackIsHeld() async throws {
        let store = FinchStore()
        try await store.loadPack(from: try fixture("sample"))
        let vc = AboutSettingsVC(store: store)
        vc.loadViewIfNeeded()
        XCTAssertFalse(sections(vc).contains(.forceImport), "nothing is held")

        do {
            try await store.loadPack(from: try fixture("dirty"))
            XCTFail("expected the audit gate to stop the import")
        } catch PackError.auditFailed {}
        try await Task.sleep(for: .milliseconds(200))   // lets the coalesced rebuild run
        XCTAssertTrue(sections(vc).contains(.forceImport), "the rejected pack is offered")
        XCTAssertEqual(vc.dataSource.snapshot().itemIdentifiers(inSection: .forceImport),
                       [AboutSettingsVC.forceImportID])

        do {
            try await store.loadPack(from: try tooNewPack())
            XCTFail("expected the import to be refused")
        } catch is ImportRefused {}
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(sections(vc).contains(.forceImport), "a later refused import took it away")
    }

    /// The screen follows the held pack itself, not whatever else an import happens
    /// to change on the way.
    func test_theScreenFollowsTheHeldPackItself() async throws {
        let store = FinchStore()
        try await store.loadPack(from: try fixture("sample"))
        let vc = AboutSettingsVC(store: store)
        vc.loadViewIfNeeded()
        defer { store.pendingRejected = nil }

        store.pendingRejected = .init(stagedDB: URL(fileURLWithPath: "/nowhere/finch.sqlite3"),
                                      stagedAttachments: nil, problems: [])
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertTrue(sections(vc).contains(.forceImport))

        store.pendingRejected = nil
        try await Task.sleep(for: .milliseconds(200))
        XCTAssertFalse(sections(vc).contains(.forceImport))
    }

    /// Force import lets the pack go too, so the row goes with it.
    func test_theRowGoesOnceThePackIsForcedIn() async throws {
        let (store, _) = try await storeHoldingARejectedPack()
        let vc = AboutSettingsVC(store: store)
        vc.loadViewIfNeeded()
        XCTAssertTrue(sections(vc).contains(.forceImport))

        try store.forceImportCurrentPack()
        try await Task.sleep(for: .milliseconds(200))

        XCTAssertFalse(sections(vc).contains(.forceImport))
    }
}
