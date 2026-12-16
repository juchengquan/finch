#if os(iOS)
import XCTest
import UIKit
@testable import FinchApp

/// The iPad column's transaction-row background: it shows SELECTION and never shows
/// HIGHLIGHT (#711).
///
/// Tapping a swipe action highlights the cell, and diffable moves that cell rather
/// than re-dequeuing it, so a background that follows `isHighlighted` arrives grey in
/// the row's new position and fades there for about half a second. The pushed screen
/// fixed that by pinning the background outright (`txRowBackground()`, #702) — which
/// the column cannot use, because the column's selected row has to look selected.
///
/// These assert resolved colours, not configuration fields: the system background may
/// express a state through `backgroundColor` or through `backgroundColorTransformer`,
/// and only the resolved colour is what the screen shows.
final class TxRowColumnBackgroundTests: XCTestCase {

    private let traits = UITraitCollection(userInterfaceStyle: .light)

    private func state(selected: Bool, highlighted: Bool) -> UICellConfigurationState {
        var s = UICellConfigurationState(traitCollection: traits)
        s.isSelected = selected
        s.isHighlighted = highlighted
        return s
    }

    private func colour(_ config: UIBackgroundConfiguration) -> UIColor {
        config.resolvedBackgroundColor(for: .systemBlue).resolvedColor(with: traits)
    }

    /// The system's own grouped-cell background for a state — what the column painted
    /// before this change, and the look a selected row must keep.
    private func system(_ s: UICellConfigurationState) -> UIColor {
        colour(UIBackgroundConfiguration.listGroupedCell().updated(for: s))
    }

    func testThePlainRowMatchesTheSystemRow() {
        let plain = state(selected: false, highlighted: false)
        XCTAssertEqual(colour(txRowColumnBackground(for: plain)), system(plain))
    }

    func testASelectedRowShowsTheSystemSelectedTint() {
        let selected = state(selected: true, highlighted: false)
        let plain = state(selected: false, highlighted: false)
        // Guards the test itself: if the system stopped tinting selection, the
        // assertion below would pass on a row nobody can see is selected.
        XCTAssertNotEqual(system(selected), system(plain), "the system no longer tints a selected grouped cell")
        XCTAssertEqual(colour(txRowColumnBackground(for: selected)), system(selected))
    }

    /// The bug: a highlighted-only row must look exactly like a plain one.
    func testAHighlightedRowPaintsNothing() {
        let highlighted = state(selected: false, highlighted: true)
        let plain = state(selected: false, highlighted: false)
        // Guards the test itself: without a system highlight colour there is nothing
        // for this test to catch.
        XCTAssertNotEqual(system(highlighted), system(plain), "the system no longer paints a highlighted grouped cell")
        XCTAssertEqual(colour(txRowColumnBackground(for: highlighted)), system(plain))
    }

    /// Selected AND highlighted — touching the selected row — still reads as selected,
    /// and as the plain selected tint rather than a highlighted variant of it.
    func testASelectedHighlightedRowShowsTheSelectedTint() {
        let both = state(selected: true, highlighted: true)
        let selected = state(selected: true, highlighted: false)
        XCTAssertEqual(colour(txRowColumnBackground(for: both)), system(selected))
    }
}

/// The same contract on the real feed's cells, in both of its modes.
///
/// The tests above pin the background builder; these pin that the feed uses it. A
/// recording cannot: the swipe status action that produced the original grey (#702)
/// is gone, and no interaction left in the column both highlights a cell and moves it
/// in a way the frames could tell apart (#711's PR records what was tried). So the
/// highlight is set directly here, on a cell the feed configured.
@MainActor
final class TxRowColumnBackgroundWiringTests: XCTestCase {

    override func setUp() async throws {
        _ = try await SharedStoreFixture.load()
    }

    private var window: UIWindow?

    override func tearDown() async throws {
        window?.isHidden = true
        window?.rootViewController = nil
        window = nil
    }

    /// Lay `feed` out in a window and return its visible list cells.
    private func cells(of feed: ActivityFeedVC) throws -> [UICollectionViewListCell] {
        let window = UIWindow(frame: CGRect(x: 0, y: 0, width: 390, height: 844))
        self.window = window
        let nav = UINavigationController(rootViewController: feed)
        window.rootViewController = nav
        window.makeKeyAndVisible()
        nav.view.layoutIfNeeded()
        RunLoop.main.run(until: Date().addingTimeInterval(0.4))
        nav.view.layoutIfNeeded()
        let list = try XCTUnwrap(feed.view.subviews.compactMap { $0 as? UICollectionView }.first,
                                 "the feed has no collection view")
        return list.visibleCells.compactMap { $0 as? UICollectionViewListCell }
    }

    private func colour(_ cell: UICollectionViewListCell) throws -> UIColor {
        // The path UIKit itself takes on a state change: a pending update, applied on
        // the next layout pass.
        cell.setNeedsUpdateConfiguration()
        cell.layoutIfNeeded()
        let bg = try XCTUnwrap(cell.backgroundConfiguration, "the cell has no background")
        return bg.resolvedBackgroundColor(for: cell.tintColor).resolvedColor(with: cell.traitCollection)
    }

    func testColumnRowsShowSelectionAndNeverHighlight() throws {
        let rows = try cells(of: ActivityFeedVC(onSelect: { _ in }))
            .filter { $0.configurationUpdateHandler != nil }
        XCTAssertFalse(rows.isEmpty, "no column row carries the selection-only background")

        for cell in rows {
            let plain = try colour(cell)
            cell.isHighlighted = true
            XCTAssertEqual(try colour(cell), plain, "a highlighted column row painted the highlight")
            cell.isHighlighted = false
            cell.isSelected = true
            XCTAssertNotEqual(try colour(cell), plain, "a selected column row shows no selection")
            cell.isSelected = false
        }
    }

    /// The pushed feed keeps #702's pinned background: no handler on any row, and a
    /// highlighted row stays the grouped-cell colour.
    func testPushedFeedRowsKeepThePinnedBackground() throws {
        let all = try cells(of: ActivityFeedVC())
        XCTAssertTrue(all.allSatisfy { $0.configurationUpdateHandler == nil },
                      "the pushed feed picked up the column's handler")
        let pinned = all.filter { $0.backgroundConfiguration?.backgroundColor == .secondarySystemGroupedBackground }
        XCTAssertFalse(pinned.isEmpty, "no pushed-feed row has the pinned background")
        for cell in pinned {
            let plain = try colour(cell)
            cell.isHighlighted = true
            XCTAssertEqual(try colour(cell), plain, "a highlighted pushed-feed row painted the highlight")
            cell.isHighlighted = false
        }
    }
}
#endif
