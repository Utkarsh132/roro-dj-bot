import Foundation

struct LiveStoreFixture: Decodable { var response: ChatResponse }

@main
struct LiveStoreCheck {
    @MainActor
    static func main() throws {
        guard let index = CommandLine.arguments.firstIndex(of: "--preview-session"),
              CommandLine.arguments.indices.contains(index + 1),
              ["live-native-", "live-ui-"].contains(where: CommandLine.arguments[index + 1].hasPrefix) else {
            throw APIError.message("This fixture requires an isolated live-native-* or live-ui-* preview session.")
        }
        let personalBefore = personalPreferences()
        let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let fixture = try APIClient.decode(LiveStoreFixture.self, from: data)
        let results = fixture.response.toolEvidence ?? []
        precondition(!results.isEmpty)
        let store = ChatStore()
        let restored = ChatMessage(role: "assistant", content: fixture.response.reply,
                                   sources: fixture.response.sources, toolEvidence: results)
        store.messages = [restored]
        store.role = .producer
        store.theme = "light"
        precondition(store.theme == "light")
        store.stage = "retrieving"
        precondition(store.statusText == "Finding and checking sources…")
        store.draft = "Synthetic next request"
        store.send()
        store.stop()
        precondition(store.messages.count == 1 && store.role == .producer)
        precondition(store.messages[0].toolEvidence == results)
        precondition(store.messages[0].content == fixture.response.reply)
        precondition(store.messages[0].sources.map(\.id) == fixture.response.sources.map(\.id))
        precondition(personalBefore.isEqual(to: personalPreferences() as! [AnyHashable: Any]))
        print("PASS: Actual ChatStore preserves accepted evidence/sources on Stop; live preview role/theme/session preferences leave personal defaults untouched; retrieval progress is readable. No network/model request.")
    }

    private static func personalPreferences() -> NSDictionary {
        UserDefaults.standard.dictionaryRepresentation().filter { $0.key.hasPrefix("LyricLab.") } as NSDictionary
    }
}
