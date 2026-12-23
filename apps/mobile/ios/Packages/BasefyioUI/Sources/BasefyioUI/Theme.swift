import SwiftUI

#if canImport(UIKit)
import UIKit
#elseif canImport(AppKit)
import AppKit
#endif

/// Design tokens. The values come from `packages/ui/tokens.json`; keep the two in step.
public enum Theme {
    public static let background = Color(light: 0xFFFFFF, dark: 0x0B1220)
    public static let surface = Color(light: 0xF7FAFF, dark: 0x101A2E)
    public static let hairline = Color(light: 0xD2DFF3, dark: 0x34466A)
    public static let textPrimary = Color(light: 0x0B1B3A, dark: 0xEAF0FA)
    public static let textSecondary = Color(light: 0x3F5784, dark: 0xA9B7D0)
    public static let brand = Color(light: 0x0047AB, dark: 0x4C86F0)
    /// Secondary accent. At most one use per screen.
    public static let gold = Color(light: 0xF2B707, dark: 0xF2B707)
    public static let success = Color(light: 0x0B5D2A, dark: 0x7CD591)
    public static let warning = Color(light: 0x8A5600, dark: 0xE9B452)
    public static let danger = Color(light: 0x94020D, dark: 0xFE8C80)
}

extension Color {
    /// A colour that follows the system appearance.
    init(light: UInt32, dark: UInt32) {
        #if canImport(UIKit)
        self.init(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(hex: dark) : UIColor(hex: light) })
        #else
        self.init(nsColor: NSColor(name: nil) { appearance in
            appearance.bestMatch(from: [.aqua, .darkAqua]) == .darkAqua ? NSColor(hex: dark) : NSColor(hex: light)
        })
        #endif
    }
}

#if canImport(UIKit)
private typealias PlatformColor = UIColor
#else
private typealias PlatformColor = NSColor
#endif

private extension PlatformColor {
    convenience init(hex: UInt32) {
        self.init(
            red: CGFloat((hex >> 16) & 0xFF) / 255,
            green: CGFloat((hex >> 8) & 0xFF) / 255,
            blue: CGFloat(hex & 0xFF) / 255,
            alpha: 1
        )
    }
}
