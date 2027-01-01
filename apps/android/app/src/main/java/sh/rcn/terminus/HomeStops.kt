package sh.rcn.terminus

data class HomeStop(val code: String, val name: String, val short: String?, val key: SearchRank.Key)

private const val FAR = "Opposite "

private fun inFull(name: String) = if (name.startsWith("Opp ")) FAR + name.removePrefix("Opp ") else name

fun homeStops(campus: Campus): List<List<HomeStop>> {
    val stops = campus.stops.associateBy { it.code }
    val aliases = campus.destinations.filter { it.kind == "stop" }.associate { it.code to it.aliases }
    val rows =
        campus.stops
            .map { s ->
                val name = inFull(s.fullName)
                val spellings = listOf(name, s.fullName, s.name, inFull(s.name))
                HomeStop(
                    s.code,
                    name,
                    s.name.takeIf { it != name },
                    SearchRank.Key("stop", s.code, name, spellings + aliases[s.code].orEmpty(), codes = spellings),
                )
            }
            .sortedWith(compareBy({ it.name.startsWith(FAR) }, { it.name.removePrefix(FAR).lowercase() }))
    val taken = mutableSetOf<String>()
    return rows
        .mapNotNull { row ->
            if (!taken.add(row.code)) return@mapNotNull null
            val across = stops.getValue(row.code).opposite?.takeIf { stops[it]?.opposite == row.code }
            listOfNotNull(row, rows.firstOrNull { it.code == across && taken.add(it.code) })
        }
        .sortedBy { it.first().name.removePrefix(FAR).lowercase() }
}

fun findHomeStops(groups: List<List<HomeStop>>, query: String): List<List<HomeStop>> {
    val q = query.trim { it.isWhitespace() || it == '\uFEFF' }.replace(Regex("\\s+"), " ")
    if (q.isEmpty()) return groups
    return SearchRank.rank(groups.flatten(), q, Int.MAX_VALUE) { it.key }
        .map { found -> groups.first { found in it }.sortedBy { it != found } }
        .distinctBy { group -> group.map { it.code }.toSet() }
}
