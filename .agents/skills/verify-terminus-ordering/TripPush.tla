--------------------------- MODULE TripPush ---------------------------
VARIABLES wake, step, pushed, unsure, accepted, checked

Init == /\ wake = "sending" /\ step = "sending"
        /\ pushed = "none" /\ unsure = FALSE
        /\ accepted = "none" /\ checked = FALSE

AcceptDue == /\ wake = "sending" /\ wake' = "accepted"
             /\ accepted' = "due" /\ UNCHANGED <<step, pushed, unsure, checked>>

AcceptIdle == /\ step = "sending" /\ step' = "accepted"
              /\ accepted' = "idle" /\ UNCHANGED <<wake, pushed, unsure, checked>>

WakeNote == /\ wake = "accepted" /\ wake' = "saved"
            /\ pushed' = IF step = "saved" THEN pushed ELSE "due"
            /\ unsure' = TRUE /\ UNCHANGED <<step, accepted, checked>>

StepNote == /\ step = "accepted" /\ step' = "saved"
            /\ pushed' = "idle" /\ UNCHANGED <<wake, unsure, accepted, checked>>

Settled == wake = "saved" /\ step = "saved"

NextAlarm == /\ Settled /\ ~checked /\ checked' = TRUE
             /\ accepted' = IF unsure \/ pushed = "due" THEN "idle" ELSE accepted
             /\ pushed' = "idle" /\ unsure' = FALSE
             /\ UNCHANGED <<wake, step>>

Next == AcceptDue \/ AcceptIdle \/ WakeNote \/ StepNote \/ NextAlarm
        \/ (checked /\ UNCHANGED <<wake, step, pushed, unsure, accepted, checked>>)

LatestNote == Settled => pushed = "idle"
LastAcceptedAfterAlarm == checked => accepted = "idle"
=======================================================================
