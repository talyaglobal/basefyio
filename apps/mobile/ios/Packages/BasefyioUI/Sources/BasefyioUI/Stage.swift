import SwiftUI

/// The one saturated surface of a screen: cobalt with the lines of a table.
public struct StageBackground: View {
    public static let cell: CGFloat = 28
    private let alignment: HorizontalAlignment

    /// `alignment` is the edge at which the grid starts with a whole cell.
    public init(alignment: HorizontalAlignment = .leading) {
        self.alignment = alignment
    }

    public var body: some View {
        Theme.stage.overlay {
            // The lines are counted from the bottom, so the lower edge of the stage never cuts a cell.
            Canvas { context, size in
                var lines = Path()
                for x in stride(from: Self.cell, to: size.width, by: Self.cell) {
                    lines.move(to: CGPoint(x: x, y: 0))
                    lines.addLine(to: CGPoint(x: x, y: size.height))
                }
                for y in stride(from: size.height - Self.cell, to: 0, by: -Self.cell) {
                    lines.move(to: CGPoint(x: 0, y: y))
                    lines.addLine(to: CGPoint(x: size.width, y: y))
                }
                context.stroke(lines, with: .color(Theme.stageLine), lineWidth: 1)
            }
        }
        .accessibilityHidden(true)
    }
}

/// A header that reaches under the navigation bar and keeps its colour when the content is pulled down.
public struct HeaderSurface<Surface: View, Content: View>: View {
    private let surface: Surface
    private let content: Content

    public init(surface: Surface, @ViewBuilder content: () -> Content) {
        self.surface = surface
        self.content = content()
    }

    public var body: some View {
        content
            .frame(maxWidth: 640, alignment: .leading)
            .padding(.horizontal, 20)
            .frame(maxWidth: .infinity)
            .background { surface.padding(.top, -1000) }
    }
}
