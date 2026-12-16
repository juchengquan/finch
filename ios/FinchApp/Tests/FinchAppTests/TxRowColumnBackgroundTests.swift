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
#endif
