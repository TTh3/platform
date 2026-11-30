package online.freeappstore.companion

import org.json.JSONObject

/** How a voice package is configured for sherpa-onnx's offline TTS (`Kokoro.kt`). */
enum class Engine { KOKORO, MELO }

/**
 * A voice package this phone runs, pinned to an approved entry of the model catalogue
 * (`packages/backend/config/generation-models.json`, #886), as the desktop's `voices.ts` does. The URL, size and checksum
 * are pinned here and never read from a job or from the server: a job names only a model and version. A test checks every
 * package against the catalogue.
 */
class VoicePackage(
    val id: ModelId, val engine: Engine,
    /** Shown in Contribute. */
    val name: String, val languages: String,
    val url: String, val sha256: String, val downloadBytes: Long, val installedBytes: Long,
    /** The folder in no-backup storage it installs into (Kokoro v1.0 keeps `kokoro`, where it was first installed). */
    val dir: String,
    /** The folder the archive unpacks into, under [dir]. */
    val root: String,
    /** Speaker names in the package's speaker order: a voice's index is its speaker id. */
    val voices: List<String>,
    /** Text normalisers in the package: dates, phone numbers, then other numbers read as Chinese. */
    val rules: List<String>,
) {
    /** The key of the package in settings and logs, `model@version`. */
    val key get() = "${id.model}@${id.version}"
    /** Free storage a download waits for (#792): the archive and the unpacked model side by side, and 1 GB left over. */
    val spaceNeeded get() = downloadBytes + installedBytes + 1_000_000_000L
    /**
     * A job's `params` as (speaker id, speed): `{ voice }` (one of [voices]) and optionally `{ speed }` (0.5-2, default
     * 1). Anything else, or a missing voice, returns null and the job is refused: never a guess.
     */
    fun params(params: JSONObject): Pair<Int, Float>? {
        if (params.keys().asSequence().any { it != "voice" && it != "speed" }) return null
        val sid = voices.indexOf(params.opt("voice") as? String ?: return null).takeIf { it >= 0 } ?: return null
        val speed = if (params.has("speed")) (params.opt("speed") as? Number)?.toFloat() ?: return null else 1f
        return if (speed in 0.5f..2f) sid to speed else null
    }
    /** Download progress for the screen (#806), such as "120 of 350 MB (34%)". */
    fun progress(bytes: Long): String =
        "${bytes / 1_000_000} of ${downloadBytes / 1_000_000} MB (${(bytes * 100 / downloadBytes).coerceIn(0, 100)}%)"
    /**
     * How a job is spoken (#812). Kokoro: a set naming no language goes by the voice (Mandarin for `zf_`/`zm_`, Spanish for
     * `ef_`/`em_`, otherwise English); a set naming one (#810) must be English (`en`, with an `a…`/`b…` voice), Spanish
     * (`es`, `e…`) or Mandarin (`zh`, e.g. `zh-Hans`, `z…`); anything else is null. MeloTTS has one voice that speaks
     * Mandarin with English inside it: `zh` (also the default) or `en`.
     */
    fun language(params: JSONObject, tag: String?): Language? {
        val voice = (params.opt("voice") as? String)?.firstOrNull() ?: return null
        val primary = tag?.substringBefore('-')?.lowercase()
        if (engine == Engine.MELO) return when (primary) { null, "zh" -> Language.MANDARIN; "en" -> Language.ENGLISH; else -> null }
        val byVoice = when (voice) { 'z' -> Language.MANDARIN; 'e' -> Language.SPANISH; else -> Language.ENGLISH }
        val named = when (primary) {
            null -> return byVoice
            "en" -> Language.ENGLISH.takeIf { voice == 'a' || voice == 'b' }
            "es" -> Language.SPANISH
            "zh" -> Language.MANDARIN
            else -> null
        }
        return named?.takeIf { it == byVoice }
    }
}

object VoicePackages {
    private const val RELEASE = "https://github.com/k2-fsa/sherpa-onnx/releases/download/tts-models/"
    private val KOKORO_RULES = listOf("date-zh.fst", "phone-zh.fst", "number-zh.fst")

    /** Speaker ids of `kokoro-multi-lang-v1_0`'s `voices.bin`, from the sherpa-onnx model docs. */
    private val KOKORO_V1_0_VOICES = listOf(
        "af_alloy", "af_aoede", "af_bella", "af_heart", "af_jessica", "af_kore", "af_nicole", "af_nova", "af_river", "af_sarah",
        "af_sky", "am_adam", "am_echo", "am_eric", "am_fenrir", "am_liam", "am_michael", "am_onyx", "am_puck", "am_santa",
        "bf_alice", "bf_emma", "bf_isabella", "bf_lily", "bm_daniel", "bm_fable", "bm_george", "bm_lewis", "ef_dora", "em_alex",
        "ff_siwis", "hf_alpha", "hf_beta", "hm_omega", "hm_psi", "if_sara", "im_nicola", "jf_alpha", "jf_gongitsune", "jf_nezumi",
        "jf_tebukuro", "jm_kumo", "pf_dora", "pm_alex", "pm_santa", "zf_xiaobei", "zf_xiaoni", "zf_xiaoxiao", "zf_xiaoyi", "zm_yunjian",
        "zm_yunxi", "zm_yunxia", "zm_yunyang", "em_santa",
    )
    /** `kokoro-multi-lang-v1_1`: 103 speakers, in the sorted order of the model's `voices` folder. */
    private val KOKORO_V1_1_VOICES = listOf(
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
    )

    val KOKORO_V1_0 = VoicePackage(
        ModelId("kokoro", "v1.0"), Engine.KOKORO, "Kokoro v1.0", "English, Spanish, Mandarin",
        url = "${RELEASE}kokoro-multi-lang-v1_0.tar.bz2", sha256 = "60703707bc05ccd48d60e1eb723f38b07d6e474795a0b6a588d7220400e0f7a4",
        downloadBytes = 349_886_476L, installedBytes = 401_239_297L, dir = "kokoro", root = "kokoro-multi-lang-v1_0",
        voices = KOKORO_V1_0_VOICES, rules = KOKORO_RULES,
    )
    val KOKORO_V1_1_ZH = VoicePackage(
        ModelId("kokoro", "v1.1-zh"), Engine.KOKORO, "Kokoro v1.1-zh", "Mandarin (about 100 voices), English",
        url = "${RELEASE}kokoro-multi-lang-v1_1.tar.bz2", sha256 = "b78e1ac42b852e839cceaafbe88f66806bf5860992d1d7b9a3f2ad1198427aed",
        downloadBytes = 364_855_331L, installedBytes = 426_584_734L, dir = "voices-kokoro-v1.1-zh", root = "kokoro-multi-lang-v1_1",
        voices = KOKORO_V1_1_VOICES, rules = KOKORO_RULES,
    )
    val MELOTTS_ZH_EN = VoicePackage(
        ModelId("melotts", "zh_en"), Engine.MELO, "MeloTTS Chinese and English", "Mandarin with English",
        url = "${RELEASE}vits-melo-tts-zh_en.tar.bz2", sha256 = "e58351ed7149f290a54534538badd4077cdbe6fddc964b24d0bee870415d1514",
        downloadBytes = 167_006_755L, installedBytes = 191_246_256L, dir = "voices-melotts-zh_en", root = "vits-melo-tts-zh_en",
        voices = listOf("melo"), rules = listOf("date.fst", "phone.fst", "number.fst", "new_heteronym.fst"),
    )
    val ALL = listOf(KOKORO_V1_0, KOKORO_V1_1_ZH, MELOTTS_ZH_EN)

    fun of(model: ModelId): VoicePackage? = ALL.find { it.id == model }
    fun byKey(key: String): VoicePackage? = ALL.find { it.key == key }
}
