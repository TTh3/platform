package online.freeappstore.companion

import android.media.MediaExtractor
import android.media.MediaFormat
import androidx.test.platform.app.InstrumentationRegistry
import java.io.File
import kotlin.math.sin
import org.junit.Assert.assertEquals
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

/** #798: speech is encoded as 32 kbps mono AAC-LC at Kokoro's 24 kHz, so a long chapter fits 25 MB. */
class AacEncoderTest {
    @Test fun refusesAnEmptyStreamBeforeFinalizingMp4() {
        val file = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "empty-aac-test.m4a")
        try {
            AacEncoder(file, 24_000).use { sink ->
                assertThrows(IllegalStateException::class.java) { sink.finish() }
            }
        } finally { file.delete() }
    }

    /** #939: preserve real short platform-codec output for the backend validator on the same CI runner. */
    @Test fun exportsShortClipsForServerValidation() {
        val context = InstrumentationRegistry.getInstrumentation().targetContext
        val dir = File(checkNotNull(context.getExternalFilesDir(null)), "aac-fixtures").apply { deleteRecursively(); mkdirs() }
        for (milliseconds in listOf(50, 100, 250, 500, 750, 1000, 1500, 2000, 3000)) {
            for (chunked in listOf(false, true)) {
                val file = File(dir, "android-${milliseconds}ms-${if (chunked) "chunked" else "single"}.m4a")
                val samples = FloatArray(milliseconds * 24) { i -> 0.5f * sin(2 * Math.PI * 220 * i / 24_000).toFloat() }
                AacEncoder(file, 24_000).use { sink ->
                    if (chunked) {
                        var offset = 0
                        while (offset < samples.size) {
                            val end = minOf(offset + 317, samples.size)
                            sink.write(samples.copyOfRange(offset, end))
                            offset = end
                        }
                    } else sink.write(samples)
                    sink.finish()
                }
                val extractor = MediaExtractor()
                try {
                    extractor.setDataSource(file.path)
                    val format = extractor.getTrackFormat(0)
                    assertEquals(MediaFormat.MIMETYPE_AUDIO_AAC, format.getString(MediaFormat.KEY_MIME))
                    assertEquals(24_000, format.getInteger(MediaFormat.KEY_SAMPLE_RATE))
                    assertEquals(1, format.getInteger(MediaFormat.KEY_CHANNEL_COUNT))
                    // MediaExtractor omits KEY_DURATION on some sub-100 ms clips;
                    // CI also parses the actual MP4 movie duration on the backend.
                    if (format.containsKey(MediaFormat.KEY_DURATION))
                        assertEquals(file.name, milliseconds.toDouble(), format.getLong(MediaFormat.KEY_DURATION) / 1000.0, 100.0)
                    extractor.selectTrack(0)
                    assertTrue("${file.name}: no AAC samples", extractor.sampleSize > 0)
                } finally { extractor.release() }
            }
        }
    }

    @Test fun encodesMono24kHzAt32Kbps() {
        val file = File(InstrumentationRegistry.getInstrumentation().targetContext.cacheDir, "aac-test.m4a")
        val seconds = 20
        AacEncoder(file, 24_000).use { sink ->
            repeat(seconds) { s -> sink.write(FloatArray(24_000) { i -> 0.5f * sin(2 * Math.PI * 220 * (s * 24_000 + i) / 24_000).toFloat() }) }
            sink.finish()
        }
        val format = MediaExtractor().run { setDataSource(file.path); getTrackFormat(0).also { release() } }
        assertEquals(MediaFormat.MIMETYPE_AUDIO_AAC, format.getString(MediaFormat.KEY_MIME))
        assertEquals(24_000, format.getInteger(MediaFormat.KEY_SAMPLE_RATE))
        assertEquals(1, format.getInteger(MediaFormat.KEY_CHANNEL_COUNT))
        assertEquals(seconds * 1000.0, format.getLong(MediaFormat.KEY_DURATION) / 1000.0, 100.0)
        val kbps = file.length() * 8 / 1000.0 / seconds
        assertTrue("$kbps kbps", kbps in 24.0..40.0)
        file.delete()
    }
}
