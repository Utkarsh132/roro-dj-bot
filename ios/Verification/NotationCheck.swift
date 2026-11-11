import Foundation
struct Fixture: Decodable { let id: String; let input: String; let expected: String }
@main struct NotationCheck {
 static func main() throws {
  let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
  let fixtures = try JSONDecoder().decode([Fixture].self, from: data)
  for f in fixtures { precondition(Notation.display(f.input) == f.expected, "\(f.id): \(Notation.display(f.input))") }
  for value in ["B$\\flat$ and $\\frac{60}{120}$", "\\(60 \\times 4 = 240\\)"] {
   for i in 0...value.count { _ = Notation.display(String(value.prefix(i))) }
  }
  print("\(fixtures.count) shared notation fixtures and streamed prefixes passed")
 }
}
