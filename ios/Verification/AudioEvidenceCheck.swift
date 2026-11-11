import Foundation

@main
struct AudioEvidenceCheck {
    static func main() throws {
        let data = try Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[1]))
        struct Fixture: Decodable { var analysis: AudioAnalysis; var response: ChatResponse; var history: StoredSession; var legacyHistory: StoredSession }
        let fixture = try APIClient.decode(Fixture.self, from: data)
        precondition(fixture.analysis.analysisId == "2e5a93ad-dfa7-4d23-9ec8-2e18b3517732")
        let measurements = fixture.analysis.measurements!
        precondition(measurements.source.sampleRateHz == 8000 && measurements.source.nyquistHz == 4000)
        precondition(measurements.channels.count == 2 && measurements.channels[0].label == "Left")
        precondition(measurements.channels[0].bands.last?.coverage == "unavailable")
        precondition(measurements.channels[0].bands.last?.proportion == nil)
        precondition(measurements.channels[0].bands[4].coverage == "partial")
        precondition(measurements.stereo.correlation == -1 && measurements.stereo.monoSumRelativeDb == nil)
        precondition(measurements.segments[0].startSeconds == 0 && measurements.segments[0].endSeconds == 1)
        precondition(fixture.response.audioEvidence == fixture.history.messages[0].audioEvidence)
        precondition(fixture.history.messages[0].components == ["audio_measurements"])
        precondition(fixture.legacyHistory.messages[0].audioEvidence == nil)
        for (name, size) in [("clip.wav", 0), ("clip.wav", 10 * 1024 * 1024 + 1), ("clip.m4a", 1)] {
            do { try APIClient.validateAudio(filename: name, size: size); preconditionFailure("Invalid audio accepted") } catch is APIError { }
        }
        try APIClient.validateAudio(filename: "clip.WAV", size: 10 * 1024 * 1024)
        print("PASS: Native audio optional/legacy decoding, complete source-rate channels/bands/segments, null coverage, exact accepted/history equality and file bounds. No DSP or musical usefulness claim.")
    }
}
