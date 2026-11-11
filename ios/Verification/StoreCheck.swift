import Foundation

@main
struct StoreCheck {
    @MainActor
    static func main() {
        let store = ChatStore()
        let accepted = ChatMessage(role: "assistant", content: "Previously accepted answer")
        store.messages = [accepted]

        // Keep these operations synchronous on the main actor: the generation
        // task is cancelled before it can start a network request.
        store.draft = "Original request"
        store.send()
        addProvisionalAssistant(to: store)
        precondition(store.messages.count == 3)
        store.draft = "Next question already being composed"
        store.stop()
        precondition(store.draft == "Next question already being composed")
        precondition(store.messages.count == 1 && store.messages[0].id == accepted.id)
        precondition(!store.busy && store.stage.isEmpty)
        print("PASS: Stop preserves a newly typed draft and removes provisional user/assistant messages.")

        store.draft = "Restore this original request"
        store.send()
        addProvisionalAssistant(to: store)
        precondition(store.draft.isEmpty)
        store.stop()
        precondition(store.draft == "Restore this original request")
        precondition(store.messages.count == 1 && store.messages[0].id == accepted.id)
        precondition(!store.busy && store.stage.isEmpty)
        print("PASS: Stop restores the original request when the composer is empty.")
        print("PASS: Previously accepted history survives both stops.")
        print("Verification uses actual ChatStore/APIClient/Models; no network or model generation is performed.")
    }

    @MainActor
    private static func addProvisionalAssistant(to store: ChatStore) {
        // The store reserves this private ID before generation. Reading it in
        // this fixture lets us represent a received delta without a live server
        // or an application-only testing hook.
        let pending = Mirror(reflecting: store).children.first { $0.label == "assistantID" }?.value
        guard let id = pending as? UUID else {
            preconditionFailure("A running turn must reserve an assistant message ID")
        }
        store.messages.append(ChatMessage(id: id, role: "assistant", content: "Provisional streamed text"))
    }
}
