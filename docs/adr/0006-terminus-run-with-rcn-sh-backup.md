# Keep the old domains for older apps

The project can take `terminus.run` with it on handover. The owner's
`rcn.sh` stays with the owner. A fallback that sends a session token to
the old domain would cross that boundary.

During the move, a connection failure on campus could prevent every
request to the new domain. A single fallback kept apps usable until
network filters reclassified it. From 3.6.0 the apps have no backup.
Older builds still need both domains attached.

Never fall back from a test or mistyped address. It could send a test
write to a live account. [Current routing](../operations/addresses.md)
