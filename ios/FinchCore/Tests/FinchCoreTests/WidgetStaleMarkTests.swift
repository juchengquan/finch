import XCTest
@testable import FinchCore

/// The mark the app leaves beside the widget snapshot while it can't open the ledger
/// (#898, version-checks design §2.3): the widget keeps its last figures and shows
/// them as out of date.
final class WidgetStaleMarkTests: XCTestCase {
    private var url: URL!

    override func setUpWithError() throws {
        let dir = FileManager.default.temporaryDirectory
            .appendingPathComponent("widget-stale-\(UUID().uuidString)", isDirectory: true)
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        addTeardownBlock { try? FileManager.default.removeItem(at: dir) }
        url = dir.appendingPathComponent("widget_snapshot.stale.json")
    }

    func test_noMarkMeansTheFiguresAreCurrent() {
        XCTAssertNil(AppGroup.readWidgetStaleMark(at: url))
    }

    func test_aWrittenMarkReadsBack_andRemovingItClearsIt() {
        let mark = WidgetStaleMark(note: "Open finch to update")
        XCTAssertTrue(AppGroup.setWidgetStaleMark(mark, at: url), "writing it is a change")
        XCTAssertEqual(AppGroup.readWidgetStaleMark(at: url), mark)

        XCTAssertTrue(AppGroup.setWidgetStaleMark(nil, at: url), "removing it is a change")
        XCTAssertNil(AppGroup.readWidgetStaleMark(at: url))
        XCTAssertFalse(FileManager.default.fileExists(atPath: url.path))
    }

    /// The caller reloads the widget only on a change, so a launch that finds things
    /// as they were doesn't ask WidgetKit for a redraw.
    func test_settingWhatIsAlreadyThereIsNoChange() {
        XCTAssertFalse(AppGroup.setWidgetStaleMark(nil, at: url), "nothing to remove")
        let mark = WidgetStaleMark(note: "Open finch to update")
        AppGroup.setWidgetStaleMark(mark, at: url)
        XCTAssertFalse(AppGroup.setWidgetStaleMark(mark, at: url), "the same mark again")
        XCTAssertTrue(AppGroup.setWidgetStaleMark(WidgetStaleMark(note: "打开 finch 以更新"), at: url),
                      "a new language is a change")
    }

    /// The mark holds the note and nothing else: no figure, name or id from the ledger.
    func test_theMarkHoldsOnlyTheNote() throws {
        AppGroup.setWidgetStaleMark(WidgetStaleMark(note: "Open finch to update"), at: url)
        let json = try JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any]
        XCTAssertEqual(json?.keys.sorted(), ["note"])
    }

    /// A mark the widget can't decode still says the figures are out of date.
    func test_anUnreadableMarkStillMarksTheFiguresStale() throws {
        try Data("not json".utf8).write(to: url)
        XCTAssertEqual(AppGroup.readWidgetStaleMark(at: url)?.note, WidgetStaleMark.fallbackNote)
    }
}
