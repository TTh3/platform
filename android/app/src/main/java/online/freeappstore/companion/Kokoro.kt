package online.freeappstore.companion

import android.content.Context
import com.k2fsa.sherpa.onnx.OfflineTts
import com.k2fsa.sherpa.onnx.OfflineTtsConfig
import com.k2fsa.sherpa.onnx.OfflineTtsKokoroModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsModelConfig
import com.k2fsa.sherpa.onnx.OfflineTtsVitsModelConfig
import java.io.File
import java.io.IOException
import java.net.URL
import java.security.DigestInputStream
import java.security.MessageDigest
import org.apache.commons.compress.archivers.tar.TarArchiveInputStream
import org.apache.commons.compress.compressors.bzip2.BZip2CompressorInputStream
import org.json.JSONObject

/**
 * One voice package (`Voices.kt`) as packaged for sherpa-onnx (#731, #887): Kokoro v1.0 (the weights Books' CI narration
 * uses), Kokoro v1.1-zh or MeloTTS. Downloaded on demand from the pinned upstream URL, never one a job or the server
 * names, checked against its pinned SHA-256 before anything is unpacked, and kept in no-backup storage under [dir].
 */
class VoiceModel(val pkg: VoicePackage, private val dir: File) {
    val root = File(dir, pkg.root)
    private val marker = File(dir, "installed")
    val installed: Boolean get() = marker.isFile
    /** Free storage where the model goes, to check against [VoicePackage.spaceNeeded] before a download (#792). */
    fun freeBytes(): Long = (dir.parentFile ?: dir).usableSpace
    /** What the model folder takes on disk, a download in progress included (#820). */
    fun bytes(): Long = dir.walk().filter { it.isFile }.sumOf { it.length() }
    /** Downloads, verifies and unpacks. [progress] gets bytes downloaded. Returns false when [keepGoing] stopped it. */
    fun install(progress: (Long) -> Unit = {}, keepGoing: () -> Boolean = { true }, source: URL = URL(pkg.url), sha256: String = pkg.sha256): Boolean {
        if (installed) return true
        dir.deleteRecursively(); check(dir.mkdirs()) { "Could not create the model folder." }
        val archive = File(dir, "download.part")
        try {
            val digest = MessageDigest.getInstance("SHA-256")
            val connection = source.openConnection().apply { connectTimeout = 15_000; readTimeout = 30_000 }
            DigestInputStream(connection.getInputStream(), digest).use { input ->
                archive.outputStream().use { out ->
                    val buffer = ByteArray(64 * 1024); var total = 0L; var last = 0L
                    while (true) {
                        if (!keepGoing()) return false
                        val n = input.read(buffer); if (n < 0) break
                        out.write(buffer, 0, n); total += n
                        if (total - last >= 4 * 1024 * 1024) { last = total; progress(total) }
                    }
                }
            }
            val actual = digest.digest().joinToString("") { "%02x".format(it) }
            if (actual != sha256) throw IOException("The voice model download did not match its checksum. Nothing was installed.")
            val base = dir.canonicalPath + File.separator
            TarArchiveInputStream(BZip2CompressorInputStream(archive.inputStream().buffered())).use { tar ->
                while (true) {
                    val entry = tar.nextEntry ?: break
                    val out = File(dir, entry.name).canonicalFile
                    if (!out.path.startsWith(base)) throw IOException("Unexpected path in the voice model.")
                    when {
                        entry.isDirectory -> out.mkdirs()
                        entry.isFile -> { out.parentFile?.mkdirs(); out.outputStream().use { tar.copyTo(it) } }
                        else -> throw IOException("Unexpected entry in the voice model.") // links and devices
                    }
                }
            }
            check(marker.createNewFile())
            return true
        } finally {
            archive.delete()
            if (!installed) dir.deleteRecursively()
        }
    }
    fun delete() { dir.deleteRecursively() }
}

/** The voice packages in no-backup storage [base]: one folder each. */
class VoiceModels(private val base: File) {
    val all: List<VoiceModel> by lazy { VoicePackages.ALL.map { VoiceModel(it, File(base, it.dir)) } }
    fun of(pkg: VoicePackage) = all.first { it.pkg === pkg }
    fun installed() = all.filter { it.installed }
    /** What the model folders take on disk, downloads in progress included (#820). */
    fun bytes() = all.sumOf { it.bytes() }
}

/**
 * One voice package through sherpa-onnx's offline TTS (JNI, CPU), mapped as the desktop's `tts.ts` does: Kokoro for
 * Kokoro v1.0 and v1.1-zh, VITS for MeloTTS. Loads the model on first use; [close] frees it. Mandarin gets its own engine
 * with the Mandarin number and date rules (which would read digits in English text as Chinese), loaded in place of the
 * other one when the language changes. [threads] is #830's CPU setting, at most the phone's cores.
 */
class VoiceSynthesizer(private val files: VoiceModel, private val threads: Int = 4, private val englishLexicon: File? = null) : Synthesizer, AutoCloseable {
    private val pkg = files.pkg
    override val model = pkg.id
    private var engine: Pair<Language, OfflineTts>? = null
    override var loadedMs = 0L
    private fun tts(language: Language): OfflineTts {
        engine?.let { (l, tts) -> if (l == language) return tts; tts.release(); engine = null }
        val t = System.nanoTime()
        return load(language).also { engine = language to it; loadedMs = (System.nanoTime() - t) / 1_000_000 }
    }
    private fun load(language: Language): OfflineTts {
        val root = files.root
        fun file(name: String) = File(root, name).path
        val dictDir = File(root, "dict").takeIf { it.isDirectory }?.path ?: ""
        // No dataDir: sherpa-onnx 2.x ignores espeak-ng-data and phonemizes through the lexicons; Mandarin is looked up
        // in the lexicon character by character, longest phrase first (its `lang` is ignored too).
        val cores = threads.coerceIn(1, Runtime.getRuntime().availableProcessors())
        val model = when (pkg.engine) {
            Engine.KOKORO -> OfflineTtsModelConfig(numThreads = cores,
                kokoro = OfflineTtsKokoroModelConfig(
                    model = file("model.onnx"), voices = file("voices.bin"), tokens = file("tokens.txt"),
                    // English jobs only: preserve the pinned Mandarin shared-speech frontend.
                    // Supplement first; the voice package's own pronunciations win on duplicate words.
                    lexicon = (listOfNotNull(englishLexicon?.takeIf { language == Language.ENGLISH }?.path) + listOf(file("lexicon-us-en.txt"), file("lexicon-zh.txt"))).joinToString(","), dictDir = dictDir))
            Engine.MELO -> OfflineTtsModelConfig(numThreads = cores,
                vits = OfflineTtsVitsModelConfig(model = file("model.onnx"), lexicon = file("lexicon.txt"), tokens = file("tokens.txt"), dictDir = dictDir))
        }
        val rules = if (language == Language.MANDARIN) pkg.rules.joinToString(",") { file(it) } else ""
        return OfflineTts(config = OfflineTtsConfig(model = model, ruleFsts = rules))
    }
    override fun accepts(params: JSONObject) = pkg.params(params) != null
    override fun language(params: JSONObject, language: String?) = pkg.language(params, language)
    override fun synthesize(text: String, params: JSONObject, language: Language, keepGoing: () -> Boolean): Audio? {
        val (sid, speed) = pkg.params(params) ?: return null
        loadedMs = 0
        if (text.codePoints().noneMatch { Character.isLetterOrDigit(it) }) return Audio(FloatArray(0), 24_000)
        val callback = TtsCallback(keepGoing)
        val audio = tts(language).generateWithCallback(text, sid, speed, callback)
        if (callback.stopped) return null
        check(audio.samples.isNotEmpty() && audio.sampleRate > 0) { "The voice model could not pronounce this text." }
        return Audio(audio.samples, audio.sampleRate)
    }
    override fun close() { engine?.second?.release(); engine = null }
}

/** Copy the pinned, app-bundled dictionary for sherpa's file-based API; no extra network request. */
internal fun englishPronunciationLexicon(context: Context): File {
    val name = "lexicon-en-us-8b67ae549a465eee78f92ecb74644ad90c3c58ce65f19c68baf85878a10ef73a.txt"
    val file = File(context.noBackupFilesDir, name)
    if (!file.isFile) {
        val part = File(file.path + ".part")
        context.assets.open(name).use { input -> part.outputStream().use { input.copyTo(it) } }
        check(part.renameTo(file)) { "Could not prepare the English pronunciation dictionary." }
    }
    return file
}

/**
 * Runs per generated chunk; returning 0 stops generation. A class, not a lambda: sherpa-onnx's JNI looks up
 * `invoke([F)Ljava/lang/Integer;`, which an invokedynamic lambda does not have (it aborted the process on a device).
 */
class TtsCallback(private val keepGoing: () -> Boolean) : (FloatArray) -> Int {
    var stopped = false
        private set
    override fun invoke(samples: FloatArray): Int = if (keepGoing()) 1 else { stopped = true; 0 }
}
