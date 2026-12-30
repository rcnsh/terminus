package sh.rcn.terminus

fun Compare.chosen(): Compare =
    copy(
        rows = rows.map { if (it.selected) it.copy(recommended = false) else it },
        choice = "Your choice",
        reset = "Use recommendation",
    )
