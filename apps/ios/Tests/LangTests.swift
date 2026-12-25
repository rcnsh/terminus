import XCTest

@testable import Terminus

final class LangLocaleTests: XCTestCase {
    private var was = ""

    override func setUp() { was = Lang.pref }

    override func tearDown() { Lang.pref = was }

    private func monday(_ locale: Locale) -> String {
        var cal = Calendar(identifier: .gregorian)
        cal.locale = locale
        return cal.shortWeekdaySymbols[1]
    }

    func testEnglishTextHasEnglishDaysOnAPhoneInAnotherLanguage() {
        Lang.pref = "en"
        for phone in ["zh_Hans_CN", "zh_Hant_TW", "fr_FR", "tr_TR", "ar_SA"] {
            let locale = Lang.locale(on: Locale(identifier: phone))
            XCTAssertEqual(monday(locale), "Mon", phone)
            XCTAssertEqual("pinned".uppercased(with: locale), "PINNED", phone)
        }
        let yesterday = Date().addingTimeInterval(-86_400)
        let named = yesterday.formatted(.relative(presentation: .named).locale(Lang.locale(on: Locale(identifier: "zh_Hans_CN"))))
        XCTAssertEqual(named, "yesterday")
    }

    func testAnEnglishPhoneKeepsItsOwnRegion() {
        Lang.pref = "en"
        XCTAssertEqual(Lang.locale(on: Locale(identifier: "en_GB")).identifier, "en_GB")
        XCTAssertEqual(Lang.locale(on: Locale(identifier: "en_US")).identifier, "en_US")
    }

    func testChineseTextHasChineseDaysOnAnyPhone() {
        Lang.pref = "zh"
        XCTAssertEqual(monday(Lang.locale(on: Locale(identifier: "en_US"))), "周一")
        XCTAssertEqual(monday(Lang.locale(on: Locale(identifier: "fr_FR"))), "周一")
    }
}
