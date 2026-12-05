package online.freeappstore.companion

import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

/** #939: real pinned Kokoro weights, the production contributor and real Android AAC, on CI only. */
class KokoroEnglishTest {
    @Test fun speaksPreviouslyMissingWordsInsteadOfUploadingEmptyMp4() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val files = File(checkNotNull(context.getExternalFilesDir(null)), "kokoro-regression")
        val model = VoiceModel(VoicePackages.KOKORO_V1_0, files)
        assertTrue("Install the pinned model", model.install())
        val out = File(checkNotNull(context.getExternalFilesDir(null)), "kokoro-fixtures").apply { deleteRecursively(); mkdirs() }
        val texts = listOf("Bookshop", "ATM", "Chopsticks", "Vegetables", "Parents", "Congratulations", "bookshop", "Bookshop.", "Hello, grandma.")
        // Tie this regression to the original failure: every rejected word is absent from the archive.
        val oldWords = File(model.root, "lexicon-us-en.txt").useLines { lines -> lines.map { it.substringBefore(' ').lowercase() }.toSet() }
        for (text in texts.take(6)) assertFalse(text, oldWords.contains(text.lowercase()))
        VoiceSynthesizer(model, threads = 2).use { legacy ->
            val failure = runCatching { legacy.synthesize("Bookshop", JSONObject().put("voice", "af_heart"), Language.ENGLISH) { true } }.exceptionOrNull()
            assertTrue("The archive alone reproduces missing-word synthesis", failure is IllegalStateException)
        }
        val jobs = ArrayDeque<JSONObject>()
        texts.forEachIndexed { index, text ->
            jobs += JSONObject().put("id", "word-$index").put("setId", "s").put("key", "word-$index")
                .put("input", JSONObject().put("text", text)).put("model", "kokoro").put("modelVersion", "v1.0")
                .put("params", JSONObject().put("voice", "af_heart")).put("language", "en")
                .put("formats", JSONArray().put("audio/mp4")).put("maxBytes", 1_000_000)
                .put("leaseToken", "test-only-$index").put("leaseExpiresAt", System.currentTimeMillis() + 15 * 60_000)
        }
        val uploaded = mutableListOf<String>()
        val manifest = JSONArray()
        val api = object : FasApi() {
            override fun request(method: String, path: String, token: String?, body: JSONObject?): JSONObject {
                if (path.endsWith("/events")) return JSONObject().put("recorded", 1)
                return jobs.removeFirstOrNull()?.let { JSONObject().put("job", it) } ?: JSONObject()
            }
            override fun upload(method: String, path: String, token: String, headers: Map<String, String>, file: File, contentType: String, meta: JSONObject?): JSONObject {
                val id = path.split("/")[5]
                file.copyTo(File(out, "$id.m4a"), overwrite = true)
                val extractor = MediaExtractor()
                val durationMs = try {
                    extractor.setDataSource(file.path)
                    extractor.selectTrack(0)
                    assertTrue("$id has AAC samples", extractor.sampleSize > 0)
                    extractor.getTrackFormat(0).getLong(MediaFormat.KEY_DURATION) / 1000.0
                } finally { extractor.release() }
                assertTrue("$id duration $durationMs", durationMs in 900.0..10_000.0)
                assertTrue("$id has speech timings", checkNotNull(meta).getJSONArray("segments").length() > 0)
                File(out, "$id.json").writeText(meta.toString())
                manifest.put(JSONObject().put("file", "$id.m4a").put("text", texts[id.substringAfter('-').toInt()]).put("durationMs", durationMs))
                uploaded += id
                return JSONObject().put("submissionId", id)
            }
        }
        val log = object : ContributionLog {
            override fun handled(jobId: String) = false
            override fun record(contribution: Contribution) { assertNotEquals(contribution.reason, "failed", contribution.status) }
            override fun updateStatus(jobId: String, status: String, reason: String, server: ServerVerdict?) {}
        }
        VoiceSynthesizer(model, threads = 2, englishLexicon = englishPronunciationLexicon(context)).use { synth ->
            val done = Contributor(GenerationClient(api) { "test-only" }, log, synth, ::AacEncoder, context.cacheDir, rest = { 0L })
                .run({ setOf("sayback") }, { true })
            assertEquals(texts.size, done)
            assertEquals(texts.size, uploaded.size)
            assertTrue(synth.synthesize("* * *", JSONObject().put("voice", "af_heart"), Language.ENGLISH) { true }!!.samples.isEmpty())
            val failure = runCatching { synth.synthesize("qzxvjkqxzvjkq", JSONObject().put("voice", "af_heart"), Language.ENGLISH) { true } }.exceptionOrNull()
            assertTrue("A genuine unknown word fails before encoding", failure is IllegalStateException)
        }
        File(out, "manifest.json").writeText(manifest.toString(2))
    }
}
