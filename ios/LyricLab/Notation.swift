import Foundation

/// Display-only counterpart of frontend/src/notation.ts. Text remains stored raw.
/// A bounded grammar produces plain Unicode, never HTML or evaluated math.
enum Notation {
    private static let symbols = ["flat": "♭", "sharp": "♯", "natural": "♮", "times": "×", "cdot": "·", "div": "÷", "le": "≤", "leq": "≤", "ge": "≥", "geq": "≥", "ne": "≠", "neq": "≠", "approx": "≈", "pm": "±", "pi": "π", "degree": "°", "percent": "%"]
    private static func prefix(_ pattern: String, _ value: String) -> String? {
        guard let range = value.range(of: pattern, options: .regularExpression) else { return nil }
        return String(value[range])
    }
    private static func expression(_ value: String) -> String? {
        guard value.count <= 2048 else { return nil }
        let chars = Array(value); var cursor = 0
        func sequence(_ group: Bool, _ depth: Int) -> String? {
            guard depth <= 8 else { return nil }
            var output = ""
            while cursor < chars.count {
                let char = chars[cursor]; cursor += 1
                if char == "}" { return group ? output : nil }
                if char == "{" {
                    guard let child = sequence(true, depth + 1) else { return nil }
                    output += child
                } else if char == "\\" {
                    let start = cursor
                    while cursor < chars.count, chars[cursor].isASCII, chars[cursor].isLetter { cursor += 1 }
                    let command = String(chars[start..<cursor])
                    if let symbol = symbols[command] { output += symbol }
                    else if ["text", "mathrm", "frac"].contains(command) {
                        var values: [String] = []
                        for _ in 0..<(command == "frac" ? 2 : 1) {
                            while cursor < chars.count, chars[cursor].isWhitespace { cursor += 1 }
                            guard cursor < chars.count, chars[cursor] == "{" else { return nil }; cursor += 1
                            guard let child = sequence(true, depth + 1), !child.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
                            values.append(child.trimmingCharacters(in: .whitespacesAndNewlines))
                        }
                        func operand(_ value: String) -> String { prefix(#"^[\p{L}\p{N}.]+$"#, value) != nil ? value : "(\(value))" }
                        output += command == "frac" ? "\(operand(values[0]))/\(operand(values[1]))" : values[0]
                    } else { return nil }
                } else if ["$", "^", "_"].contains(char) { return nil }
                else { output.append(char) }
            }
            return group ? nil : output.trimmingCharacters(in: .whitespacesAndNewlines)
        }
        return sequence(false, 0)
    }
    static func display(_ text: String) -> String {
        let chars = Array(text); var i = 0; var output = ""
        while i < chars.count {
            let rest = String(chars[i...])
            if let fence = prefix(#"^(`{1,}|~{3,})"#, rest) {
                let after = String(chars.dropFirst(i + fence.count))
                let size = after.range(of: fence).map { after.distance(from: after.startIndex, to: $0.upperBound) + fence.count } ?? rest.count
                output += String(chars[i..<(i + size)]); i += size; continue
            }
            if let url = prefix(#"^(?i:https?://)[^\s<>]+"#, rest) { output += url; i += url.count; continue }
            if rest.hasPrefix("\\$"), let end = String(chars.dropFirst(i + 2)).range(of: "\\$") {
                let after = String(chars.dropFirst(i + 2))
                let size = after.distance(from: after.startIndex, to: end.upperBound) + 2
                output += String(chars[i..<(i + size)]); i += size; continue
            }
            if rest.hasPrefix("\\\\") || rest.hasPrefix("\\$") { output += String(chars[i..<(i + 2)]); i += 2; continue }
            let opener = ["$$", "$", "\\(", "\\["].first { rest.hasPrefix($0) }
            if let opener {
                let closer = opener == "\\(" ? "\\)" : opener == "\\[" ? "\\]" : opener
                var end = i + opener.count
                while end < chars.count {
                    if String(chars[end...]).hasPrefix(closer), chars[end - 1] != "\\" { break }
                    end += 1
                }
                if end == chars.count { output += rest; break }
                let body = String(chars[(i + opener.count)..<end])
                let currencyBoundary = opener == "$" && end + 1 < chars.count && chars[end + 1].isNumber && prefix(#"\\[a-zA-Z]+"#, body) == nil
                let mathematical = !currencyBoundary && (opener != "$" || prefix(#"^\s*-?\d+(?:\.\d+)?\s*$"#, body) != nil || prefix(#"\\[a-zA-Z]+|[=+×÷<>≤≥]|\d\s*[-*/]\s*\d|/[^/]+/"#, body) != nil)
                output += mathematical ? expression(body) ?? String(chars[i..<(end + closer.count)]) : String(chars[i..<(end + closer.count)])
                i = end + closer.count; continue
            }
            if let standalone = prefix(#"^\\(?:flat\b|sharp\b|natural\b|(?:text|mathrm)\{[^{}]*\}|frac\{[^{}]+\}\{[^{}]+\})"#, rest) {
                let boundary = i == 0 || prefix(#"[\p{L}\p{N}_:/\\]"#, String(chars[i - 1])) == nil
                let musicalNote = i > 0 && "ABCDEFG".contains(chars[i - 1]) && (i == 1 || prefix(#"[\p{L}\p{N}_]"#, String(chars[i - 2])) == nil) && prefix(#"^\\(?:flat|sharp|natural)\b"#, rest) != nil
                let filename = prefix(#"^\.[a-zA-Z]"#, String(rest.dropFirst(standalone.count))) != nil
                if (boundary || musicalNote) && !filename { output += expression(standalone) ?? standalone; i += standalone.count; continue }
            }
            output.append(chars[i]); i += 1
        }
        return output
    }
}
