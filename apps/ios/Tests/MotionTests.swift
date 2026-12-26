import SwiftUI
import Testing

@testable import Terminus

@MainActor
struct MotionTests {
    private let opened = Date(timeIntervalSince1970: 1_790_000_000)

    @Test func theScreenTheAppOpensOnDoesNotArrive() {
        let trail = ScreenTrail()
        #expect(!trail.came(to: .tabs, at: opened))
        #expect(!trail.came(to: .tabs, at: opened.addingTimeInterval(1)))
    }

    @Test func aScreenArrivesOnlyJustAfterTheOneBefore() {
        let trail = ScreenTrail()
        _ = trail.came(to: .welcome, at: opened)
        let left = opened.addingTimeInterval(60)
        #expect(trail.came(to: .setup, at: left))
        #expect(trail.came(to: .setup, at: left.addingTimeInterval(ScreenTrail.fresh - 0.1)))
        #expect(!trail.came(to: .setup, at: left.addingTimeInterval(ScreenTrail.fresh)))
        #expect(trail.came(to: .tabs, at: left.addingTimeInterval(300)))
    }

    @Test func aPieceThatTurnsUpLateWaitsOnlyForWhatIsLeft() {
        let arrival = Arrival(began: opened, lasts: 380)
        #expect(arrival.left(of: 320, at: opened) == 320)
        #expect(arrival.left(of: 320, at: opened.addingTimeInterval(0.2)).map { Int($0.rounded()) } == 120)
        #expect(arrival.left(of: 320, at: opened.addingTimeInterval(0.5)) == 0)
        #expect(arrival.left(of: 320, at: opened.addingTimeInterval(0.7)) == nil)
        #expect(Arrival(lasts: 380).left(of: 320, at: opened) == nil)
    }

    @Test func thePiecesOfAStageStartOneAfterAnother() {
        let arrival = Arrival(starts: 270, gap: 45)
        #expect(arrival.start(of: 0) == 270)
        #expect(arrival.start(of: 3) == 405)
    }

    @Test func aStepsButtonsTakeNoTapJustAfterTheStepChanges() {
        var taps = StepTaps()
        #expect(taps.taken(at: opened))
        taps.stepChanged(at: opened)
        #expect(!taps.taken(at: opened))
        #expect(!taps.taken(at: opened.addingTimeInterval(StepTaps.hold - 0.01)))
        #expect(taps.taken(at: opened.addingTimeInterval(StepTaps.hold + 0.01)))
    }

    @Test func aStepChangeStartsTheWaitForASecondTap() {
        let setup = OnboardingModel()
        #expect(setup.taps.taken())
        setup.next()
        #expect(setup.step == 1)
        #expect(!setup.taps.taken())
        #expect(setup.taps.taken(at: Date().addingTimeInterval(StepTaps.hold + 0.01)))
        setup.back()
        #expect(!setup.taps.taken())
    }

    @Test func theRoadsBusComesFromOffTheLeadingEdge() {
        for parked in [CGFloat(12), 207, 640] {
            #expect(busX(parked: parked, coming: 0) == parked)
            #expect(busX(parked: parked, coming: 1) + busReach == 0)
            #expect(busX(parked: parked, coming: 0.5) < parked)
        }
    }

    @Test func theRoadsBusIsDrivenByItsTimeAndNotTheClock() {
        let now = Date(timeIntervalSinceReferenceDate: 800_000_010)
        func place(in s: Double, at then: Date? = nil) -> RoadDrive.Place {
            RoadDrive.place(due: now.addingTimeInterval(s), color: 0xFF8000, now: then ?? now)
        }
        func far(_ place: RoadDrive.Place) -> CGFloat { RoadDrive.bus(at: place, live: true, now: now).far }
        #expect(place(in: 300) == place(in: 300, at: now.addingTimeInterval(1)))
        #expect(place(in: 300) != place(in: 360))
        #expect(place(in: 1800) == place(in: 3000))
        #expect(far(place(in: 450)) == 0.5)
        #expect(far(place(in: 3000)) >= 1)
        #expect(far(place(in: -30)) == 0)
        #expect(RoadDrive.bus(at: place(in: 300), live: false, now: now) == RoadBus(color: 0xFF8000, far: 300 / 900, live: false))
    }

    @Test func theLiveryLeavesStripeByStripe() {
        let last = Motion.liveryStripes - 1
        for stripe in 0...last {
            #expect(Motion.liveryLeft(stripe, of: 0) == 0)
            #expect(abs(Motion.liveryLeft(stripe, of: 1) - 1) < 0.001)
        }
        #expect(Motion.liveryLeft(0, of: 0.5) > Motion.liveryLeft(last, of: 0.5))
        let firstDone = CGFloat(Motion.liveryStripeMs / Motion.liveryMs)
        #expect(abs(Motion.liveryLeft(0, of: firstDone) - 1) < 0.001)
        #expect(Motion.liveryLeft(last, of: firstDone) < 1)
    }
}
