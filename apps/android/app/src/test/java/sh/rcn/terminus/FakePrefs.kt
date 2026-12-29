package sh.rcn.terminus

import android.content.SharedPreferences

internal class FakePrefs : SharedPreferences {
    val values = mutableMapOf<String, Any?>()
    @Volatile var full = false

    override fun getAll(): MutableMap<String, *> = values

    override fun getString(key: String, default: String?) = values[key] as String? ?: default

    override fun getStringSet(key: String, default: MutableSet<String>?) =
        @Suppress("UNCHECKED_CAST") (values[key] as MutableSet<String>? ?: default)

    override fun getInt(key: String, default: Int) = values[key] as Int? ?: default

    override fun getLong(key: String, default: Long) = values[key] as Long? ?: default

    override fun getFloat(key: String, default: Float) = default

    override fun getBoolean(key: String, default: Boolean) = values[key] as Boolean? ?: default

    override fun contains(key: String) = key in values

    override fun registerOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener) = Unit

    override fun unregisterOnSharedPreferenceChangeListener(l: SharedPreferences.OnSharedPreferenceChangeListener) = Unit

    override fun edit() =
        object : SharedPreferences.Editor {
            private fun put(key: String, value: Any?) = apply { values[key] = value }

            override fun putString(key: String, value: String?) = put(key, value)

            override fun putStringSet(key: String, value: MutableSet<String>?) = put(key, value?.toMutableSet())

            override fun putInt(key: String, value: Int) = put(key, value)

            override fun putLong(key: String, value: Long) = put(key, value)

            override fun putFloat(key: String, value: Float) = put(key, value)

            override fun putBoolean(key: String, value: Boolean) = put(key, value)

            override fun remove(key: String) = apply { values.remove(key) }

            override fun clear() = apply { values.clear() }

            override fun commit() = !full

            override fun apply() = Unit
        }
}
