package android.net

class Uri private constructor(private val text: String) {
    fun getHost(): String? = java.net.URI(text).host

    override fun toString() = text

    companion object {
        @JvmStatic fun parse(text: String) = Uri(text)

        @JvmStatic fun encode(text: String?): String? = text?.let { java.net.URLEncoder.encode(it, "UTF-8") }

        @JvmStatic fun fromParts(scheme: String, part: String, @Suppress("UNUSED_PARAMETER") fragment: String?) = Uri("$scheme:$part")
    }
}
