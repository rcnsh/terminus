--------------------------- MODULE TripPush ---------------------------
VARIABLES wake, step, pushed, accepted, checked

Init == /\ wake = "sending" /\ step = "sending"
        /\ pushed = "none" /\ accepted = "none" /\ checked = FALSE

AcceptDue == /\ wake = "sending" /\ wake' = "accepted"
             /\ accepted' = "due" /\ UNCHANGED <<step, pushed, checked>>

AcceptIdle == /\ step = "sending" /\ step' = "accepted"
              /\ accepted' = "idle" /\ UNCHANGED <<wake, pushed, checked>>

WakeNote == /\ wake = "accepted" /\ wake' = "saved"
            /\ pushed' = "due" /\ UNCHANGED <<step, accepted, checked>>

StepNote == /\ step = "accepted" /\ step' = "saved"
            /\ pushed' = "idle" /\ UNCHANGED <<wake, accepted, checked>>

Settled == wake = "saved" /\ step = "saved"

NextAlarm == /\ Settled /\ ~checked /\ checked' = TRUE
             /\ accepted' = IF pushed = "due" THEN "idle" ELSE accepted
             /\ pushed' = "idle" /\ UNCHANGED <<wake, step>>

Next == AcceptDue \/ AcceptIdle \/ WakeNote \/ StepNote \/ NextAlarm
        \/ (checked /\ UNCHANGED <<wake, step, pushed, accepted, checked>>)

LatestNote == Settled => pushed = "idle"
LastAcceptedAfterAlarm == checked => accepted = "idle"
=======================================================================
