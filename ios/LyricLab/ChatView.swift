import SwiftUI
import UniformTypeIdentifiers

struct ChatView: View {
    @ObservedObject var store: ChatStore
    @Environment(\.colorScheme) private var scheme
    @Environment(\.verticalSizeClass) private var verticalSize
    @Environment(\.scenePhase) private var scenePhase
    @State private var sheet: LabSheet?
    @FocusState private var composing: Bool

    private var selectedScheme: ColorScheme? { store.theme == "system" ? nil : store.theme == "dark" ? .dark : .light }
    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                topNavigation
                ScrollViewReader { proxy in
                    ScrollView {
                        VStack(spacing: 12) {
                            HStack {
                                Spacer()
                                Label(store.health?.status == "ok" ? "\(store.health?.provider ?? "API") connected" : "API unavailable", systemImage: "circle.fill")
                                    .font(LabDesign.body(11, relativeTo: .caption)).foregroundStyle(LabDesign.muted(scheme))
                                    .padding(.horizontal, 11).padding(.vertical, 8)
                                    .background(LabDesign.surface(scheme), in: Capsule())
                                    .overlay(Capsule().stroke(LabDesign.line(scheme), lineWidth: 1))
                                    .accessibilityLabel(store.health?.status == "ok" ? "API connected" : "API unavailable")
                                LabIconButton(symbol: scheme == .dark ? "sun.max" : "moon", label: "Switch to \(scheme == .dark ? "light" : "dark") mode") {
                                    store.theme = scheme == .dark ? "light" : "dark"
                                }
                            }
                            if !composing && verticalSize != .compact {
                                LabLogo(width: store.messages.isEmpty ? 340 : 250).padding(.vertical, store.messages.isEmpty ? 24 : 0)
                            }
                            if !store.signedIn { SignInPanel(store: store) }
                            else if store.messages.isEmpty { welcome }
                            ForEach(store.messages) { message in
                                MessageCard(message: message).id(message.id)
                            }
                            if store.busy {
                                HStack(spacing: 10) {
                                    ProgressView().tint(LabDesign.accent)
                                    Text(store.statusText).font(LabDesign.body(13, relativeTo: .footnote))
                                        .foregroundStyle(LabDesign.muted(scheme))
                                    Spacer()
                                }.padding(.vertical, 8).accessibilityElement(children: .combine)
                            }
                            if let error = store.error {
                                HStack(alignment: .top) {
                                    Image(systemName: "exclamationmark.circle")
                                    Text(error).fixedSize(horizontal: false, vertical: true)
                                    Button { store.error = nil } label: {
                                        Image(systemName: "xmark").frame(minWidth: 44, minHeight: 44)
                                    }.accessibilityLabel("Dismiss error")
                                }.font(LabDesign.body(14, relativeTo: .callout)).foregroundStyle(LabDesign.danger)
                                    .padding(12).background(LabDesign.danger.opacity(0.10), in: RoundedRectangle(cornerRadius: 14))
                            }
                            Color.clear.frame(height: 1).id("bottom")
                        }.padding(.horizontal, 16).padding(.vertical, 12)
                            .frame(maxWidth: 860).frame(maxWidth: .infinity)
                    }.scrollDismissesKeyboard(.interactively)
                        .onChange(of: store.messages.count) { _, _ in scrollToBottom(proxy) }
                        .onChange(of: store.stage) { _, _ in scrollToBottom(proxy) }
                        .onChange(of: store.messages.last?.content) { _, _ in
                            if store.busy { scrollToBottom(proxy) }
                        }
                }
            }.background { LabBackground() }
                .safeAreaInset(edge: .bottom, spacing: 0) { if store.signedIn { composer } }
                .toolbar(.hidden, for: .navigationBar)
                .sheet(item: $sheet) { destination in
                    if destination == .settings { ConnectionView(store: store) }
                    else if destination == .account { AccountView(store: store) }
                    else if destination == .upload { AudioUploadView(store: store) }
                    else { FeatureAvailabilityView(feature: destination) }
                }
                .task { await store.connect() }
                .onChange(of: store.account?.id) { _, _ in sheet = nil; composing = false }
                .onChange(of: scenePhase) { _, phase in
                    if phase == .active { Task { await store.connect() } }
                }
        }.tint(LabDesign.accent).preferredColorScheme(selectedScheme)
    }

    private func scrollToBottom(_ proxy: ScrollViewProxy) { proxy.scrollTo("bottom", anchor: .bottom) }

    private var topNavigation: some View {
        VStack(spacing: 0) {
            HStack {
                LabLogo(width: 150)
                Spacer()
                if store.signedIn {
                    LabIconButton(symbol: "person.crop.circle", label: "Account and conversations") { sheet = .account }
                }
                LabIconButton(symbol: "square.and.pencil", label: "New conversation") { store.newConversation() }
                    .disabled(!store.signedIn || store.busy || store.loading)
            }.padding(.horizontal, 16).padding(.vertical, 4)
            if verticalSize != .compact {
                HStack(spacing: 8) {
                    navigationItem("Copilot", symbol: "message", active: true) { sheet = nil }
                    navigationItem("Studio", symbol: "slider.horizontal.3") { sheet = .studio }
                    navigationItem("Upload", symbol: "arrow.up.doc") { sheet = .upload }
                    navigationItem("Settings", symbol: "gearshape") { sheet = .settings }
                }.padding(.horizontal, 12).padding(.bottom, 10)
            } else {
                Menu {
                    Button("Studio") { sheet = .studio }
                    Button("Upload") { sheet = .upload }
                    Button("Settings") { sheet = .settings }
                } label: {
                    Label("Copilot", systemImage: "message").font(LabDesign.body(13, relativeTo: .footnote))
                        .frame(minHeight: 44).padding(.horizontal, 16)
                }.accessibilityLabel("Copilot navigation")
            }
        }.background(LabDesign.surface(scheme).opacity(0.78))
            .overlay(alignment: .bottom) { Rectangle().fill(LabDesign.line(scheme)).frame(height: 1) }
    }

    private func navigationItem(_ title: String, symbol: String, active: Bool = false, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            VStack(spacing: 4) {
                Image(systemName: symbol).font(.system(size: 16, weight: active ? .semibold : .regular))
                Text(title).font(LabDesign.body(11, relativeTo: .caption).weight(active ? .bold : .medium))
                    .fixedSize(horizontal: false, vertical: true)
            }.frame(maxWidth: .infinity, minHeight: 44).padding(.vertical, 3)
                .foregroundStyle(active ? LabDesign.accent : LabDesign.muted(scheme))
                .background(active ? LabDesign.accentSoft(scheme) : .clear, in: RoundedRectangle(cornerRadius: 12))
        }.buttonStyle(.plain).accessibilityLabel(title)
            .accessibilityAddTraits(active ? .isSelected : [])
    }

    private var welcome: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("Welcome to roroDJ. Choose a role and ask a music question.")
                .font(LabDesign.body()).foregroundStyle(LabDesign.muted(scheme)).lineSpacing(4)
            Text("Find the words. Shape the sound.").font(LabDesign.heading(18, relativeTo: .title3))
            ForEach(store.suggestions, id: \.self) { suggestion in
                Button { composing = false; store.send(suggestion) } label: {
                    HStack {
                        Text(suggestion).font(LabDesign.body(14, relativeTo: .callout)).multilineTextAlignment(.leading)
                        Spacer()
                        Image(systemName: "arrow.up.right")
                    }.padding(14).frame(minHeight: 44)
                        .background(LabDesign.surface(scheme), in: RoundedRectangle(cornerRadius: 14))
                        .overlay(RoundedRectangle(cornerRadius: 14).stroke(LabDesign.line(scheme), lineWidth: 1))
                }.buttonStyle(.plain).disabled(store.busy || store.loading)
            }
        }.padding(18).background(LabDesign.surface(scheme).opacity(0.82), in: RoundedRectangle(cornerRadius: 20))
            .overlay(RoundedRectangle(cornerRadius: 20).stroke(LabDesign.line(scheme), lineWidth: 1))
    }

    private var composer: some View {
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                if let audio = store.pendingAudio {
                    HStack(alignment: .top) {
                        Label(audio.filename, systemImage: "waveform").font(LabDesign.body(13, relativeTo: .footnote))
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        Button { store.removeAudio() } label: { Image(systemName: "xmark").frame(width: 44, height: 44) }
                            .accessibilityLabel("Remove audio attachment").disabled(store.busy)
                    }.accessibilityElement(children: .contain)
                }
                TextField("Ask roroDJ anything about music…", text: $store.draft, axis: .vertical)
                    .lineLimit(1...6).focused($composing).font(LabDesign.body()).padding(.horizontal, 4).padding(.top, 8)
                    .accessibilityLabel("Message roroDJ")
                    .submitLabel(.send)
                    .onSubmit { if !store.busy { composing = false; store.send() } }
                HStack(spacing: 8) {
                    Button { composing = false; sheet = .upload } label: {
                        Image(systemName: "plus").frame(width: 44, height: 44)
                            .background(LabDesign.soft(scheme), in: Circle())
                    }.buttonStyle(.plain).accessibilityLabel("Select audio for analysis").disabled(store.busy || store.loading)
                    Spacer(minLength: 4)
                    Menu {
                        Picker("Creative role", selection: $store.role) {
                            ForEach([MusicRole.dj, .singer, .producer, .musician, .general]) { role in
                                Text("\(role.title) — \(role.detail)").tag(role)
                            }
                        }
                    } label: {
                        HStack(spacing: 6) {
                            Text(store.role.title).font(LabDesign.body(14, relativeTo: .callout).weight(.semibold)).italic()
                            Image(systemName: "chevron.down").font(.system(size: 11))
                        }.foregroundStyle(LabDesign.muted(scheme)).frame(minHeight: 44)
                            .padding(.horizontal, 8)
                    }.disabled(store.busy || store.loading)
                        .accessibilityLabel("Creative role, \(store.role.title)")
                        .accessibilityHint("Choose DJ, Singer, Producer, Musician or General")
                    Button {
                        composing = false
                        if store.busy { store.stop() } else { store.send() }
                    } label: {
                        Image(systemName: store.busy ? "stop.fill" : "chevron.right")
                            .font(.system(size: 17, weight: .semibold)).foregroundStyle(store.busy ? .white : LabDesign.inkOnAccent)
                            .frame(width: 44, height: 44)
                            .background(store.busy ? LabDesign.danger : LabDesign.accent, in: Circle())
                    }.buttonStyle(.plain).accessibilityLabel(store.busy ? "Stop generating" : "Send message")
                        .disabled(store.loading || (!store.busy && store.draft.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty && store.pendingAudio == nil))
                }
            }.padding(12).background(LabDesign.surface(scheme), in: RoundedRectangle(cornerRadius: 20))
                .overlay(RoundedRectangle(cornerRadius: 20).stroke(LabDesign.line(scheme), lineWidth: 1))
                .shadow(color: .black.opacity(scheme == .dark ? 0.2 : 0.06), radius: 18, y: 8)
                .frame(maxWidth: 860).padding(.horizontal, 16).padding(.top, 10).padding(.bottom, 12)
        }.frame(maxWidth: .infinity).background(LabDesign.background(scheme).opacity(0.96))
    }
}

private enum LabSheet: String, Identifiable { case settings, studio, upload, account; var id: String { rawValue } }

private struct SignInPanel: View {
    @ObservedObject var store: ChatStore
    @Environment(\.colorScheme) private var scheme
    @State private var username = ""
    @State private var password = ""
    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text("Find the words. Shape the sound.").font(LabDesign.heading(21, relativeTo: .title2))
            Text("Sign in to your private Lyric Lab account. Your conversations follow the same account on web and native.")
                .font(LabDesign.body()).foregroundStyle(LabDesign.muted(scheme))
            TextField("Username", text: $username).textContentType(.username)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .accessibilityLabel("Sign-in username")
            SecureField("Password", text: $password).textContentType(.password)
                .accessibilityLabel("Sign-in password")
            TextField("API address", text: $store.endpointText).keyboardType(.URL)
                .textInputAutocapitalization(.never).autocorrectionDisabled()
                .accessibilityLabel("API address")
            Button {
                let enteredPassword = password
                password = ""
                Task { await store.signIn(username: username, password: enteredPassword) }
            } label: {
                HStack {
                    if store.loading { ProgressView().tint(LabDesign.inkOnAccent) }
                    Text(store.loading ? "Signing in…" : "Sign in").font(LabDesign.body().weight(.semibold))
                }.frame(maxWidth: .infinity, minHeight: 48)
                    .foregroundStyle(LabDesign.inkOnAccent).background(LabDesign.accent, in: RoundedRectangle(cornerRadius: 14))
            }.buttonStyle(.plain)
                .disabled(store.loading || username.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || password.isEmpty)
            Text("Invite-only beta. Ask the administrator to provision or recover your account.")
                .font(LabDesign.body(12, relativeTo: .caption)).foregroundStyle(LabDesign.muted(scheme))
        }.textFieldStyle(.roundedBorder).padding(20)
            .background(LabDesign.surface(scheme), in: RoundedRectangle(cornerRadius: 20))
            .overlay(RoundedRectangle(cornerRadius: 20).stroke(LabDesign.line(scheme), lineWidth: 1))
            .onDisappear { password = ""; username = "" }
    }
}

private struct AccountView: View {
    @ObservedObject var store: ChatStore
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Form {
                Section("Account") {
                    LabeledContent("Signed in", value: store.account?.username ?? "Signed out")
                    if let expiry = store.expiresAt { LabeledContent("Credential expires", value: expiry) }
                    Button("Sign out", role: .destructive) { Task { await store.signOut() } }
                        .accessibilityHint("Cancels generation and removes private history and credentials from this device")
                }
                Section("Your conversations") {
                    Button("Refresh conversations") { Task { await store.refreshConversations() } }.disabled(store.loading)
                    ForEach(store.conversations) { conversation in
                        Button {
                            Task { await store.openConversation(conversation.id); if store.error == nil { dismiss() } }
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                Text("\(MusicRole(rawValue: conversation.role)?.title ?? "Music") · \(conversation.messageCount) messages")
                                Text(conversation.updatedAt).font(.caption).foregroundStyle(.secondary)
                                Text(conversation.id).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
                            }.frame(minHeight: 44, alignment: .leading)
                        }.disabled(store.loading)
                            .accessibilityHint("Reopens this account’s saved conversation")
                    }
                    if store.hasMoreConversations {
                        Button("More conversations") { Task { await store.refreshConversations(loadMore: true) } }.disabled(store.loading)
                    }
                    if store.conversations.isEmpty && !store.loading { Text("No saved conversations yet.").foregroundStyle(.secondary) }
                    if let error = store.error { Text(error).foregroundStyle(LabDesign.danger).accessibilityLabel("Account error. \(error)") }
                }
            }.navigationTitle("Account")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
                .task { await store.refreshConversations() }
        }.tint(LabDesign.accent)
    }
}

private struct FeatureAvailabilityView: View {
    let feature: LabSheet
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 18) {
                Image(systemName: feature == .studio ? "slider.horizontal.3" : "arrow.up.doc").font(.largeTitle).foregroundStyle(LabDesign.accent)
                Text(feature == .studio ? "Studio is available in the web preview." : "Track upload is available in the web preview.")
                    .font(LabDesign.heading(19, relativeTo: .title3))
                Text("This native client supports chat, owned audio analysis, roles, sources and verified calculations. Playback, Studio controls and voice are not available yet.")
                    .font(LabDesign.body()).foregroundStyle(.secondary)
                Text("On this Mac, open the existing preview at localhost:5173. A physical iPhone requires separate secure connectivity before these workflows can be shared.")
                    .font(LabDesign.body(14, relativeTo: .callout)).foregroundStyle(.secondary)
                Spacer()
            }.padding(24).navigationTitle(feature == .studio ? "Studio" : "Upload")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }.tint(LabDesign.accent)
    }
}

private struct MessageCard: View {
    let message: ChatMessage
    @Environment(\.colorScheme) private var scheme
    @State private var sourcesExpanded = false
    @State private var evidenceExpanded = false
    @State private var audioExpanded = false
    private var assistant: Bool { message.role == "assistant" }
    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            if !assistant { Spacer(minLength: 20) }
            VStack(alignment: .leading, spacing: 10) {
                if assistant {
                    Label("Lyric Lab", systemImage: "sparkles")
                        .font(LabDesign.body(11, relativeTo: .caption).weight(.semibold)).foregroundStyle(LabDesign.muted(scheme))
                }
                Text(verbatim: assistant ? Notation.display(message.content) : message.content)
                    .font(LabDesign.body()).lineSpacing(5).textSelection(.enabled)
                    .fixedSize(horizontal: false, vertical: true).frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityLabel((assistant ? "Lyric Lab answer. " : "Your message. ") + (assistant ? Notation.display(message.content) : message.content))
                if !message.toolEvidence.isEmpty { evidence }
                if !message.audioEvidence.isEmpty { audioEvidence }
                if !message.sources.isEmpty { sources }
            }.padding(14).foregroundStyle(assistant ? (scheme == .dark ? Color.white : Color.primary) : LabDesign.inkOnAccent)
                .background(assistant ? LabDesign.soft(scheme) : LabDesign.accent, in: BubbleShape(assistant: assistant))
            if assistant { Spacer(minLength: 12) }
        }
    }

    private var audioEvidence: some View {
        VStack(alignment: .leading, spacing: 8) {
            disclosure("Measured audio evidence (\(message.audioEvidence.count))", expanded: $audioExpanded)
            if audioExpanded {
                Text("Saved measurements from this accepted reply. Raw audio is not retained; an expired or revoked reference cannot be attached to a new turn.")
                    .font(LabDesign.body(12, relativeTo: .caption)).fixedSize(horizontal: false, vertical: true)
                ForEach(message.audioEvidence) { audio in AudioAnalysisCard(analysis: audio) }
            }
        }
    }

    private func disclosure(_ title: String, expanded: Binding<Bool>) -> some View {
        Button { expanded.wrappedValue.toggle() } label: {
            HStack {
                Text(title).font(LabDesign.body(13, relativeTo: .footnote))
                Spacer()
                Image(systemName: expanded.wrappedValue ? "chevron.down" : "chevron.right").font(.system(size: 11)).accessibilityHidden(true)
            }.frame(minHeight: 44).contentShape(Rectangle())
        }.buttonStyle(.plain).foregroundStyle(scheme == .dark ? LabDesign.accentBright : .primary)
            .accessibilityLabel(title)
            .accessibilityValue(expanded.wrappedValue ? "Expanded" : "Collapsed")
            .accessibilityHint(expanded.wrappedValue ? "Hides the details" : "Shows the details")
    }

    private var evidence: some View {
        VStack(alignment: .leading, spacing: 0) {
            disclosure("Verified calculations (\(message.toolEvidence.count))", expanded: $evidenceExpanded)
            if evidenceExpanded {
                VStack(alignment: .leading, spacing: 16) {
                    ForEach(message.toolEvidence) { result in
                        VStack(alignment: .leading, spacing: 6) {
                            Text(result.status.title).font(LabDesign.body(12, relativeTo: .caption).weight(.semibold))
                            Text(verbatim: Notation.display(result.display)).font(LabDesign.body(14, relativeTo: .callout)).textSelection(.enabled)
                            if !result.assumptions.isEmpty {
                                Text(verbatim: "Assumptions: " + Notation.display(result.assumptions.joined(separator: "; ")))
                                    .font(LabDesign.body(12, relativeTo: .caption))
                            }
                            if let clarification = result.clarification { Text(verbatim: Notation.display(clarification)).font(LabDesign.body(12, relativeTo: .caption)) }
                            Text(verbatim: Notation.display(result.supportedScope)).font(LabDesign.body(11, relativeTo: .caption2)).foregroundStyle(.secondary)
                        }
                    }
                }.padding(.bottom, 8)
            }
        }
    }

    private var sources: some View {
        VStack(alignment: .leading, spacing: 0) {
            disclosure("Sources (\(message.sources.count))", expanded: $sourcesExpanded)
            if sourcesExpanded {
                VStack(alignment: .leading, spacing: 14) {
                    ForEach(message.sources) { source in
                        VStack(alignment: .leading, spacing: 5) {
                            if let link = source.link {
                                Link(destination: link) {
                                    HStack(alignment: .top) {
                                        Text(verbatim: Notation.display(source.title)).multilineTextAlignment(.leading)
                                        Image(systemName: "arrow.up.right").accessibilityHidden(true)
                                    }.frame(minHeight: 44, alignment: .leading)
                                }.font(LabDesign.body(14, relativeTo: .callout).weight(.semibold))
                                    .foregroundStyle(scheme == .dark ? LabDesign.accentBright : .primary)
                                    .accessibilityLabel(Notation.display(source.title))
                                    .accessibilityHint("Opens the supporting HTTPS page in your browser")
                            } else { Text(verbatim: Notation.display(source.title)).font(LabDesign.body(14, relativeTo: .callout).weight(.semibold)) }
                            if let publisher = source.publisher { Text(publisher).font(LabDesign.body(12, relativeTo: .caption)) }
                            if let kind = source.sourceKind { Text(kind.replacingOccurrences(of: "_", with: " ")).font(LabDesign.body(12, relativeTo: .caption)) }
                            Text(source.publishedAt.map { "Published: \($0)" } ?? (source.url == nil ? "" : "Publication date unverified"))
                                .font(LabDesign.body(12, relativeTo: .caption))
                            if let date = source.modifiedAt { Text("Modified: \(date)").font(LabDesign.body(12, relativeTo: .caption)) }
                            if let date = source.eventAt { Text("Event: \(date)").font(LabDesign.body(12, relativeTo: .caption)) }
                            if let date = source.pageCheckedAt ?? source.retrievedAt { Text("Checked: \(date)").font(LabDesign.body(12, relativeTo: .caption)) }
                            if let provider = source.provider { Text("Search provider: \(provider)").font(LabDesign.body(11, relativeTo: .caption2)) }
                            if let status = source.verificationStatus { Text(status.replacingOccurrences(of: "_", with: " ")).font(LabDesign.body(11, relativeTo: .caption2)) }
                            if let status = source.pageStatus { Text("Page check: \(status.replacingOccurrences(of: "_", with: " "))").font(LabDesign.body(11, relativeTo: .caption2)) }
                            if let license = source.license {
                                if let url = source.licenseLink {
                                    Link("Licence: \(license)", destination: url).font(LabDesign.body(12, relativeTo: .caption))
                                        .frame(minHeight: 44, alignment: .leading).accessibilityHint("Opens the source licence in your browser")
                                } else { Text("Licence: \(license)").font(LabDesign.body(12, relativeTo: .caption)) }
                            }
                            if let excerpt = source.pageExcerpt, !excerpt.isEmpty {
                                Text("Supporting page evidence").font(LabDesign.body(11, relativeTo: .caption2).weight(.semibold))
                                Text(verbatim: Notation.display(excerpt)).font(LabDesign.body(12, relativeTo: .caption)).lineSpacing(3).textSelection(.enabled)
                            } else if let excerpt = source.searchExcerpt ?? source.sourceExcerpt, !excerpt.isEmpty {
                                Text("Search excerpt · page evidence unavailable").font(LabDesign.body(11, relativeTo: .caption2).weight(.semibold))
                                Text(verbatim: Notation.display(excerpt)).font(LabDesign.body(12, relativeTo: .caption)).lineSpacing(3).textSelection(.enabled)
                            }
                        }.foregroundStyle(LabDesign.muted(scheme)).padding(12)
                            .background(LabDesign.surface(scheme).opacity(0.65), in: RoundedRectangle(cornerRadius: 12))
                    }
                }.padding(.bottom, 8)
            }
        }
    }
}

private struct BubbleShape: Shape {
    let assistant: Bool
    func path(in rect: CGRect) -> Path {
        UnevenRoundedRectangle(topLeadingRadius: 15, bottomLeadingRadius: assistant ? 4 : 15,
                               bottomTrailingRadius: assistant ? 15 : 4, topTrailingRadius: 15).path(in: rect)
    }
}

private struct ConnectionView: View {
    @ObservedObject var store: ChatStore
    @Environment(\.dismiss) private var dismiss
    var body: some View {
        NavigationStack {
            Form {
                Section("API connection") {
                    TextField("http://localhost:8000", text: $store.endpointText)
                        .textInputAutocapitalization(.never).autocorrectionDisabled().keyboardType(.URL)
                    Button(store.loading ? "Connecting…" : "Connect and check sign-in") {
                        Task { await store.connect() }
                    }.disabled(store.loading)
                    if let error = store.error { Text(error).foregroundStyle(LabDesign.danger) }
                }
                Section("Runtime") {
                    LabeledContent("Model", value: store.health?.model ?? "Unavailable")
                    LabeledContent("Provider", value: store.health?.provider ?? "Unavailable")
                    LabeledContent("Runtime", value: store.health?.codeFingerprint ?? "Unavailable")
                    Text("The model runs on your Mac. The iOS Simulator can reach localhost. A physical iPhone needs a separately configured authenticated HTTPS API; localhost on the phone is the phone itself.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Prototype limits") {
                    Text("This private beta restores only conversations owned by the signed-in account. Native credentials are kept in this device’s Keychain. Short audio analysis uses the same bounded backend as web. Studio controls and voice are not included. A physical iPhone still requires trusted HTTPS connectivity and signing.")
                        .font(.footnote).foregroundStyle(.secondary)
                }
                Section("Fonts") {
                    Text("Inter and Unbounded · SIL Open Font License 1.1. Original licence notices are included with this app.").font(.footnote).foregroundStyle(.secondary)
                    NavigationLink("Inter licence") { FontLicenceView(name: "Inter") }
                    NavigationLink("Unbounded licence") { FontLicenceView(name: "Unbounded") }
                }
            }.navigationTitle("Settings")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
        }.tint(LabDesign.accent)
    }
}

private struct FontLicenceView: View {
    let name: String
    private var notice: String {
        guard let url = Bundle.main.url(forResource: "\(name)-OFL", withExtension: "txt", subdirectory: "Fonts"),
              let text = try? String(contentsOf: url, encoding: .utf8) else { return "The font licence notice is unavailable in this build." }
        return text
    }
    var body: some View {
        ScrollView { Text(verbatim: notice).font(.footnote).textSelection(.enabled).padding(20) }
            .navigationTitle("\(name) licence").navigationBarTitleDisplayMode(.inline)
    }
}

private func audioNumber(_ value: Double?, digits: Int = 2) -> String {
    guard let value, value.isFinite else { return "Unavailable" }
    return String(format: "%.*f", digits, value)
}

private struct AudioUploadView: View {
    @ObservedObject var store: ChatStore
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @State private var importing = false
    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 16) {
                    Text("Measure a short audio idea.").font(LabDesign.heading(21, relativeTo: .title2))
                    Text("WAV, FLAC, OGG and decoder-supported MP3. Up to 10 MiB, 60 seconds, two channels and 96 kHz. Convert M4A or video to WAV first.")
                        .font(LabDesign.body()).fixedSize(horizontal: false, vertical: true)
                    Button {
                        if store.busy && store.stage == "analyzing_audio" { store.stop() }
                        else { importing = true }
                    } label: {
                        Label(store.busy && store.stage == "analyzing_audio" ? "Stop analysis" : "Choose audio file", systemImage: store.busy ? "stop.fill" : "arrow.up.doc")
                            .font(LabDesign.body().weight(.semibold)).frame(maxWidth: .infinity, minHeight: 48)
                            .foregroundStyle(LabDesign.inkOnAccent).background(LabDesign.accent, in: RoundedRectangle(cornerRadius: 14))
                    }.buttonStyle(.plain)
                        .disabled(!store.signedIn || store.loading || (store.busy && store.stage != "analyzing_audio"))
                        .accessibilityHint("Uploads only to your configured authenticated API, then measures supported audio evidence")
                    if store.busy && store.stage == "analyzing_audio" {
                        HStack { ProgressView(); Text(store.statusText) }.accessibilityElement(children: .combine)
                    }
                    if let error = store.error { Text(error).foregroundStyle(LabDesign.danger).accessibilityLabel("Audio error. \(error)") }
                    if let audio = store.pendingAudio {
                        AudioAnalysisCard(analysis: audio)
                        Button("Ask Copilot about this clip") { dismiss() }
                            .frame(minHeight: 44).accessibilityHint("The next message attaches only the server-owned analysis reference")
                        Button("Remove audio attachment", role: .destructive) { store.removeAudio() }.frame(minHeight: 44).disabled(store.busy)
                    }
                    Text("Raw uploads are removed after processing. Accepted replies retain measurements; unaccepted analysis references expire after 30 days. No transcription, melody fit or instrument identification is provided.")
                        .font(LabDesign.body(13, relativeTo: .footnote)).foregroundStyle(LabDesign.muted(scheme)).fixedSize(horizontal: false, vertical: true)
                }.padding(20)
            }.navigationTitle("Audio analysis")
                .toolbar { ToolbarItem(placement: .confirmationAction) { Button("Done") { dismiss() } } }
                .fileImporter(isPresented: $importing, allowedContentTypes: [.audio], allowsMultipleSelection: false) { result in
                    switch result {
                    case let .success(urls): if let file = urls.first { store.selectAudio(file) }
                    case let .failure(error): store.error = error.localizedDescription
                    }
                }
        }.tint(LabDesign.accent)
    }
}

private struct AudioAnalysisCard: View {
    let analysis: AudioAnalysis
    @Environment(\.colorScheme) private var scheme
    @State private var segmentsExpanded = false
    @State private var methodExpanded = false
    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text(verbatim: analysis.filename).font(LabDesign.body().weight(.semibold)).textSelection(.enabled)
            if let measurements = analysis.measurements {
                let source = measurements.source
                Text("\(audioNumber(source.durationSeconds)) seconds · \(source.channelCount) channel(s) · \(source.sampleRateHz) Hz source · Nyquist \(audioNumber(source.nyquistHz, digits: 0)) Hz")
                Text("Measured spectrum through \(audioNumber(measurements.method.measuredFrequencyMaxHz, digits: 0)) Hz. Band boundaries are project conventions; proportions are not ideal mix targets.")
                Text("Sample levels are not LUFS or true peaks. Near-full-scale samples are an indicator, not proof of clipping.")
                ForEach(measurements.channels) { channel in AudioChannelCard(channel: channel) }
                AudioStereoText(stereo: measurements.stereo)
                DisclosureGroup(isExpanded: $segmentsExpanded) {
                    ForEach(measurements.segments) { segment in
                        VStack(alignment: .leading, spacing: 10) {
                            Text("\(audioNumber(segment.startSeconds))–\(audioNumber(segment.endSeconds)) seconds")
                                .font(LabDesign.body(14, relativeTo: .callout).weight(.semibold))
                                .accessibilityLabel("Audio segment from \(audioNumber(segment.startSeconds)) to \(audioNumber(segment.endSeconds)) seconds")
                            Text("Spectral resolution \(audioNumber(segment.frequencyResolutionHz)) Hz").font(LabDesign.body(12, relativeTo: .caption))
                            ForEach(segment.channels) { channel in AudioChannelCard(channel: channel) }
                            AudioStereoText(stereo: segment.stereo)
                        }.padding(.vertical, 8)
                    }
                } label: { Text("Timestamped measurements (\(measurements.segments.count))").frame(minHeight: 44) }
                    .accessibilityHint("Expands the measured evidence for each timestamped segment")
                ForEach(Array(measurements.limitations.enumerated()), id: \.offset) { _, limitation in Text(verbatim: limitation) }
                DisclosureGroup(isExpanded: $methodExpanded) {
                    VStack(alignment: .leading, spacing: 8) {
                        Text(verbatim: "\(measurements.method.spectralMethod); \(measurements.method.window). \(measurements.method.bandConvention)")
                        Text(verbatim: "\(measurements.method.levelMethod). \(measurements.method.stereoMethod).")
                        Text(verbatim: "Energy unit: \(measurements.method.bandEnergyUnit). Proportion denominator: \(measurements.method.proportionDenominator).")
                        Text("Older tempo/pitch/centroid estimates use at most \(measurements.method.heavyEstimateSampleRateHz) Hz; channel bands use the source rate.")
                        Text("Decode \(audioNumber(measurements.timings.decodeMs)) ms · Measurements \(audioNumber(measurements.timings.measurementMs)) ms · Estimates \(audioNumber(measurements.timings.legacyEstimatesMs)) ms · Processing \(audioNumber(measurements.timings.totalProcessingMs)) ms")
                    }
                } label: { Text("Measurement method and processing").frame(minHeight: 44) }
            } else { Text("This older analysis has no channel/band evidence. Upload the clip again for current measurements.") }
            if let date = analysis.createdAt { Text("Measured: \(date)") }
            if let date = analysis.expiresAt { Text("Reference expires: \(date)") }
            Text("Tempo and strongest pitch class are algorithmic estimates, not a confirmed tempo or musical key.")
            Text("Tempo estimate: \(audioNumber(analysis.metrics.bpm)) BPM (\(analysis.metrics.bpmConfidence)). Strongest pitch class: \(analysis.metrics.keyEstimate ?? "Unavailable") (\(analysis.metrics.keyConfidence)).")
            ForEach(Array(analysis.warnings.enumerated()), id: \.offset) { _, warning in Text(verbatim: warning).foregroundStyle(LabDesign.danger) }
        }.font(LabDesign.body(13, relativeTo: .footnote)).fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled).padding(12)
            .background(LabDesign.surface(scheme).opacity(0.65), in: RoundedRectangle(cornerRadius: 12))
    }
}
private struct AudioChannelCard: View {
    let channel: AudioChannel
    var body: some View {
        VStack(alignment: .leading, spacing: 7) {
            Text(verbatim: channel.label).font(LabDesign.body(14, relativeTo: .callout).weight(.semibold))
            Text("Sample RMS \(audioNumber(channel.rmsDbfs)) dBFS · Sample peak \(audioNumber(channel.samplePeakDbfs)) dBFS · Crest \(audioNumber(channel.crestDb)) dB")
            Text("Near full scale: \(audioNumber(channel.nearFullScalePercent))% · Below −60 dBFS: \(audioNumber(channel.belowMinus60DbfsPercent))%")
            ForEach(channel.bands) { band in
                VStack(alignment: .leading, spacing: 3) {
                    Text("\(band.label) (\(audioNumber(band.requestedLowHz, digits: 0))–\(audioNumber(band.requestedHighHz, digits: 0)) Hz)")
                    Text(band.proportion.map { "\(audioNumber($0 * 100, digits: 1))% of measured spectrum" } ?? "Unavailable")
                    Text("Coverage: \(band.coverage)" + (band.coverage == "partial" ? ", through \(audioNumber(band.measuredHighHz, digits: 0)) Hz" : ""))
                        .font(LabDesign.body(12, relativeTo: .caption)).foregroundStyle(.secondary)
                }.accessibilityElement(children: .combine)
            }
        }.padding(.vertical, 8)
    }
}
private struct AudioStereoText: View {
    let stereo: AudioStereo
    var body: some View {
        Text(stereo.applicable
             ? "Stereo correlation \(audioNumber(stereo.correlation, digits: 3)) · Mono average relative energy \(audioNumber(stereo.monoSumRelativeDb)) dB. Correlation/energy alone do not establish the cause."
             : "Mono input; stereo comparison is unavailable.")
    }
}
