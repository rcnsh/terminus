import Foundation

struct Lesson: Decodable, Hashable, Sendable {
    let module: String
    let venue: String
    let day: Int
    let arriveByMin: Int
    let endMin: Int?
}

struct ChooseStop: Decodable, Hashable, Sendable {
    let label: String
    let lesson: Lesson
}
