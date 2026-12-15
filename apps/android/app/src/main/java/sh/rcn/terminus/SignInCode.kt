package sh.rcn.terminus

const val CODE_LENGTH = 6

const val PAIR_ALPHABET = "23456789ABCDEFGHJKMNPQRSTVWXYZ"

const val DIGITS = "0123456789"

fun codeEdit(old: String, new: String, alphabet: String = PAIR_ALPHABET): String {
    val letters = alphabet.any { it in 'A'..'Z' }
    val isCodeChar = { c: Char -> c in '0'..'9' || (letters && c in 'A'..'Z') }
    val up = new.uppercase()
    val chars = up.filter(isCodeChar)
    if (chars.length - old.length <= 1) return chars.take(CODE_LENGTH)
    up.split(Regex(if (letters) "[^A-Z0-9]+" else "[^0-9]+"))
        .lastOrNull { w -> w.length == CODE_LENGTH && w.all { it in alphabet } }
        ?.let {
            return it
        }
    return chars.takeLast(CODE_LENGTH)
}
