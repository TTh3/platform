import CryptoKit
import Foundation
import SherpaOnnxC

private let speechBreak = try! NSRegularExpression(pattern: #"[?!？！]+[”’"')\]）」』】》»]*"#)

func speechParts(_ text: String) -> [String] {
    let source = text as NSString
    let end = NSRange(location: source.length, length: 0)
    let breaks = speechBreak.matches(in: text, range: NSRange(location: 0, length: source.length)).map(\.range)
    var start = 0
    return (breaks + [end]).compactMap { boundary in
        let part = source.substring(with: NSRange(location: start, length: boundary.location - start))
            .replacingOccurrences(of: "[¿¡]", with: "", options: .regularExpression)
            .trimmingCharacters(in: .whitespacesAndNewlines)
        start = NSMaxRange(boundary)
        return part.range(of: #"[\p{L}\p{N}]"#, options: .regularExpression) == nil ? nil : part
    }
}

/// The sherpa-onnx configuration a voice package is run with.
enum VoiceEngine { case kokoro, melo }

/// A catalogue voice package (`packages/backend/config/generation-models.json`, #886, #888) this phone runs, the iOS
/// counterpart of the desktop's `voices.ts`. The URL, size and checksum are pinned here and never read from a job or the
/// server: a job names only a model and version, and every URL is the upstream sherpa-onnx release asset, never an FAS
/// host. `ContributeTests` checks each package against the catalogue file.
struct VoicePackage: Equatable {
    let id: ModelId
    let engine: VoiceEngine
    /// Shown in Contribute.
    let name: String
    /// What it speaks, for Contribute.
    let languages: String
    let url: URL
    let sha256: String
    let downloadBytes: Int64
    let installedBytes: Int64
    /// The folder in Application Support it installs into (Kokoro v1.0 keeps `kokoro`, where it was first installed).
    let dir: String
    /// The folder the archive unpacks into, under `dir`.
    let root: String
    /// Speaker names in the package's speaker order: a voice's index is its speaker id.
    let voices: [String]
    /// Text normalisers in the package: dates, phone numbers, then other numbers read as Chinese.
    let rules: [String]

    /// `model@version`, how the setting for the packages the user asked for names it.
    var key: String { "\(id.model)@\(id.version)" }
    /// Free storage a download waits for (#792): the archive and the unpacked model side by side, and 1 GB left over.
    var spaceNeeded: Int64 { downloadBytes + installedBytes + 1_000_000_000 }

    private static let release = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/"
    private static let kokoroRules = ["date-zh.fst", "phone-zh.fst", "number-zh.fst"]

    /// Speaker ids of `kokoro-multi-lang-v1_0`'s `voices.bin`, from the sherpa-onnx model docs.
    private static let kokoroV10 = [
        "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah",
        "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
        "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis", "ef_dora", "em_alex",
        "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi", "if_sara", "im_nicola", "jf_alpha", "jf_gongitsune", "jf_nezumi",
        "jf_tebukuro", "jm_kumo", "pf_dora", "pm_alex", "pm_santa", "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi", "zm_yunjian",
        "zm_yunxi", "zm_yunxia", "zm_yunyang", "em_santa",
    ]

    /// `kokoro-multi-lang-v1_1`: 103 speakers, in the sorted order of the model's `voices` folder.
    private static let kokoroV11 = [
        "af_maple", "af_sol", "bf_vale", "zf_001", "zf_002", "zf_003", "zf_004", "zf_005",
        "zf_006", "zf_007", "zf_008", "zf_017", "zf_018", "zf_019", "zf_021", "zf_022",
        "zf_023", "zf_024", "zf_026", "zf_027", "zf_028", "zf_032", "zf_036", "zf_038",
        "zf_039", "zf_040", "zf_042", "zf_043", "zf_044", "zf_046", "zf_047", "zf_048",
        "zf_049", "zf_051", "zf_059", "zf_060", "zf_067", "zf_070", "zf_071", "zf_072",
        "zf_073", "zf_074", "zf_075", "zf_076", "zf_077", "zf_078", "zf_079", "zf_083",
        "zf_084", "zf_085", "zf_086", "zf_087", "zf_088", "zf_090", "zf_092", "zf_093",
        "zf_094", "zf_099", "zm_009", "zm_010", "zm_011", "zm_012", "zm_013", "zm_014",
        "zm_015", "zm_016", "zm_020", "zm_025", "zm_029", "zm_030", "zm_031", "zm_033",
        "zm_034", "zm_035", "zm_037", "zm_041", "zm_045", "zm_050", "zm_052", "zm_053",
        "zm_054", "zm_055", "zm_056", "zm_057", "zm_058", "zm_061", "zm_062", "zm_063",
        "zm_064", "zm_065", "zm_066", "zm_068", "zm_069", "zm_080", "zm_081", "zm_082",
        "zm_089", "zm_091", "zm_095", "zm_096", "zm_097", "zm_098", "zm_100",
    ]

    static let all: [VoicePackage] = [
        VoicePackage(id: ModelId(model: "kokoro", version: "v1.0"), engine: .kokoro, name: "Kokoro v1.0",
                     languages: "English, Spanish, Mandarin", url: URL(string: release + "kokoro-multi-lang-v1_0.tar.bz2")!,
                     sha256: "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4", downloadBytes: 349_886_476,
                     installedBytes: 401_239_297, dir: "kokoro", root: "kokoro-multi-lang-v1_0", voices: kokoroV10, rules: kokoroRules),
        VoicePackage(id: ModelId(model: "kokoro", version: "v1.1-zh"), engine: .kokoro, name: "Kokoro v1.1-zh",
                     languages: "Mandarin (about 100 voices), English", url: URL(string: release + "kokoro-multi-lang-v1_1.tar.bz2")!,
                     sha256: "b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed", downloadBytes: 364_855_331,
                     installedBytes: 426_584_734, dir: "voices-kokoro-v1.1-zh", root: "kokoro-multi-lang-v1_1", voices: kokoroV11, rules: kokoroRules),
        VoicePackage(id: ModelId(model: "melotts", version: "zh_en"), engine: .melo, name: "MeloTTS Chinese and English",
                     languages: "Mandarin with English", url: URL(string: release + "vits-melo-tts-zh_en.tar.bz2")!,
                     sha256: "e58351ed7149f290a54534538badd4077cdbe6fddc964b24d0bee870415d1514", downloadBytes: 167_006_755,
                     installedBytes: 191_246_256, dir: "voices-melotts-zh_en", root: "vits-melo-tts-zh_en", voices: ["melo"],
                     rules: ["date.fst", "phone.fst", "number.fst", "new_heteronym.fst"]),
    ]

    /// Kokoro v1.0, the package opting in to an app asks for.
    static let standard = all[0]

    /// The package for a set or job's model and version, or nil.
    static func find(_ id: ModelId) -> VoicePackage? { all.first { $0.id == id } }
}

/// One voice package on this phone (#733, #886): downloaded only when asked, from its pinned upstream URL, checked against
/// its pinned SHA-256 before anything is unpacked, and kept in backup-excluded storage under `dir`.
final class VoiceModel: @unchecked Sendable {
    let package: VoicePackage
    /// Free storage for important use on this phone, nil when iOS does not say.
    static func freeBytes() -> Int64? {
        (try? URL(fileURLWithPath: NSHomeDirectory()).resourceValues(forKeys: [.volumeAvailableCapacityForImportantUsageKey]))?
            .volumeAvailableCapacityForImportantUsage
    }

    /// A job's `params` as (speaker id, speed): `{ voice }` (a name of the package) and optionally `{ speed }` (0.5-2, default 1).
    /// Anything else, or a missing voice, returns nil and the job is refused: never a guess.
    func params(_ params: [String: Any]) -> (sid: Int32, speed: Float)? {
        guard params.keys.allSatisfy({ $0 == "voice" || $0 == "speed" }),
              let voice = params["voice"] as? String, let sid = package.voices.firstIndex(of: voice) else { return nil }
        var speed: Float = 1
        if let value = params["speed"] {
            guard let number = value as? NSNumber, CFGetTypeID(number) != CFBooleanGetTypeID() else { return nil }
            speed = number.floatValue
        }
        return (0.5...2).contains(speed) ? (Int32(sid), speed) : nil
    }

    /// How a job is spoken (#812). Kokoro: a set naming no language goes by the voice: Mandarin for `zf_`/`zm_`, Spanish for
    /// `ef_`/`em_`, otherwise English sentences as before. A set naming one (#810) must be English (`en`, with an
    /// `a…`/`b…` voice), Spanish (`es`, `e…`) or Mandarin (`zh`, e.g. `zh-Hans`, `z…`); anything else is nil. MeloTTS has
    /// one voice that reads Mandarin with English inside it: `zh` (also the default) or `en`.
    func language(_ params: [String: Any], tag: String?) -> Language? {
        if package.engine == .melo {
            guard let tag else { return .mandarin }
            return switch tag.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)[0].lowercased() {
            case "zh": .mandarin
            case "en": .english
            default: nil
            }
        }
        guard let voice = (params["voice"] as? String)?.first else { return nil }
        let byVoice: Language = switch voice { case "z": .mandarin; case "e": .spanish; default: .english }
        guard let tag else { return byVoice }
        let named: Language? = switch tag.split(separator: "-", maxSplits: 1, omittingEmptySubsequences: false)[0].lowercased() {
        case "en": voice == "a" || voice == "b" ? .english : nil
        case "es": .spanish
        case "zh": .mandarin
        default: nil
        }
        return named == byVoice ? named : nil
    }

    static var baseDirectory: URL { FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0] }

    let dir: URL
    var root: URL { dir.appendingPathComponent(package.root, isDirectory: true) }
    private var marker: URL { dir.appendingPathComponent("installed") }
    var installed: Bool { FileManager.default.fileExists(atPath: marker.path) }

    init(_ package: VoicePackage, dir: URL? = nil) {
        self.package = package
        self.dir = dir ?? Self.baseDirectory.appendingPathComponent(package.dir, isDirectory: true)
    }

    /// Downloads, verifies and unpacks. `progress` gets bytes downloaded. Returns false when `keepGoing` stopped it.
    /// `cellular`: whether the download may use an expensive or constrained network (a tap on Download, not background work).
    /// Refused, with nothing downloaded, while `free` storage is under the package's `spaceNeeded`.
    func install(source: URL? = nil, sha256: String? = nil, cellular: Bool = true, free: Int64? = VoiceModel.freeBytes(),
                 progress: @escaping (Int64) -> Void = { _ in }, keepGoing: @escaping () -> Bool = { true }) async throws -> Bool {
        if installed { return true }
        if let free, free < package.spaceNeeded {
            throw CompanionError("Not enough free storage for the voice model. It needs \(package.spaceNeeded / 1_000_000) MB free, so 1 GB is left after it installs.")
        }
        let files = FileManager.default
        try? files.removeItem(at: dir)
        try files.createDirectory(at: dir, withIntermediateDirectories: true)
        var excluded = URLResourceValues()
        excluded.isExcludedFromBackup = true
        var folder = dir
        try folder.setResourceValues(excluded)
        let archive = dir.appendingPathComponent("download.part")
        defer {
            try? files.removeItem(at: archive)
            if !installed { try? files.removeItem(at: dir) }
        }
        guard try await download(source ?? package.url, to: archive, cellular: cellular, progress: progress, keepGoing: keepGoing), keepGoing() else { return false }
        guard try Self.sha256(of: archive) == (sha256 ?? package.sha256) else {
            throw CompanionError("The voice model download did not match its checksum. Nothing was installed.")
        }
        try TarBz2.extract(archive, into: dir)
        guard files.createFile(atPath: marker.path, contents: nil) else { throw CompanionError("Could not save the voice model.") }
        return true
    }

    func delete() { try? FileManager.default.removeItem(at: dir) }

    private func download(_ source: URL, to archive: URL, cellular: Bool, progress: @escaping (Int64) -> Void,
                          keepGoing: @escaping () -> Bool) async throws -> Bool {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.allowsExpensiveNetworkAccess = cellular
        configuration.allowsConstrainedNetworkAccess = cellular
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 6 * 3600
        let session = URLSession(configuration: configuration)
        defer { session.finishTasksAndInvalidate() }
        return try await withCheckedThrowingContinuation { continuation in
            let task = session.downloadTask(with: source) { temporary, response, error in
                if let error {
                    if (error as? URLError)?.code == .cancelled { continuation.resume(returning: false) } else { continuation.resume(throwing: error) }
                    return
                }
                if let status = (response as? HTTPURLResponse)?.statusCode, status != 200 {
                    continuation.resume(throwing: CompanionError("Could not download the voice model (\(status)).")); return
                }
                do {
                    guard let temporary else { throw CompanionError("Could not download the voice model.") }
                    try FileManager.default.moveItem(at: temporary, to: archive)
                    continuation.resume(returning: true)
                } catch { continuation.resume(throwing: error) }
            }
            task.resume()
            Task.detached {
                var last: Int64 = 0
                while task.state == .running {
                    if !keepGoing() { task.cancel(); break }
                    let received = task.countOfBytesReceived
                    if received - last >= 4 * 1024 * 1024 { last = received; progress(received) }
                    try? await Task.sleep(for: .milliseconds(250))
                }
            }
        }
    }

    static func sha256(of file: URL) throws -> String {
        let input = try FileHandle(forReadingFrom: file)
        defer { try? input.close() }
        var hash = SHA256()
        while let chunk = try input.read(upToCount: 1 << 20), !chunk.isEmpty { hash.update(data: chunk) }
        return hash.finalize().map { String(format: "%02x", $0) }.joined()
    }
}

/// Unpacks a `.tar.bz2` as it streams (libbz2 from the SDK): regular files and directories only, every path inside the
/// target folder. Anything else (links, devices, paths that leave the folder) refuses the whole archive.
enum TarBz2 {
    static func extract(_ archive: URL, into dir: URL) throws {
        let reader = try Bz2Reader(archive)
        defer { reader.close() }
        let base = dir.standardizedFileURL.path + "/"
        while true {
            let header = try reader.read(512)
            if header.count < 512 || header.allSatisfy({ $0 == 0 }) { return }
            func field(_ offset: Int, _ length: Int) -> String {
                let bytes = header[offset..<offset + length].prefix { $0 != 0 }
                return String(decoding: bytes, as: UTF8.self)
            }
            var name = field(0, 100)
            if field(257, 5) == "ustar", case let prefix = field(345, 155), !prefix.isEmpty { name = prefix + "/" + name }
            guard let size = Int(field(124, 12).trimmingCharacters(in: .whitespaces), radix: 8) else { throw unexpected() }
            let out = dir.appendingPathComponent(name).standardizedFileURL
            guard out.path.hasPrefix(base) else { throw CompanionError("Unexpected path in the voice model.") }
            switch header[156] {
            case UInt8(ascii: "5"):
                try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)
            case UInt8(ascii: "0"), 0:
                try FileManager.default.createDirectory(at: out.deletingLastPathComponent(), withIntermediateDirectories: true)
                guard FileManager.default.createFile(atPath: out.path, contents: nil) else { throw unexpected() }
                let handle = try FileHandle(forWritingTo: out)
                defer { try? handle.close() }
                var left = size
                while left > 0 {
                    let chunk = try reader.read(min(left, 1 << 20))
                    guard !chunk.isEmpty else { throw unexpected() }
                    try handle.write(contentsOf: chunk)
                    left -= chunk.count
                }
            default:
                throw unexpected() // links and devices
            }
            let padding = (512 - size % 512) % 512
            if header[156] != UInt8(ascii: "5"), padding > 0 { _ = try reader.read(padding) }
        }
    }

    private static func unexpected() -> CompanionError { CompanionError("Unexpected entry in the voice model.") }
}

/// A bzip2 file as a byte stream.
private final class Bz2Reader {
    private let input: FileHandle
    private var stream = bz_stream()
    private var inputBuffer = Data()
    private var ended = false

    init(_ file: URL) throws {
        input = try FileHandle(forReadingFrom: file)
        guard BZ2_bzDecompressInit(&stream, 0, 0) == BZ_OK else { try? input.close(); throw CompanionError("Could not unpack the voice model.") }
    }

    func close() {
        BZ2_bzDecompressEnd(&stream)
        try? input.close()
    }

    /// Up to `count` bytes; fewer only at the end of the stream.
    func read(_ count: Int) throws -> Data {
        var out = Data(count: count)
        var filled = 0
        while filled < count && !ended {
            if stream.avail_in == 0 {
                inputBuffer = try input.read(upToCount: 1 << 16) ?? Data()
                if inputBuffer.isEmpty { throw CompanionError("The voice model archive is truncated.") }
            }
            let status: Int32 = inputBuffer.withUnsafeMutableBytes { inBytes in
                out.withUnsafeMutableBytes { outBytes in
                    if stream.avail_in == 0 {
                        stream.next_in = inBytes.baseAddress!.assumingMemoryBound(to: CChar.self)
                        stream.avail_in = UInt32(inBytes.count)
                    } else {
                        // Same buffer as last time: point at what is left of it.
                        stream.next_in = inBytes.baseAddress!.assumingMemoryBound(to: CChar.self) + (inBytes.count - Int(stream.avail_in))
                    }
                    stream.next_out = outBytes.baseAddress!.assumingMemoryBound(to: CChar.self) + filled
                    stream.avail_out = UInt32(count - filled)
                    let status = BZ2_bzDecompress(&stream)
                    filled = count - Int(stream.avail_out)
                    return status
                }
            }
            if status == BZ_STREAM_END { ended = true } else if status != BZ_OK { throw CompanionError("Could not unpack the voice model (\(status)).") }
        }
        return out.prefix(filled)
    }
}

/// A voice package through sherpa-onnx's offline TTS C API (CPU): Kokoro, or MeloTTS as a VITS model. Loads the model on
/// first use; `close` frees it. Mandarin gets its own engine with the Mandarin number and date rules (which would read
/// digits in English text as Chinese), loaded in place of the other one when the language changes.
final class VoiceSynthesizer: Synthesizer {
    let model: ModelId
    private let files: VoiceModel
    private var tts: OpaquePointer?
    private var mandarin = false
    /// sherpa-onnx threads, from the CPU setting (#830).
    private let threads: Int

    init(files: VoiceModel, threads: Int = min(max(ProcessInfo.processInfo.activeProcessorCount, 1), 4)) {
        self.files = files; self.threads = threads; model = files.package.id
    }

    func accepts(_ params: [String: Any]) -> Bool { files.params(params) != nil }

    func language(_ params: [String: Any], tag: String?) -> Language? { files.language(params, tag: tag) }

    func synthesize(_ text: String, params: [String: Any], language: Language, keepGoing: @escaping () -> Bool) throws -> Audio? {
        guard let (sid, speed) = files.params(params) else { return nil }
        let parts = speechParts(text)
        if parts.isEmpty { return Audio(samples: [], sampleRate: 24_000) }
        let tts = try load(mandarin: language == .mandarin)
        var samples: [Float] = []
        var sampleRate = 24_000
        for part in parts {
            guard keepGoing(),
                  let spoken = try synthesizePart(part, tts: tts, sid: sid, speed: speed, keepGoing: keepGoing)
            else { return nil }
            if spoken.samples.isEmpty { continue }
            if !samples.isEmpty { samples.append(contentsOf: repeatElement(0, count: Int((0.2 * Double(sampleRate)).rounded()))) }
            sampleRate = spoken.sampleRate
            samples.append(contentsOf: spoken.samples)
        }
        return Audio(samples: samples, sampleRate: sampleRate)
    }

    private func synthesizePart(_ text: String, tts: OpaquePointer, sid: Int32, speed: Float,
                                keepGoing: @escaping () -> Bool) throws -> Audio? {
        var generation = SherpaOnnxGenerationConfig()
        generation.sid = sid
        generation.speed = speed
        generation.silence_scale = 0.2
        let callback = Callback(keepGoing)
        let arg = Unmanaged.passUnretained(callback).toOpaque()
        let audio = withExtendedLifetime(callback) {
            SherpaOnnxOfflineTtsGenerateWithConfig(tts, text, &generation, { _, _, _, arg in
                let callback = Unmanaged<Callback>.fromOpaque(arg!).takeUnretainedValue()
                if callback.keepGoing() { return 1 }
                callback.stopped = true
                return 0
            }, arg)
        }
        defer { if let audio { SherpaOnnxDestroyOfflineTtsGeneratedAudio(audio) } }
        if callback.stopped { return nil }
        guard let audio else { throw CompanionError("The voice model could not narrate this text.") }
        let n = Int(audio.pointee.n)
        let samples = n > 0 ? Array(UnsafeBufferPointer(start: audio.pointee.samples, count: n)) : []
        return Audio(samples: samples, sampleRate: Int(audio.pointee.sample_rate))
    }

    func load(_ language: Language) throws -> Bool {
        if tts != nil, mandarin == (language == .mandarin) { return false }
        _ = try load(mandarin: language == .mandarin)
        return true
    }

    func close() {
        if let tts { SherpaOnnxDestroyOfflineTts(tts) }
        tts = nil
    }

    deinit { close() }

    private func load(mandarin: Bool) throws -> OpaquePointer {
        if let tts, self.mandarin == mandarin { return tts }
        close()
        let root = files.root
        // The C strings live until the engine is created, which copies them.
        var owned: [UnsafeMutablePointer<CChar>] = []
        defer { owned.forEach { free($0) } }
        func c(_ s: String) -> UnsafePointer<CChar> { let p = strdup(s)!; owned.append(p); return UnsafePointer(p) }
        var config = SherpaOnnxOfflineTtsConfig()
        let file = { (name: String) in root.appendingPathComponent(name).path }
        switch files.package.engine {
        case .kokoro:
            config.model.kokoro.model = c(file("model.onnx"))
            config.model.kokoro.voices = c(file("voices.bin"))
            config.model.kokoro.tokens = c(file("tokens.txt"))
            // No data_dir: sherpa-onnx 2.x ignores espeak-ng-data and phonemizes through the lexicons; Mandarin is looked up
            // in lexicon-zh character by character, longest phrase first (`lang` and the jieba `dict_dir` are ignored too).
            config.model.kokoro.lexicon = c(["lexicon-us-en.txt", "lexicon-zh.txt"].map(file).joined(separator: ","))
            config.model.kokoro.length_scale = 1
        case .melo:
            // A VITS model with one lexicon for Mandarin and English, at sherpa-onnx's own settings for it.
            config.model.vits.model = c(file("model.onnx"))
            config.model.vits.lexicon = c(file("lexicon.txt"))
            config.model.vits.tokens = c(file("tokens.txt"))
            config.model.vits.noise_scale = 0.667
            config.model.vits.noise_scale_w = 0.8
            config.model.vits.length_scale = 1
        }
        config.model.num_threads = Int32(threads)
        config.model.provider = c("cpu")
        config.max_num_sentences = 1
        config.silence_scale = 0.2
        if mandarin { config.rule_fsts = c(files.package.rules.map(file).joined(separator: ",")) }
        guard let created = SherpaOnnxCreateOfflineTts(&config) else { throw CompanionError("The voice model could not be loaded. Delete it and download it again.") }
        tts = created
        self.mandarin = mandarin
        return created
    }

    private final class Callback {
        let keepGoing: () -> Bool
        var stopped = false
        init(_ keepGoing: @escaping () -> Bool) { self.keepGoing = keepGoing }
    }
}
