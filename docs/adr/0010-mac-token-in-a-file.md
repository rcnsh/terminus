# Keep the Mac device token in a private file

With self-signed builds, Keychain identified each update by its code
hash and prompted for the token again (3aefdebb). The Mac stores the
token atomically in a mode 0600 file inside a 0700 directory (b94b67f6).

Published Mac builds now use Developer ID. The file remains the storage
contract. Check [data isolation and signing](../../apps/macos/README.md)
before changing it or testing a migration.
