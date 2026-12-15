import XCTest

/// `-disableNotifications YES` promises a UI test that no finch banner comes down over
/// the screen it is driving (#899).
///
/// It did not keep that promise. The flag skipped the permission prompt and the
/// launch-time planner, but every WRITE still re-planned through the ambient side
/// effects, and `-resetStore` reseeds the budgets under new ids, so each test that
/// wrote scheduled the demo's two over-budget alerts ("Budget alert: Rent",
/// "Budget alert: Shopping") on a 3-second trigger. The app's `willPresent` shows them
/// as banners even in the foreground. A banner spans the top of the screen, and on the
/// Add sheet it covers the toolbar, Cancel and Save. When it slid in after XCTest's
/// check for interrupting elements and before the tap, the tap opened the banner and
/// the sheet stayed up: `TabRootMechanicsUITests.testFABOpensTheAddSheet`'s
/// "the Add sheet would not dismiss".
///
/// Only on a simulator where finch may notify: a gate run grants that by accident, when
/// XCTest's default interruption handler taps "Allow" on the prompt the hosted unit
/// tests raise. So this test grants it itself, and turns quiet hours off, so that a
/// banner WOULD arrive on any simulator at any hour if the flag let one through.
final class NotificationsStayQuietUITests: XCTestCase {

    private var app: XCUIApplication!
    private let springboard = XCUIApplication(bundleIdentifier: "com.apple.springboard")

    override func setUpWithError() throws {
        continueAfterFailure = false
        app = XCUIApplication()
    }

    override func tearDownWithError() throws {
        app?.terminate()
        app = nil
    }

    func testNoFinchBannerAfterAWriteUnderDisableNotifications() throws {
        allowNotifications()

        app.launchArguments = ["-resetStore", "YES", "-disableNotifications", "YES",
                               "-uikitActivity", "YES", "-routeTo", "account:credit"]
                              + quietHours(from: 0, to: 0)   // equal hours: never quiet
        app.launch()
        XCTAssertTrue(app.wait(for: .runningForeground, timeout: 30), "app did not reach foreground")

        // A write, so the ambient round re-plans. Confirm it landed, or "no banner"
        // would also be what a missed tap produces.
        let pending = app.staticTexts.matching(
            NSPredicate(format: "label BEGINSWITH[c] %@", "To confirm")).firstMatch
        XCTAssertTrue(pending.waitForExistence(timeout: 20), "no \"To confirm\" bucket on the account")
        let before = pending.label
        app.tapStatusGlyphOfFirstConfirmedRow()
        XCTAssertTrue(waitUntil(timeout: 5) { pending.label != before },
                      "the glyph tap did not move a row, so nothing was written")

        // The alerts went on a 3 s trigger about half a second after the write (the
        // ambient round's 400 ms debounce). Go to the home screen before they are due:
        // in the foreground `willPresent` decides whether a banner shows, but one that
        // fires with the app gone shows regardless, which is how a test's alerts came
        // down over the NEXT test's launch. So this asserts that nothing was scheduled,
        // not only that nothing was presented. A banner stays up for about five
        // seconds: ten covers the arrival with room.
        Thread.sleep(forTimeInterval: 1.5)
        XCUIDevice.shared.press(.home)
        let banner = springboard.descendants(matching: .any)
            .matching(NSPredicate(format: "identifier == 'NotificationShortLookView' AND label CONTAINS[c] 'finch'"))
            .firstMatch
        if waitUntil(timeout: 10, { banner.exists }) {
            let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
            shot.name = "finch banner under -disableNotifications"
            shot.lifetime = .keepAlways
            add(shot)
            XCTFail("a finch banner came down under -disableNotifications: \(banner.label)")
        }
    }

    // MARK: Helpers

    /// Launch once without the flag, so the app asks, and allow it. A no-op where the
    /// simulator already allows finch. Quiet for the whole hour, so this launch's own
    /// alerts are held rather than delivered into the test below.
    private func allowNotifications() {
        let hour = Calendar.current.component(.hour, from: Date())
        app.launchArguments = ["-resetStore", "YES", "-uikitActivity", "YES"]
                              + quietHours(from: hour, to: (hour + 1) % 24)
        app.launch()
        let allow = springboard.alerts.buttons["Allow"]
        if allow.waitForExistence(timeout: 5) { allow.tap() }
        app.terminate()
    }

    /// Typed, not `"0"`: a launch argument's value is read as a property list, and a
    /// bare number arrives as a string, which `NotificationPrefs.quietHours` ignores.
    private func quietHours(from start: Int, to end: Int) -> [String] {
        ["-finch.notifications.quietStart", "<integer>\(start)</integer>",
         "-finch.notifications.quietEnd", "<integer>\(end)</integer>"]
    }

    private func waitUntil(timeout: TimeInterval, _ condition: () -> Bool) -> Bool {
        let deadline = Date().addingTimeInterval(timeout)
        while Date() < deadline {
            if condition() { return true }
            Thread.sleep(forTimeInterval: 0.25)
        }
        return condition()
    }
}
