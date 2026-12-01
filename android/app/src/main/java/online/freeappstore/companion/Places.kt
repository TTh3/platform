package online.freeappstore.companion

import android.Manifest
import android.annotation.SuppressLint
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import androidx.core.app.NotificationCompat
import androidx.core.content.ContextCompat
import com.google.android.gms.location.Geofence
import com.google.android.gms.location.GeofencingEvent
import com.google.android.gms.location.GeofencingRequest
import com.google.android.gms.location.LocationServices
import org.json.JSONArray
import org.json.JSONObject
import java.util.UUID

/** Which crossing of a place's edge notifies (#895). */
enum class PlaceTrigger(val raw: String, val label: String) {
    ENTER("enter", "Arrive"), EXIT("exit", "Leave"), BOTH("both", "Arrive or leave");
    companion object { fun of(raw: String?) = entries.find { it.raw == raw } ?: ENTER }
}

/**
 * A place the user set up for one web app (#895). It lives only in this phone's [PlaceStore]: no coordinate, name or
 * trigger is ever uploaded or shown to the app. [message] is the optional custom notification text.
 */
data class Place(
    val id: String, val appId: String, val name: String, val lat: Double, val lng: Double, val radius: Int,
    val trigger: PlaceTrigger = PlaceTrigger.ENTER, val message: String = "", val paused: Boolean = false,
) {
    fun json(): JSONObject = JSONObject().put("id", id).put("appId", appId).put("name", name).put("lat", lat).put("lng", lng)
        .put("radius", radius).put("trigger", trigger.raw).put("message", message).put("paused", paused)
    companion object {
        const val MAX = 20
        const val MIN_RADIUS = 100
        const val MAX_RADIUS = 5_000
        const val DEFAULT_RADIUS = 200
        const val NAME_MAX = 60
        const val MESSAGE_MAX = 120
        fun from(o: JSONObject) = Place(o.getString("id"), o.getString("appId"), o.getString("name"), o.getDouble("lat"), o.getDouble("lng"),
            o.getInt("radius"), PlaceTrigger.of(o.optString("trigger")), o.optString("message"), o.optBoolean("paused"))
        fun newId() = UUID.randomUUID().toString()
        fun validCoordinates(lat: Double, lng: Double) = lat in -90.0..90.0 && lng in -180.0..180.0
        /** "52.52, 13.40" as pasted from a map app; null when it is not two valid coordinates. */
        fun parseCoordinates(text: String): Pair<Double, Double>? {
            val parts = text.split(',', ';', ' ').filter { it.isNotBlank() }
            if (parts.size != 2) return null
            val lat = parts[0].toDoubleOrNull() ?: return null
            val lng = parts[1].toDoubleOrNull() ?: return null
            return if (validCoordinates(lat, lng)) lat to lng else null
        }
        /** The notification: the user's own text, else "<App name>: you arrived at <place>" (or left). */
        fun notificationText(place: Place, appName: String, entering: Boolean): String =
            place.message.ifBlank { "$appName: you ${if (entering) "arrived at" else "left"} ${place.name}" }
        /** Where tapping the notification goes. */
        fun appUrl(appId: String) = "https://$appId.freeappstore.online/"
        /** The places the OS should watch: not paused. Android registers at most [MAX], the platform's own cap too. */
        fun active(places: List<Place>) = places.filter { !it.paused }.take(MAX)
    }
}

/** The places, in their own preferences file so signing out or switching account never touches them. */
class PlaceStore(context: Context) {
    private val prefs = context.getSharedPreferences("native-places", Context.MODE_PRIVATE)
    @Synchronized fun all(): List<Place> = runCatching {
        val array = JSONArray(prefs.getString("places", "[]"))
        (0 until array.length()).map { Place.from(array.getJSONObject(it)) }
    }.getOrDefault(emptyList())
    @Synchronized fun forApp(appId: String) = all().filter { it.appId == appId }
    /** Adds or replaces. Returns false when a new place would pass the cap of [Place.MAX]. */
    @Synchronized fun save(place: Place): Boolean {
        val all = all()
        if (all.none { it.id == place.id } && all.size >= Place.MAX) return false
        write(all.filter { it.id != place.id } + place)
        return true
    }
    @Synchronized fun delete(id: String) = write(all().filter { it.id != id })
    private fun write(places: List<Place>) { check(prefs.edit().putString("places", JSONArray(places.map { it.json() }).toString()).commit()) }
}

/** Registers the active places with the OS, which watches them with no continuous GPS and wakes [PlaceReceiver]. */
object PlaceGeofences {
    private fun pendingIntent(context: Context) = PendingIntent.getBroadcast(context, 0,
        Intent(context, PlaceReceiver::class.java).setAction(PlaceReceiver.ACTION),
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_MUTABLE) // the OS adds the event to it, so it cannot be immutable
    /** Needs precise and background location; without it nothing is registered and the list says so. */
    fun allowed(context: Context) = LocationService.allowed(context)
    /** Replaces every registered fence with the current active places. Safe to call any time, including after a reboot. */
    @SuppressLint("MissingPermission")
    fun sync(context: Context, store: PlaceStore) {
        val client = LocationServices.getGeofencingClient(context)
        client.removeGeofences(pendingIntent(context))
        val places = Place.active(store.all())
        if (places.isEmpty() || !allowed(context)) return
        val fences = places.map { p ->
            Geofence.Builder().setRequestId(p.id).setCircularRegion(p.lat, p.lng, p.radius.toFloat()).setExpirationDuration(Geofence.NEVER_EXPIRE)
                .setTransitionTypes(when (p.trigger) {
                    PlaceTrigger.ENTER -> Geofence.GEOFENCE_TRANSITION_ENTER
                    PlaceTrigger.EXIT -> Geofence.GEOFENCE_TRANSITION_EXIT
                    PlaceTrigger.BOTH -> Geofence.GEOFENCE_TRANSITION_ENTER or Geofence.GEOFENCE_TRANSITION_EXIT
                }).build()
        }
        // No initial trigger: a place the user is already standing in does not notify until they cross its edge.
        client.addGeofences(GeofencingRequest.Builder().setInitialTrigger(0).addGeofences(fences).build(), pendingIntent(context))
    }
}

/** A geofence crossing: a local notification that opens the app. Nothing leaves the phone. */
class PlaceReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        val event = GeofencingEvent.fromIntent(intent) ?: return
        if (event.hasError()) return
        val entering = when (event.geofenceTransition) {
            Geofence.GEOFENCE_TRANSITION_ENTER -> true
            Geofence.GEOFENCE_TRANSITION_EXIT -> false
            else -> return
        }
        val graph = context.applicationContext as FasApplication
        if (ContextCompat.checkSelfPermission(context, Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED && android.os.Build.VERSION.SDK_INT >= 33) return
        val manager = context.getSystemService(NotificationManager::class.java)
        manager.createNotificationChannel(NotificationChannel(CHANNEL, "Places", NotificationManager.IMPORTANCE_DEFAULT))
        val places = graph.places.all()
        for (fence in event.triggeringGeofences.orEmpty()) {
            val place = places.find { it.id == fence.requestId && !it.paused } ?: continue
            val name = graph.catalogue.apps.find { it.id == place.appId }?.name ?: place.appId
            val open = PendingIntent.getActivity(context, place.id.hashCode(), Intent(Intent.ACTION_VIEW, Uri.parse(Place.appUrl(place.appId))),
                PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT)
            manager.notify(place.id.hashCode(), NotificationCompat.Builder(context, CHANNEL).setSmallIcon(R.drawable.ic_location)
                .setContentTitle(name).setContentText(Place.notificationText(place, name, entering)).setContentIntent(open).setAutoCancel(true).build())
        }
    }
    companion object { const val ACTION = "online.freeappstore.PLACE"; private const val CHANNEL = "fas-places" }
}

/** Geofences do not survive a reboot or an app update: register them again. */
class PlaceBootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != Intent.ACTION_BOOT_COMPLETED && intent.action != Intent.ACTION_MY_PACKAGE_REPLACED) return
        val graph = context.applicationContext as FasApplication
        PlaceGeofences.sync(context, graph.places)
    }
}
