import CoreText
import SwiftUI

extension Theme {
    /// Manrope, for titles and large numerals. Scales with the text size of the device.
    public static func display(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
        registerFonts
        return .custom(FontName.display, size: size, relativeTo: style)
    }

    /// Source Code Pro, for ids, slugs and code.
    public static func mono(_ size: CGFloat, relativeTo style: Font.TextStyle) -> Font {
        registerFonts
        return .custom(FontName.mono, size: size, relativeTo: style)
    }

    #if canImport(UIKit)
    /// Gives the large titles of the system navigation bar the heading font and the ink of the other headings. Its background stays the system's.
    @MainActor
    public static func styleNavigationTitles() {
        registerFonts
        guard let font = UIFont(name: FontName.display, size: 32) else { return }
        UINavigationBar.appearance().largeTitleTextAttributes = [
            .font: UIFontMetrics(forTextStyle: .largeTitle).scaledFont(for: font), .foregroundColor: UIColor(textPrimary),
        ]
    }
    #endif

    /// Runs once. A package cannot list its fonts in the Info.plist of the app.
    static let registerFonts: Void = {
        for name in [FontName.display, FontName.mono] {
            guard let url = Bundle.module.url(forResource: name, withExtension: "ttf") else {
                assertionFailure("\(name).ttf is missing")
                continue
            }
            CTFontManagerRegisterFontsForURL(url as CFURL, .process, nil)
        }
    }()
}
