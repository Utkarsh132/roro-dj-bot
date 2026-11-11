import SwiftUI

/// Mirrors the final web CSS tokens; typography scales with Dynamic Type.
enum LabDesign {
    static let accent = Color(hex: 0x14b8d4)
    static let accentBright = Color(hex: 0x78e4f5)
    static let inkOnAccent = Color(hex: 0x061318)
    static let danger = Color(hex: 0xd9465f)
    static func background(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0x06090c : 0xf5f5fb) }
    static func surface(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0x14181c : 0xffffff) }
    static func soft(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0x25253a : 0xf0f0fa) }
    static func line(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0x35354a : 0xe2e2ef) }
    static func muted(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0xa8a8bd : 0x73748a) }
    static func accentSoft(_ scheme: ColorScheme) -> Color { Color(hex: scheme == .dark ? 0x163844 : 0xdffbff) }
    static func body(_ size: CGFloat = 16, relativeTo style: Font.TextStyle = .body) -> Font {
        .custom("Inter-Regular", size: size, relativeTo: style)
    }
    static func heading(_ size: CGFloat = 18, relativeTo style: Font.TextStyle = .headline) -> Font {
        .custom("Unbounded-Regular", size: size, relativeTo: style).weight(.semibold)
    }
}

extension Color {
    fileprivate init(hex: UInt32) {
        self.init(red: Double((hex >> 16) & 255) / 255, green: Double((hex >> 8) & 255) / 255, blue: Double(hex & 255) / 255)
    }
}

struct LabBackground: View {
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        LabDesign.background(scheme).overlay {
            GeometryReader { geometry in
                ZStack {
                    RadialGradient(colors: [LabDesign.accent.opacity(scheme == .dark ? 0.20 : 0.10), .clear],
                                   center: .topLeading, startRadius: 0, endRadius: max(geometry.size.width, 440))
                    RadialGradient(colors: [Color.pink.opacity(scheme == .dark ? 0.09 : 0.04), .clear],
                                   center: .bottomTrailing, startRadius: 0, endRadius: 420)
                }
            }
        }.ignoresSafeArea().accessibilityHidden(true)
    }
}

struct LabLogo: View {
    var width: CGFloat = 180
    var body: some View {
        // Unchanged transparent web asset, including its original canvas margins.
        Image("LogoHero").resizable().scaledToFit().frame(width: width, height: width * 2 / 3).frame(height: width * 0.39)
            .clipped().shadow(color: LabDesign.accent.opacity(0.20), radius: 16)
            .accessibilityLabel("roroDJ, Lyric Lab")
    }
}

struct LabIconButton: View {
    let symbol: String
    let label: String
    var action: () -> Void
    @Environment(\.colorScheme) private var scheme
    var body: some View {
        Button(action: action) {
            Image(systemName: symbol).font(.system(size: 17, weight: .medium))
                .frame(minWidth: 44, minHeight: 44)
                .background(LabDesign.surface(scheme).opacity(0.8), in: RoundedRectangle(cornerRadius: 11))
                .overlay(RoundedRectangle(cornerRadius: 11).stroke(LabDesign.line(scheme), lineWidth: 1))
        }.buttonStyle(.plain).accessibilityLabel(label)
    }
}
