# The Mac compiles some of the iPhone's files, through links

The Mac app is a Swift package (`apps/macos`) and the iPhone app an XcodeGen project (`apps/ios`). They were written apart, and the Mac carried its own copy of files the iPhone has (the map's data, crash reports) and of parts of files: the server list, the search ranking, the map's layers. Copies drift. In December 2026 the iPhone drew its route lines in service order while the Mac's order changed from launch to launch, the Mac framed campus by its stops alone until that was fixed there a second time, and each app got its own fix for the same crash report being posted twice.

So a file both apps need is one file, the iPhone's. In `apps/macos/Sources/Terminus` a symbolic link of the same name points at it:

    MapData.swift -> ../../../ios/Sources/App/Map/MapData.swift

SwiftPM compiles what a link in a target's folder points at, so `swift build`, `swift test` and `build.sh` need nothing else, and `Package.swift` is unchanged. How to share one more file is in [repo-map.md](../agents/repo-map.md#a-file-both-apple-apps-compile).

What is odd about it, and why:

- **The iPhone's file is the real one, and it stays where it was.** There its folder decides which targets compile it (`Sources/Shared` goes into the app, the widgets and the watch), `strings.py` names its strings table by that folder, and the iPhone jobs in `apple.yml` are keyed on `apps/ios/**` alone. The Mac job is keyed on every Swift file in the repo, since it checks their formatting. So a change to a shared file runs both apps' jobs with the keys as they were, and a change to a Mac file still runs only the Mac's.
- **One link for each file, not one linked folder.** The Mac's tests list `Sources/Terminus` and read each file there (every `L("…")` has its Chinese, every setting goes through `AppData`); they read a linked file like any other and would not look inside a folder. `ls -l` shows which files are the iPhone's, and GitHub marks them.
- **What differs between the apps stays in the file, under `#if os(macOS)`,** in one place where it can be: `Platform` at the top of `CrashReports.swift` holds everything the two do differently. What only the Mac has goes in a Mac file of another name (`MacCrashes.swift`). Shared code uses only names both apps have.
- **A part of a file gets a file of its own first,** since the Mac takes whole files: `Servers.swift`, `SearchRank.swift`, `Lenient.swift` and `ApiError.swift` came out of the iPhone's `Api.swift`, `Boards.swift`, `Answer.swift` and `Net.swift`, `FlowLayout.swift` out of `AnswerCard.swift`, and `MapLayers.swift` out of both apps' map coordinators. The answer types around them stay each app's own (ADR 0026).
- **Where the two apps draw differently, the caller says how, and the file has no `#if` for it.** `MapLayers.build` is given the look and whether stop names read a source of their own, and `FlowLayout` how a row lines up, so the file reads the same for both and each difference is written once, where the app asks. `#if os(macOS)` is for what a caller can't pass: which settings a file reads, AppKit's types against UIKit's. The Mac's `MapWindowTests` holds what the Mac passes for the map.
- **`#filePath` in a shared file is the link's path in the Mac's build and the file's own in the iPhone's,** since SwiftPM hands the compiler the link. Shared code finds nothing by it.
- **Anything that walks git's files meets a shared file twice.** `swift format` skips a link, so the file is formatted once, through its own path. `scripts/loc.mjs` and the comment scanner leave links out (`tracked()`). The Mac's `AppDataTests` reads only the Mac's side of each `#if os(macOS)`.
- **A link can turn back into a copy:** an editor that saves by writing a new file over it, or a checkout that makes no symbolic links (Windows without `core.symlinks`). The two would then drift again with nothing to show it. `shared-swift.test.js`, in the API's tests, fails when a link is checked out as a file, when one points anywhere but at an iPhone source of its own name, and when a Mac source has the same text as an iPhone one.

Tried on 26 December 2026 with Swift 6.4 and Xcode 27.3: `swift build`, `swift test` and the arm64 release build in `apps/macos`; `swift build` and `build.sh` in a fresh clone, which checks the links out as links; and the iPhone's unit tests and its unsigned Release build, with the widgets and the watch app.

Rejected:

- **A local Swift package both apps depend on.** A module of its own can't see an app's names, and these files lean on them: `Api.version`, `Servers.reach`, `hexRGB`, and on the Mac `AppData` and `Bench`. Each type would turn `public` and each of those would have to be passed in. That is the right shape for code that stands alone, and none of what the two apps repeat does.
- **Naming the iPhone's files in `Package.swift`.** SwiftPM refuses a target whose `path` is outside the package's folder, and a file outside it named in `sources` is left out of the build without a word (tried: the build fails only where the file's names are used).
- **Moving the package up to `apps/`,** so both folders are inside it. A target still has one folder, so it would be `apps/` with a list of what to leave out, and the release scripts, CI and `.build` would all move for it.
- **A folder for neither app** (`apps/apple/`), linked or listed from both. The iPhone's side of every rule in the first point would change, and both CI keys with it, for a file that would then sit apart from the code it belongs with.
