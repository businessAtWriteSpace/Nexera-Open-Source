struct WatchPageSelection {
    private(set) var ids: [String] = []
    private(set) var selectedID: String?

    mutating func select(_ id: String?) {
        guard let id, ids.contains(id) else { return }
        selectedID = id
    }

    mutating func update(_ current: [String]) {
        selectedID = preferred(in: current)
        ids = current
    }

    func preferred(in current: [String]) -> String? {
        guard !current.isEmpty, let selectedID else { return current.first }
        if current.contains(selectedID) { return selectedID }
        guard let oldIndex = ids.firstIndex(of: selectedID) else { return current.first }

        let surviving = Set(current)
        for distance in 1..<ids.count {
            if oldIndex + distance < ids.count, surviving.contains(ids[oldIndex + distance]) {
                return ids[oldIndex + distance]
            }
            if oldIndex >= distance, surviving.contains(ids[oldIndex - distance]) {
                return ids[oldIndex - distance]
            }
        }
        return current[min(oldIndex, current.count - 1)]
    }
}
