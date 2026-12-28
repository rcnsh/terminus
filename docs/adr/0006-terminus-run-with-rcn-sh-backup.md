# Give each site one address

The project can take `terminus.run` with it on handover. The owner's
`rcn.sh` stays with the owner. A fallback that sends a session token to
another domain would cross that boundary, so each app calls only its own
site and each Worker answers on one domain.

This file's name comes from the move to `terminus.run`, when apps could
retry on an `rcn.sh` address because some campus networks refused the new
domain. The apps that did so are out of use. The cost is that a network
which blocks `terminus.run` blocks the app, with no second address to try.

Never fall back from a test or mistyped address. It could send a test
write to a live account. [Current routing](../operations/addresses.md)
