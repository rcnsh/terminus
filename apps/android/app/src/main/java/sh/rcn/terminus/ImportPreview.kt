package sh.rcn.terminus

import org.json.JSONArray
import org.json.JSONObject

data class ImportClass(val name: String, val where: String, val note: String?)

data class ImportGroup(val kind: String, val count: Int, val title: String, val text: String?, val classes: List<ImportClass>) {
    val leftOut: Boolean
        get() = kind in LEFT_OUT

    val said: String
        get() = listOfNotNull(title, text).joinToString(if (L.zh) "" else " ") { sentence(it) }

    private companion object {
        val LEFT_OUT = setOf("missing", "notFound", "dropped", "online", "outsideNetwork")
    }
}

data class ImportPreview(
    val review: String,
    val needsConfirmation: Boolean,
    val title: String,
    val action: String,
    val groups: List<ImportGroup>,
) {
    val adds: Int
        get() = groups.firstOrNull { it.kind == "added" }?.count ?: 0

    companion object {
        fun parse(o: JSONObject): ImportPreview = parsing {
            ImportPreview(
                review = o.getString("review"),
                needsConfirmation = o.optBoolean("needsConfirmation", true),
                title = o.getString("title"),
                action = o.getString("action"),
                groups =
                    o.getJSONArray("groups").objects().map { g ->
                        ImportGroup(
                            kind = g.optString("kind"),
                            count = g.optInt("count"),
                            title = g.getString("title"),
                            text = g.optStringOrNull("text"),
                            classes =
                                g.optJSONArray("classes")?.objects().orEmpty().map { c ->
                                    ImportClass(
                                        name = c.getString("name"),
                                        where = listOfNotNull(c.optStringOrNull("when"), c.optStringOrNull("where")).joinToString(" · "),
                                        note = c.optStringOrNull("note"),
                                    )
                                },
                        )
                    },
            )
        }
    }
}

private fun JSONArray.objects() = (0 until length()).map { getJSONObject(it) }

data class ImportReview(val preview: ImportPreview, val saving: Boolean = false, val error: String? = null)

class Applied(val profile: JSONObject, val term: String?, val needsReimport: Boolean, val version: String?) {
    companion object {
        fun parse(o: JSONObject, version: String?): Applied = parsing {
            Applied(o.getJSONObject("profile"), o.optStringOrNull("term"), o.optBoolean("needsReimport", false), version)
        }
    }
}

class Imported(val classes: Int, val term: String, val leftOut: List<ImportGroup>) {
    companion object {
        fun of(preview: ImportPreview, applied: Applied) =
            Imported(
                classes = if (preview.needsConfirmation) applied.profile.optJSONArray("trips")?.length() ?: 0 else preview.adds,
                term = applied.term.orEmpty(),
                leftOut = preview.groups.filter { it.leftOut },
            )
    }
}
