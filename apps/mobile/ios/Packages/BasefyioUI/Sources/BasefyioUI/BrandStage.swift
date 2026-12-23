import SwiftUI

/// The upper part of the sign-in: the mark as large as the stage allows, its underscore as the caret that
/// waits for what is typed next, and the name below it.
public struct BrandStage: View {
    public init() {}

    public var body: some View {
        StageBackground()
            .overlay {
                GeometryReader { geometry in
                    let name = CGRect(x: 28, y: geometry.size.height - 28 - 40, width: 164, height: 40)
                    // Cropped at the top, so it reads as part of the ground and not as a second logo.
                    let side = min(geometry.size.width * 0.98, geometry.size.height * 1.02)
                    let mark = CGRect(x: geometry.size.width - side - 14, y: name.minY - 34 - side, width: side, height: side)
                    LogoMark().fill(Theme.stageChip)
                        .frame(width: mark.width, height: mark.height)
                        .offset(x: mark.minX, y: mark.minY)
                    let unit = side / 24.6
                    Rectangle().fill(Theme.gold)
                        .frame(width: 8.2 * unit, height: 2.4 * unit)
                        .offset(x: mark.minX + 15.65 * unit, y: mark.minY + 21.7 * unit)
                    Wordmark().fill(Theme.onStage)
                        .frame(width: name.width, height: name.height)
                        .offset(x: name.minX, y: name.minY)
                }
            }
            .clipped()
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(Text(verbatim: "basefyio"))
    }
}
