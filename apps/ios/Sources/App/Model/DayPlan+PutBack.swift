extension [DayPlan.Item] {
    private func place(for item: DayPlan.Item, asIn whole: [DayPlan.Item]) -> Int {
        let its = whole.firstIndex { $0.key == item.key }
        let last = lastIndex { row in
            guard let its, let known = whole.firstIndex(where: { $0.key == row.key }) else { return row.startsAt < item.startsAt }
            return known < its
        }
        return last.map { $0 + 1 } ?? 0
    }

    mutating func putBack(_ item: DayPlan.Item, asIn whole: [DayPlan.Item]) {
        guard !contains(where: { $0.key == item.key }) else { return }
        insert(item, at: place(for: item, asIn: whole))
    }
}
