import Foundation

extension CrashReport {
    static let foreignBinaries: Set<String> = ["dyld_sim", "UIKitCore"]

    static func isMacCrash(callStackJSON data: Data) -> Bool {
        guard let root = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
            let stacks = root["callStacks"] as? [[String: Any]]
        else { return true }
        func foreign(_ frames: [[String: Any]]) -> Bool {
            frames.contains { f in
                (f["binaryName"] as? String).map(foreignBinaries.contains) == true
                    || foreign(f["subFrames"] as? [[String: Any]] ?? [])
            }
        }
        return !stacks.contains { foreign($0["callStackRootFrames"] as? [[String: Any]] ?? []) }
    }
}
