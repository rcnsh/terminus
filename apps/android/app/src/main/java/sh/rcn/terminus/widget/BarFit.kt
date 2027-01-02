package sh.rcn.terminus.widget

internal data class BarFit(
    val headline: String,
    val headSp: Float,
    val small: List<Line>,
    val smallScale: Float,
    val isMarked: Boolean,
    val isBadgeUnder: Boolean,
    val hasButton: Boolean,
) {
    private class Head(val text: String, val leastDp: Float, val overSmall: Float, val canCut: Boolean = false)

    private class Row(val lines: List<Line>, val isMarked: Boolean = false) {
        val rows = lines.maxOfOrNull { it.rows } ?: 1
    }

    private class Step(val large: List<Form>, val legible: List<Form> = large)

    private class Form(val head: Head, val row: Row, val isBadgeUnder: Boolean)

    companion object {
        const val START_DP = 12f
        const val END_DP = 4f
        const val BUTTON_DP = 32f
        const val BADGE_GAP_DP = 10f
        const val SMALL_GAP_DP = 5f
        const val MARK_SP = 13f
        private const val BADGE_SP = 16f
        private const val BADGE_EDGES_DP = 16f
        private const val BADGE_TALL_DP = 8f
        private const val SMALL_BADGE_EDGES_DP = 12f
        private const val SMALL_BADGE_TALL_DP = 2f
        private const val LARGEST_DP = 70f
        private const val FULL_DP = 14f
        private const val SHORT_DP = 11f
        private const val FULL_OVER_SMALL = 1.25f
        private const val SHORT_OVER_SMALL = 1.1f
        private const val LEAST_EMS = 4f
        private const val KEEP_LARGE = 0.8f
        private const val KEEP_LEGIBLE = 0.4f

        fun of(room: TextRoom, face: Face, w: Float, h: Float, button: Float): BarFit {
            val across = w - START_DP - END_DP
            return of(room, face, across - button, h, button > 0f)
                ?: of(room, face, across, h, hasButton = false)
                ?: cut(room, face, across, h)
        }

        private fun of(room: TextRoom, face: Face, across: Float, h: Float, hasButton: Boolean): BarFit? {
            val leg = face.leg
            val badge = leg?.svc?.let { badgeText(it, leg.paid) }
            val base = headSp(h)
            val full = Head(face.headline, FULL_DP, FULL_OVER_SMALL)
            val short = Head(face.short ?: face.headline, SHORT_DP, SHORT_OVER_SMALL)
            val heads =
                listOfNotNull(full, short, Head(face.headline, FULL_DP, FULL_OVER_SMALL, canCut = true).takeIf { face.short == null })

            fun fits(form: Form, least: Float, head: Float): BarFit? {
                val isBeside = badge != null && !form.isBadgeUnder
                val isUnder = badge != null && form.isBadgeUnder
                if (isBeside && room.tall(BADGE_SP) + BADGE_TALL_DP > h) return null
                val width = across - if (isBeside) room.wide(badge, BADGE_SP, true) + BADGE_EDGES_DP + BADGE_GAP_DP else 0f
                return room.scales(least).firstNotNullOfOrNull { k ->
                    val left =
                        width -
                            (if (isUnder) room.wide(badge, HEAD_SP * k, true) + SMALL_BADGE_EDGES_DP + SMALL_GAP_DP else 0f) -
                            (if (form.row.isMarked) room.dp(MARK_SP * k) else 0f)
                    val holds =
                        when {
                            form.row.lines.any { it.canCut } -> left >= LEAST_EMS * room.dp(HEAD_SP * k)
                            form.row.rows > 1 -> form.row.lines.all { room.holdsWrapped(it.at(k), left) }
                            else -> left >= 0f && (form.row.lines.isEmpty() || room.holdsRow(form.row.lines, k, left))
                        }
                    if (!holds) return@firstNotNullOfOrNull null
                    val under = if (isUnder) SMALL_BADGE_TALL_DP else 0f
                    val isBare = !isUnder && !form.row.isMarked && form.row.lines.isEmpty()
                    val tall = if (isBare) 0f else form.row.rows * room.tall(HEAD_SP * k) + under
                    val smallest = maxOf(form.head.leastDp, if (isBare) 0f else form.head.overSmall * room.dp(HEAD_SP * k))
                    fun holdsHead(sp: Float) =
                        if (form.head.canCut) width >= LEAST_EMS * room.dp(sp) else room.holds(form.head.text, sp, width, bold = true)
                    room
                        .scales(head)
                        .firstOrNull { holdsHead(base * it) && room.tall(base * it) + tall <= h }
                        ?.takeIf { room.dp(base * it) >= smallest }
                        ?.let {
                            BarFit(form.head.text, base * it, form.row.lines.map { l -> l.at(k) }, k, form.row.isMarked, isUnder, hasButton)
                        }
                }
            }

            fun first(step: Step): BarFit? =
                step.large.firstNotNullOfOrNull { fits(it, room.readable(KEEP_LARGE), KEEP_LARGE) }
                    ?: step.legible.firstNotNullOfOrNull { fits(it, room.readable(KEEP_LEGIBLE), 0f) }

            fun placed(heads: List<Head>, rows: List<Row>): List<Form> = heads.flatMap { head ->
                listOf(false, true).filter { !it || badge != null }.flatMap { isUnder -> rows.map { Form(head, it, isUnder) } }
            }

            val said = if (journeyLeads(face)) listOfNotNull(leg?.text, face.stopAndTime) else listOfNotNull(face.sub)
            val mark = mark(face)
            val steps =
                if (face.notes.isEmpty()) {
                    val words = said.take(1).map { Row(listOf(Line(it, HEAD_SP, canCut = true))) }
                    listOf(Step(placed(heads, words)), Step(placed(heads, listOf(Row(emptyList())))))
                } else {
                    val notes = face.noteLines()
                    val named = notes.flatMap { note -> said.map { Row(listOf(Line("$it · ", HEAD_SP), note)) } }
                    val alone = notes.map { Row(listOf(it)) }
                    val wrapped = notes.map { Row(listOf(it.copy(rows = 2))) }
                    listOf(
                        Step(
                            placed(listOf(full), named) + placed(heads, alone) + placed(heads, wrapped),
                            placed(heads, alone.takeLast(1)) + placed(heads, wrapped.takeLast(1)),
                        ),
                        Step(placed(heads, listOf(mark))),
                    )
                }
            return steps.firstNotNullOfOrNull(::first)
        }

        private fun mark(face: Face): Row =
            if (face.isUpdating) Row(listOf(Line(SHORT_UPDATING, HEAD_SP))) else Row(emptyList(), isMarked = true)

        private fun headSp(h: Float): Float = if (h < LARGEST_DP) 18f else 20f

        private fun cut(room: TextRoom, face: Face, across: Float, h: Float): BarFit {
            val text = face.short ?: face.headline
            val mark = mark(face).takeIf { face.notes.isNotEmpty() }
            val isBadgeUnder = face.leg?.svc != null
            val hasRow = mark != null || isBadgeUnder
            val k = room.largest { room.tall(headSp(h) * it) + (if (hasRow) room.tall(HEAD_SP * it) + SMALL_BADGE_TALL_DP else 0f) <= h }
            val sp = headSp(h) * minOf(k, room.largest { room.holds(text, headSp(h) * it, across, bold = true) })
            return BarFit(text, sp, mark?.lines.orEmpty().map { it.at(k) }, k, mark?.isMarked == true, isBadgeUnder, hasButton = false)
        }
    }
}

private const val SHORT_UPDATING = "…"
