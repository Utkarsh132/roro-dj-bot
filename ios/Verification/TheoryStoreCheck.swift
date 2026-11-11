import Foundation

struct TheoryStoreFixture: Decodable { var response: ChatResponse }

@main
struct TheoryStoreCheck {
    @MainActor
    static func main() throws {
        guard let index = CommandLine.arguments.firstIndex(of: "--preview-session"),
              CommandLine.arguments.indices.contains(index + 1),
              CommandLine.arguments[index + 1].hasPrefix("grounding-native-") else {
            throw APIError.message("This fixture requires an isolated grounding-native-* preview session.")
        }
        let personalBefore = personalPreferences()
        let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let fixture = try APIClient.decode(TheoryStoreFixture.self, from: data)
        let results = fixture.response.toolEvidence ?? []
        precondition(!results.isEmpty)
        let store = ChatStore()
        let restored = ChatMessage(role: "assistant", content: fixture.response.reply,
                                   sources: fixture.response.sources, toolEvidence: results)
        store.messages = [restored]
        store.draft = "Synthetic next request"
        store.send()
        store.stop()
        precondition(store.messages.count == 1)
        precondition(store.messages[0].toolEvidence == results)
        precondition(store.messages[0].content == fixture.response.reply)
        precondition(store.messages[0].sources.map(\.id) == fixture.response.sources.map(\.id))
        precondition(personalBefore.isEqual(to: personalPreferences() as! [AnyHashable: Any]))
        print("PASS: Actual ChatStore preserves accepted evidence/sources on Stop, and labelled preview writes no personal preferences. No network/model request.")
    }

    private static func personalPreferences() -> NSDictionary {
        UserDefaults.standard.dictionaryRepresentation().filter { $0.key.hasPrefix("LyricLab.") } as NSDictionary
    }
}
