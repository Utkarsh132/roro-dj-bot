import Foundation
import CoreText

@main
struct FontCheck {
    static func main() {
        for family in ["Inter", "Unbounded"] {
            let url = URL(fileURLWithPath: "ios/LyricLab/Fonts/\(family).ttf")
            var error: Unmanaged<CFError>?
            precondition(CTFontManagerRegisterFontsForURL(url as CFURL, .process, &error), "Bundled font did not register")
            let font = CTFontCreateWithName("\(family)-Regular" as CFString, 16, nil)
            precondition((CTFontCopyFamilyName(font) as String) == family)
            print("PASS: Bundled \(family) registers with expected \(family)-Regular name.")
        }
    }
}
