package sh.rcn.terminus

class HandPan {
    private var touched = false

    fun touch() {
        touched = true
    }

    fun newAim() {
        touched = false
    }

    fun endsAim(byGesture: Boolean) = byGesture && touched
}
