import Foundation
import os

struct CardOrder {
    struct Place: Comparable, Codable, Sendable {
        static let start = Place(ns: 0)

        let ns: UInt64

        var thisBoot: Place { CardOrder.isFromAnEarlierBoot(self) ? .start : self }

        static func < (a: Place, b: Place) -> Bool { a.ns < b.ns }
    }

    private struct Save {
        let asked: Place
        let landed: Place
        var isAskedAgain: Bool
    }

    private var shown: [Target: Place] = [:]
    private var saves: [Target: Save] = [:]

    private static let last = OSAllocatedUnfairLock(initialState: Place.start)
    private static let slackNs: UInt64 = 1_000_000_000

    static var sinceBootNs: UInt64 { clock_gettime_nsec_np(CLOCK_MONOTONIC_RAW) }

    static func next() -> Place {
        last.withLock { last in
            last = Place(ns: max(sinceBootNs, last.ns + 1))
            return last
        }
    }

    static func isFromAnEarlierBoot(_ place: Place) -> Bool { place.ns > sinceBootNs + slackNs }

    func place(of target: Target) -> Place { shown[target] ?? .start }

    func isNews(_ asked: Place, on target: Target) -> Bool { shown[target].map { asked > $0 } ?? true }

    mutating func takes(_ asked: Place, on target: Target) -> Bool {
        guard isNews(asked, on: target) else { return false }
        shown[target] = asked
        return true
    }

    mutating func takes(save asked: Place, on target: Target) -> (place: Place?, asksAgain: Bool) {
        let crossed = saves[target].map { asked < $0.landed } ?? false
        if let newest = saves[target], asked < newest.asked {
            saves[target]?.isAskedAgain = true
            return (nil, true)
        }
        let landed = Self.next()
        saves[target] = Save(asked: asked, landed: landed, isAskedAgain: crossed)
        shown[target] = landed
        return (landed, crossed)
    }

    mutating func asksAgain(afterDropping asked: Place, on target: Target) -> Bool {
        guard let save = saves[target], !save.isAskedAgain, save.asked < asked, asked < save.landed else { return false }
        saves[target]?.isAskedAgain = true
        return true
    }
}
