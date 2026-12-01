package online.freeappstore.companion

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.unit.dp
import kotlinx.coroutines.launch

/**
 * Places for one app (#895): where the phone should notify the user to open it. Set up here only; the app never sees
 * them. [currentLocation] reads one fix on the phone, or null when it cannot.
 */
@Composable
internal fun PlacesCard(
    app: CatalogueApp, places: List<Place>, total: Int, permissionOk: Boolean, save: (Place) -> Unit, delete: (String) -> Unit,
    permissions: () -> Unit, currentLocation: suspend () -> Pair<Double, Double>?,
) {
    var editing by remember { mutableStateOf<Place?>(null) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Places", style = MaterialTheme.typography.titleMedium)
            Text("Get a notification that opens ${app.name} when you arrive at or leave a place. Places stay on this phone: " +
                "nothing is uploaded and ${app.name} never sees them.", style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant)
            places.forEach { p ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    TextButton(onClick = { editing = p }, Modifier.weight(1f)) {
                        Column(Modifier.fillMaxWidth()) {
                            Text(p.name)
                            Text("${p.trigger.label} · ${p.radius} m${if (p.paused) " · paused" else ""}", style = MaterialTheme.typography.bodySmall)
                        }
                    }
                    Switch(checked = !p.paused, onCheckedChange = { save(p.copy(paused = !it)) })
                }
            }
            if (places.isNotEmpty() && !permissionOk) {
                Text("Places need location set to “Allow all the time”.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.error)
                TextButton(onClick = permissions) { Text("Set up location") }
            }
            if (total >= Place.MAX) Text("You have ${Place.MAX} places, the most this phone can watch. Delete one to add another.", style = MaterialTheme.typography.bodySmall)
            else OutlinedButton(onClick = { editing = Place("", app.id, "", 0.0, 0.0, Place.DEFAULT_RADIUS) }) { Text("Add a place") }
        }
    }
    editing?.let { p ->
        PlaceDialog(app, p, { editing = null }, { editing = null; save(it) }, { editing = null; delete(p.id) }, currentLocation)
    }
}

@Composable
private fun PlaceDialog(
    app: CatalogueApp, place: Place, dismiss: () -> Unit, save: (Place) -> Unit, delete: () -> Unit, currentLocation: suspend () -> Pair<Double, Double>?,
) {
    val isNew = place.id.isEmpty()
    var name by remember { mutableStateOf(place.name) }
    var coordinates by remember { mutableStateOf(if (isNew) "" else "${place.lat}, ${place.lng}") }
    var radius by remember { mutableStateOf(place.radius.toString()) }
    var trigger by remember { mutableStateOf(place.trigger) }
    var message by remember { mutableStateOf(place.message) }
    var locating by remember { mutableStateOf(false) }
    var problem by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val point = Place.parseCoordinates(coordinates)
    val meters = radius.toIntOrNull()?.takeIf { it in Place.MIN_RADIUS..Place.MAX_RADIUS }
    AlertDialog(onDismissRequest = dismiss, title = { Text(if (isNew) "Add a place" else "Edit place") }, text = {
        Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            OutlinedTextField(name, { name = it.take(Place.NAME_MAX) }, label = { Text("Name, for example Home") }, singleLine = true)
            OutlinedTextField(coordinates, { coordinates = it }, label = { Text("Latitude, longitude") }, singleLine = true,
                isError = coordinates.isNotBlank() && point == null, supportingText = { Text("Paste a point from any map app, or use where you are now.") })
            OutlinedButton(onClick = {
                locating = true; problem = ""
                scope.launch {
                    val fix = currentLocation()
                    locating = false
                    if (fix == null) problem = "Could not read your location. Check that location is on and allowed."
                    else coordinates = "%.6f, %.6f".format(java.util.Locale.US, fix.first, fix.second)
                }
            }, enabled = !locating) { Text(if (locating) "Locating…" else "Use my current location") }
            OutlinedTextField(radius, { radius = it.filter(Char::isDigit).take(4) }, label = { Text("Radius in metres (${Place.MIN_RADIUS}–${Place.MAX_RADIUS})") },
                singleLine = true, isError = meters == null, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Number))
            PlaceTrigger.entries.forEach { t ->
                Row(Modifier.fillMaxWidth().selectable(trigger == t, role = Role.RadioButton) { trigger = t }, verticalAlignment = Alignment.CenterVertically) {
                    RadioButton(trigger == t, null); Spacer(Modifier.width(8.dp)); Text(t.label)
                }
            }
            OutlinedTextField(message, { message = it.take(Place.MESSAGE_MAX) }, label = { Text("Notification text (optional)") },
                placeholder = { Text("${app.name}: you arrived at ${name.ifBlank { "this place" }}") })
            if (problem.isNotEmpty()) Text(problem, color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodySmall)
        }
    }, confirmButton = {
        TextButton(enabled = name.isNotBlank() && point != null && meters != null, onClick = {
            save(place.copy(id = place.id.ifEmpty { Place.newId() }, name = name.trim(), lat = point!!.first, lng = point.second, radius = meters!!,
                trigger = trigger, message = message.trim()))
        }) { Text("Save") }
    }, dismissButton = {
        Row {
            if (!isNew) TextButton(onClick = delete) { Text("Delete", color = MaterialTheme.colorScheme.error) }
            TextButton(onClick = dismiss) { Text("Cancel") }
        }
    })
}
