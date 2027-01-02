package sh.rcn.terminus.phone

internal const val PREVIEW = "/api/me/import/preview"
internal const val APPLY = "/api/me/import/apply"

internal fun group(kind: String, count: Int, title: String, text: String? = null, classes: String = "") =
    """{"kind":"$kind","count":$count,"title":"$title","text":${text?.let { "\"$it\"" }},"classes":[$classes]}"""

internal fun preview(review: String, asks: Boolean, title: String, action: String, vararg groups: String) =
    """{"review":"$review","needsConfirmation":$asks,"title":"$title","action":"$action","term":"Semester 1","groups":[${groups.joinToString(",")}]}"""

internal fun adds(vararg others: String) =
    preview("a", asks = false, "Add 2 classes?", "Import", group("added", 2, "Add 2 classes", "CS2030"), *others)

internal fun replaces(review: String = "a", action: String = "Replace") =
    preview(
        review,
        asks = true,
        "$action imported classes?",
        action,
        group("missing", 1, "1 module not found", "XX9999 has no classes in Semester 1"),
        group("removed", 1, "Remove 1 class", "MA2001", """{"name":"MA2001","when":"Wed 09:00","where":"LT19"}"""),
        group("kept", 1, "Keep 1 class", "CS2030", """{"name":"CS2030","when":"Mon 10:00","where":null,"note":"Skipped"}"""),
    )

internal fun applied(
    term: String = "Semester 1",
    needsReimport: Boolean = false,
    profile: String = """{"share":"s","trips":[],"unresolved":[]}""",
    already: Boolean = false,
) = """{"alreadyApplied":$already,"profile":$profile,"unresolved":[],"term":"$term","needsReimport":$needsReimport,"reimportReason":null}"""
