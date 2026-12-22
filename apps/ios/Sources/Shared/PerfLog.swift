import Foundation
import os

enum TimingStart: String, Sendable { case cold, warm }

enum PerfLog {
    static let subsystem = "sh.rcn.terminus.perf"

    #if DEBUG
        private static let log = Logger(subsystem: subsystem, category: "timing")
    #endif

    static func write(
        _ metric: String, ms: Double, start: TimingStart, until: Date = Date(), _ more: @autoclosure () -> [(String, String)] = []
    ) {
        #if DEBUG
            let line = line(metric, ms: ms, start: start, until: until, more())
            log.notice("\(line, privacy: .public)")
        #endif
    }

    static func line(_ metric: String, ms: Double, start: TimingStart, until: Date, _ more: [(String, String)]) -> String {
        let posix = Locale(identifier: "en_US_POSIX")
        let at = until.timeIntervalSince1970 * 1000
        let times = [("from", at - ms), ("until", at)].map { "\($0)=" + String(format: "%.1f", locale: posix, $1) }
        let took = String(format: "%.1f", locale: posix, ms)
        return (["perf", metric, took, start.rawValue] + times + more.map { "\($0)=\($1)" }).joined(separator: " ")
    }
}
