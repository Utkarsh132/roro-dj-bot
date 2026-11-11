import Foundation

/// Actual shared client decoder and link policy. Fixtures establish compatibility,
/// not provider availability, publication truth, model quality or visible UI.
@main
struct LiveEvidenceCheck {
    static func main() throws {
        let fixture = try JSONSerialization.jsonObject(with: Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))) as! [String: Any]
        var response = fixture["response"] as! [String: Any]
        let source: [String: Any] = [
            "title": "Official release announcement", "url": "https://www.ableton.com/en/release-notes/live-12/",
            "marker": "[W1]", "kind": "web", "publisher": "Ableton", "provider": "fixture-provider",
            "source_kind": "official_announcement", "published_at": "2026-10-01",
            "publication_date_source": "page_metadata", "modified_at": "2026-10-02",
            "modification_date_source": "page_metadata", "event_at": "2026-10-03",
            "event_date_source": "page_metadata", "page_status": "verified", "search_excerpt": "Fixture search result snippet.",
            "page_checked_at": "2026-10-08T12:00:00Z", "search_retrieved_at": "2026-10-08T11:59:59Z",
            "retrieved_at": "2026-10-08T12:00:00Z", "verification_status": "page_verified",
            "page_excerpt": "Fixture supporting page evidence; no current-release claim.",
            "source_excerpt": "Fixture search excerpt."
            , "license": "Fixture licence", "license_url": "https://example.com/license",
            "provenance": ["raw_key": ["nested_key": "preserved fixture data"]]
        ]
        response["sources"] = [source]
        response["retrieval"] = ["provider": "fixture-provider", "attempted": true, "status": "verified", "cache_status": "miss", "result_count": 1, "verified_count": 1, "used_source_count": 1]
        let decoded = try APIClient.decode(ChatResponse.self, from: JSONSerialization.data(withJSONObject: response))
        precondition(decoded.sources[0].pageExcerpt == source["page_excerpt"] as? String)
        precondition(decoded.sources[0].pageCheckedAt == source["page_checked_at"] as? String)
        precondition(decoded.sources[0].searchRetrievedAt == source["search_retrieved_at"] as? String)
        precondition(decoded.sources[0].modifiedAt == source["modified_at"] as? String)
        precondition(decoded.sources[0].modificationDateSource == "page_metadata")
        precondition(decoded.sources[0].eventAt == "2026-10-03")
        precondition(decoded.sources[0].eventDateSource == "page_metadata" && decoded.sources[0].pageStatus == "verified")
        precondition(decoded.sources[0].searchExcerpt == "Fixture search result snippet.")
        precondition(decoded.sources[0].license == "Fixture licence" && decoded.sources[0].licenseLink != nil)
        precondition(decoded.sources[0].provenance?["raw_key"] == .object(["nested_key": .string("preserved fixture data")]))
        precondition(decoded.sources[0].provider == "fixture-provider")
        precondition(decoded.sources[0].sourceKind == "official_announcement")
        precondition(decoded.retrieval?.usedSourceCount == 1 && decoded.retrieval?.attempted == true)
        let restored: [String: Any] = ["profile": response["profile"]!, "messages": [["role": "assistant", "content": response["reply"]!, "sources": [source], "tool_evidence": response["tool_evidence"]!]]]
        let history = try APIClient.decode(StoredSession.self, from: JSONSerialization.data(withJSONObject: restored))
        precondition(history.messages[0].sources?[0].pageExcerpt == decoded.sources[0].pageExcerpt)
        precondition(history.messages[0].sources == decoded.sources)
        precondition(history.messages[0].sources?[0].link == decoded.sources[0].link)
        precondition(history.messages[0].toolEvidence == decoded.toolEvidence)
        let legacy = try APIClient.decode(ChatResponse.self, from: JSONSerialization.data(withJSONObject: fixture["legacy_response"]!))
        precondition(legacy.retrieval == nil && legacy.toolEvidence == nil)
        print("PASS: New optional live evidence/date/provider fields decode and restore; legacy absent fields remain compatible.")
        let rejected = ["javascript:alert(1)", "file:///etc/passwd", "data:text/html,test", "http://example.com", "https://user:password@example.com", "https://localhost/x", "https://127.0.0.1/x", "https://10.0.0.1", "https://192.168.1.2", "https://172.16.0.1", "https://169.254.169.254", "https://[::1]", "https://[fd00::1]", "https://[fe80::1]", "https://[::ffff:127.0.0.1]"]
        for value in rejected {
            var candidate = decoded.sources[0]; candidate.url = value
            precondition(candidate.link == nil, "Unsafe source URL was enabled: \(value)")
        }
        for value in ["https://www.ableton.com/en/release-notes/live-12/", "https://fc.example.com/article", "https://fd.example.com/article"] {
            var candidate = decoded.sources[0]; candidate.url = value
            precondition(candidate.link != nil)
        }
        print("PASS: Source links allow credential-free public HTTPS and reject insecure, credential-bearing, unsafe-scheme or literal-private destinations.")
        print("This is a local client policy; server safe-fetch DNS/redirect protection remains authoritative.")
    }
}
