import Foundation

struct TheoryTransportFixtures: Decodable {
    var response: ChatResponse
    var legacyResponse: ChatResponse
    var history: StoredSession
    var legacyHistory: StoredSession
}

@main
struct TheoryEvidenceCheck {
    static func main() throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        let fixture = try APIClient.decode(TheoryTransportFixtures.self, from: data)
        let evidence = try required(fixture.response.toolEvidence)
        precondition(evidence.count == 4)
        precondition(fixture.response.quality?.status == "fallback")
        precondition(fixture.history.messages.last?.toolEvidence == evidence)
        precondition(fixture.history.messages.last?.content == fixture.response.reply)
        precondition(evidence[0].output["notes"] == .array([.string("Bb"), .string("Db"), .string("F")]))
        precondition(evidence[0].output["is_supported"] == .bool(true))
        precondition(evidence[0].output["optional"] == .null)
        precondition(evidence[1].output["seconds"] == .string("80"))
        precondition(evidence[1].output["nested"] == .object(["raw_key": .number(0.5)]))
        precondition(evidence[2].status == .clarificationNeeded && evidence[2].output.isEmpty)
        precondition(evidence[3].status == .unsupported && evidence[3].output.isEmpty)
        let encoder = JSONEncoder()
        encoder.keyEncodingStrategy = .convertToSnakeCase
        let roundtrip = try APIClient.decode([TheoryResult].self, from: encoder.encode(evidence))
        precondition(roundtrip == evidence)
        precondition(fixture.legacyResponse.toolEvidence == nil)
        precondition(fixture.legacyHistory.messages.last?.toolEvidence == nil)
        print("PASS: Shared evidence response/history, all statuses, fallback, nested JSON, legacy absence and exact Codable roundtrip.")
    }

    private static func required<T>(_ value: T?) throws -> T {
        guard let value else { throw APIError.message("Fixture evidence is missing.") }
        return value
    }
}
