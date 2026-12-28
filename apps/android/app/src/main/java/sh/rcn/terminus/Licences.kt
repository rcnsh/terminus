package sh.rcn.terminus

import org.json.JSONArray

internal data class Licence(
    val name: String,
    val licence: String,
    val file: String,
    val url: String,
)

internal val LICENCE_LISTS = listOf("licences-app.json", "licences.json")

internal fun licencesFrom(read: (String) -> String): List<Licence> = LICENCE_LISTS.flatMap { list ->
    val entries = JSONArray(read(list))
    List(entries.length()) { i ->
        val entry = entries.getJSONObject(i)
        Licence(
            name = entry.getString("name"),
            licence = entry.getString("licence"),
            file = entry.getString("file"),
            url = entry.getString("url"),
        )
    }
}

internal fun licenceParagraphs(text: String): List<String> = text.split("\n\n").map { it.trim() }.filter { it.isNotEmpty() }
