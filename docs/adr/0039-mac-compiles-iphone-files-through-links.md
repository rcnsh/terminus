# Share Apple source files through individual symlinks

The two apps fixed map framing and crash reporting independently, and
their route drawing order drifted. Each shared file now lives under
`apps/ios/Sources`. A same-name link in `apps/macos/Sources/Terminus`
lets SwiftPM compile the original inside the Mac target.

The iPhone folder determines target membership, translation table and CI
selection. Individual links keep Mac file-level tests working. Formatting,
line counts and the comment scanner skip links. A checkout or editor that
turns one back into a copy fails [the link tests](../../apps/api/test/shared-swift.test.js).

## Alternatives

- A package would need a public API and injected app types for code that
  still uses app-specific names. A shared library makes sense once the
  code stands alone.
- SwiftPM rejects external target paths and can silently omit individual
  source files outside its package. Moving the package up would also move
  build paths, release scripts and CI configuration.
- A third shared folder would change iPhone target and string discovery.

Verified on 26 December 2026 with Swift 6.4 and Xcode 27.3, including a
fresh clone and both release builds.
[How to share a file](../guides/repo-map.md#a-file-both-apple-apps-compile)
