package online.freeappstore.companion

import org.junit.Assert.*
import org.junit.Test

class PlacesTest {
    private val home = Place("1", "timer", "Home", 52.5, 13.4, 200)

    @Test fun parsesPastedCoordinates() {
        assertEquals(52.52 to 13.4, Place.parseCoordinates("52.52, 13.40"))
        assertEquals(-33.9 to 151.2, Place.parseCoordinates("-33.9 151.2"))
        assertNull(Place.parseCoordinates("91, 0"))
        assertNull(Place.parseCoordinates("52.5"))
        assertNull(Place.parseCoordinates("north, east"))
    }
    @Test fun defaultTextNamesTheAppAndPlace() {
        assertEquals("Timer: you arrived at Home", Place.notificationText(home, "Timer", true))
        assertEquals("Timer: you left Home", Place.notificationText(home, "Timer", false))
        assertEquals("Stand up", Place.notificationText(home.copy(message = "Stand up"), "Timer", true))
    }
    @Test fun opensTheAppsOwnAddress() = assertEquals("https://timer.freeappstore.online/", Place.appUrl("timer"))
    @Test fun pausedPlacesAreNotWatched() = assertEquals(listOf(home), Place.active(listOf(home, home.copy(id = "2", paused = true))))
    @Test fun capAtTwenty() = assertEquals(20, Place.active((1..25).map { home.copy(id = "$it") }).size)
    @Test fun triggerParsesAndDefaults() {
        assertEquals(PlaceTrigger.BOTH, PlaceTrigger.of("both"))
        assertEquals(PlaceTrigger.ENTER, PlaceTrigger.of("nonsense"))
    }
    @Test fun roundTripsThroughJson() = assertEquals(home.copy(trigger = PlaceTrigger.EXIT, message = "x", paused = true),
        Place.from(home.copy(trigger = PlaceTrigger.EXIT, message = "x", paused = true).json()))
}
