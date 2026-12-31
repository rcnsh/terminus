import Foundation
import os

struct CardOrder {
    private struct Save {
        let asked: Date
        let landed: Date
        var isAskedAgain: Bool
    }

    private var shown: [Target: Date] = [:]
    private var saves: [Target: Save] = [:]

    private static let last = OSAllocatedUnfairLock(initialState: Date.distantPast)

    static func next() -> Date {
        last.withLock { last in
            last = max(Date(), last.addingTimeInterval(0.000_001))
            return last
        }
    }

    func isNews(_ asked: Date, on target: Target) -> Bool { shown[target].map { asked > $0 } ?? true }

    mutating func takes(_ asked: Date, on target: Target) -> Bool {
        guard isNews(asked, on: target) else { return false }
        shown[target] = asked
        return true
    }

    mutating func takes(save asked: Date, on target: Target) -> (place: Date?, asksAgain: Bool) {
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

    mutating func asksAgain(afterDropping asked: Date, on target: Target) -> Bool {
        guard let save = saves[target], !save.isAskedAgain, save.asked < asked, asked < save.landed else { return false }
        saves[target]?.isAskedAgain = true
        return true
    }
}
