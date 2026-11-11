import SwiftUI

@main
struct LyricLabApp: App {
    @StateObject private var store = ChatStore()
    var body: some Scene {
        WindowGroup { ChatView(store: store) }
    }
}
