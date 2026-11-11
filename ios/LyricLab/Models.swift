import Foundation

/// Transport values remain JSON data. Music calculations belong to the API.
indirect enum JSONValue: Codable, Equatable, Sendable {
    case string(String), number(Double), bool(Bool), null
    case array([JSONValue]), object([String: JSONValue])

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        if container.decodeNil() { self = .null }
        else if let value = try? container.decode(Bool.self) { self = .bool(value) }
        else if let value = try? container.decode(Double.self) { self = .number(value) }
        else if let value = try? container.decode(String.self) { self = .string(value) }
        else if let value = try? container.decode([JSONValue].self) { self = .array(value) }
        else { self = .object(try container.decode([String: JSONValue].self)) }
    }

    func encode(to encoder: Encoder) throws {
        var container = encoder.singleValueContainer()
        switch self {
        case let .string(value): try container.encode(value)
        case let .number(value): try container.encode(value)
        case let .bool(value): try container.encode(value)
        case .null: try container.encodeNil()
        case let .array(value): try container.encode(value)
        case let .object(value): try container.encode(value)
        }
    }
}

struct TheoryResult: Codable, Identifiable, Equatable, Sendable {
    enum Status: String, Codable, Sendable {
        case success, unsupported
        case clarificationNeeded = "clarification_needed"
        var title: String {
            switch self {
            case .success: "Computed"
            case .unsupported: "Unsupported"
            case .clarificationNeeded: "Needs input"
            }
        }
    }
    var id: String
    var operation: String
    var inputs: [String: JSONValue]
    var output: [String: JSONValue]
    var units: [String: String]
    var assumptions: [String]
    var supportedScope: String
    var toolVersion: String
    var status: Status
    var display: String
    var clarification: String?
}

struct SourceCitation: Codable, Identifiable, Equatable, Sendable {
    var title: String
    var url: String?
    var kind: String?
    var marker: String?
    var publisher: String?
    var publishedAt: String?
    var retrievedAt: String?
    var verificationStatus: String?
    var publicationDateSource: String?
    var sourceExcerpt: String?
    var provider: String?
    var sourceKind: String?
    var pageExcerpt: String?
    var pageCheckedAt: String?
    var searchRetrievedAt: String?
    var modifiedAt: String?
    var modificationDateSource: String?
    var eventAt: String?
    var eventDateSource: String?
    var pageStatus: String?
    var searchExcerpt: String?
    var license: String?
    var licenseUrl: String?
    var provenance: [String: JSONValue]?
    var id: String { "\(marker ?? "")|\(url ?? "")|\(title)" }
    var link: URL? { Self.safeLink(url) }
    var licenseLink: URL? { Self.safeLink(licenseUrl) }
    static func safeLink(_ value: String?) -> URL? {
        guard let url = value, let link = URL(string: url), link.scheme?.lowercased() == "https",
              let host = link.host?.lowercased(), !host.isEmpty,
              link.user == nil, link.password == nil,
              !url.unicodeScalars.contains(where: { CharacterSet.controlCharacters.contains($0) }),
              !["localhost", "::1", "[::1]"].contains(host), !host.hasSuffix(".localhost"),
              !host.hasSuffix(".local"), !host.hasPrefix("127."), !host.hasPrefix("10."),
              !host.hasPrefix("192.168."), !host.hasPrefix("169.254.") else { return nil }
        if host.contains(":"), ["fc", "fd", "fe80:", "[fc", "[fd", "[fe80:", "::ffff:", "[::ffff:"].contains(where: host.hasPrefix) { return nil }
        let components = host.split(separator: ".")
        if components.count == 4, components.allSatisfy({ Int($0) != nil }),
           let first = Int(components[0]), let second = Int(components[1]),
           first == 0 || first >= 224 || (first == 172 && (16...31).contains(second)) { return nil }
        return link
    }
}

struct CreativeProfile: Codable, Sendable {
    var role: String
    var genres: [String]
    var goals: [String]
    var preferences: [String: String]
}

struct ResponseQuality: Codable, Sendable {
    var status: String
    var retryCount: Int
    var ruleIds: [String]
    var advisoryIds: [String]
    var retryReasonIds: [String]
    var buffered: Bool
    var requestId: String?
}

struct ChatResponse: Codable, Sendable {
    var sessionId: String
    var reply: String
    var role: String
    var profile: CreativeProfile
    var provider: String
    var suggestedActions: [String]
    var sources: [SourceCitation]
    var performance: [String: Double]?
    var quality: ResponseQuality?
    var toolEvidence: [TheoryResult]?
    var audioEvidence: [AudioAnalysis]?
    var components: [String]?
    var retrieval: RetrievalMetadata?
}

struct RetrievalMetadata: Codable, Sendable {
    var provider: String?
    var attempted: Bool?
    var status: String?
    var cacheStatus: String?
    var resultCount: Int?
    var verifiedCount: Int?
    var usedSourceCount: Int?
    var failureCategory: String?
}

struct StoredMessage: Codable, Sendable {
    var role: String
    var content: String
    var sources: [SourceCitation]?
    var toolEvidence: [TheoryResult]?
    var audioEvidence: [AudioAnalysis]?
    var components: [String]?
}

struct StoredSession: Codable, Sendable {
    var profile: CreativeProfile
    var messages: [StoredMessage]
}

struct Health: Decodable, Sendable {
    var status: String
    var provider: String?
    var model: String?
    var runLabel: String?
    var codeFingerprint: String?
}

struct AuthUser: Codable, Equatable, Sendable {
    var id: String
    var username: String
}

struct AuthResponse: Codable, Sendable {
    var user: AuthUser
    var expiresAt: String
    var accessToken: String?
    var csrfToken: String?
    var tokenType: String?
}

struct OwnedConversation: Decodable, Identifiable, Sendable {
    var id: String
    var role: String
    var createdAt: String
    var updatedAt: String
    var messageCount: Int
}

struct ConversationListing: Decodable, Sendable {
    var sessions: [OwnedConversation]
}

struct StreamEvent: Decodable, Sendable {
    var type: String
    var stage: String?
    var text: String?
    var response: ChatResponse?
    var message: String?
    var code: String?
    var retryCount: Int?
    var ruleIds: [String]?
    var requestId: String?
}

struct ChatMessage: Identifiable {
    var id = UUID()
    var role: String
    var content: String
    var sources: [SourceCitation] = []
    var toolEvidence: [TheoryResult] = []
    var audioEvidence: [AudioAnalysis] = []
    var components: [String] = []
}

/// Values and measurement methods come from the one backend; no DSP runs here.
struct AudioAnalysis: Codable, Identifiable, Equatable, Sendable {
    var filename: String
    var metrics: AudioMetrics
    var warnings: [String]
    var suggestions: [String]
    var provider: String?
    var analysisId: String?
    var analysisVersion: String?
    var createdAt: String?
    var expiresAt: String?
    var status: String?
    var measurements: AudioMeasurements?
    var assetSha256: String?
    var limitations: [String]?
    var id: String { analysisId ?? filename }
}
struct AudioMetrics: Codable, Equatable, Sendable {
    var durationSeconds: Double
    var sampleRateHz: Int
    var bpm: Double?
    var keyEstimate: String?
    var rmsDbfs: Double
    var peakDbfs: Double
    var clippingPercent: Double
    var silencePercent: Double
    var spectralCentroidHz: Double?
    var bpmConfidence: String
    var keyConfidence: String
    var analysisNotes: [String]
}
struct AudioSource: Codable, Equatable, Sendable {
    var sampleRateHz: Int
    var channelCount: Int
    var sampleCount: Int
    var durationSeconds: Double
    var nyquistHz: Double
}
struct AudioMethod: Codable, Equatable, Sendable {
    var spectralMethod: String
    var window: String
    var frameSizeSamples: Int
    var hopSizeSamples: Int
    var bandConvention: String
    var measuredFrequencyMaxHz: Double
    var bandEnergyUnit: String
    var proportionDenominator: String
    var levelMethod: String
    var stereoMethod: String
    var heavyEstimateSampleRateHz: Int
    var sources: [String]
}
struct AudioBand: Codable, Equatable, Identifiable, Sendable {
    var bandId: String
    var label: String
    var requestedLowHz: Double
    var requestedHighHz: Double
    var measuredLowHz: Double?
    var measuredHighHz: Double?
    var coverage: String
    var meanSquareEnergy: Double?
    var proportion: Double?
    var id: String { bandId }
}
struct AudioChannel: Codable, Equatable, Identifiable, Sendable {
    var channelIndex: Int
    var label: String
    var rmsDbfs: Double
    var samplePeakDbfs: Double
    var crestDb: Double?
    var nearFullScalePercent: Double
    var belowMinus60DbfsPercent: Double
    var bands: [AudioBand]
    var id: Int { channelIndex }
}
struct AudioStereo: Codable, Equatable, Sendable {
    var applicable: Bool
    var correlation: Double?
    var meanChannelEnergy: Double
    var monoSumEnergy: Double
    var monoSumRelativeDb: Double?
}
struct AudioSegment: Codable, Equatable, Identifiable, Sendable {
    var startSeconds: Double
    var endSeconds: Double
    var spectralFrameSizeSamples: Int
    var spectralHopSizeSamples: Int
    var frequencyResolutionHz: Double
    var channels: [AudioChannel]
    var stereo: AudioStereo
    var id: Double { startSeconds }
}
struct AudioTimings: Codable, Equatable, Sendable {
    var decodeMs: Double
    var measurementMs: Double
    var legacyEstimatesMs: Double
    var totalProcessingMs: Double
}
struct AudioMeasurements: Codable, Equatable, Sendable {
    var analysisVersion: String
    var source: AudioSource
    var method: AudioMethod
    var channels: [AudioChannel]
    var stereo: AudioStereo
    var segments: [AudioSegment]
    var timings: AudioTimings
    var limitations: [String]
}

enum MusicRole: String, CaseIterable, Identifiable {
    case general, singer, producer, dj, musician
    var id: String { rawValue }
    var title: String { self == .dj ? "DJ" : rawValue.capitalized }
    var detail: String {
        switch self {
        case .dj: "Sets, transitions, energy"
        case .singer: "Vocals, hooks, recording"
        case .producer: "Arrangement, sound, mix"
        case .musician: "Harmony, technique, melody"
        case .general: "Music and platform help"
        }
    }
}
