import Foundation

#if DEBUG
    enum BenchServer {
        static func refusal(_ base: String?) -> String? {
            guard let base, Servers.isLocal(base) else { return "bench: TERMINUS_API_BASE must be a server on this Mac" }
            return nil
        }

        #if TERMINUS_BENCH
            static func check(_ base: String?) {
                guard let refused = refusal(base) else { return }
                FileHandle.standardError.write(Data("\(refused)\n".utf8))
                exit(78)
            }
        #endif
    }
#endif
