import Foundation

enum PairCode {
    static let length = 6
    static let alphabet = Set("23456789ABCDEFGHJKMNPQRSTVWXYZ")

    static func edit(old: String, new: String) -> String {
        let up = new.uppercased()
        let chars = up.filter(isCode)
        if chars.count - old.count <= 1 { return String(chars.prefix(length)) }
        let words = up.split(whereSeparator: { !isCode($0) })
        if let w = words.last(where: { $0.count == length && $0.allSatisfy { alphabet.contains($0) } }) { return String(w) }
        return String(chars.suffix(length))
    }

    private static func isCode(_ c: Character) -> Bool {
        c.isASCII && (c.isNumber || ("A"..."Z").contains(c))
    }

    static var hosts: Set<String> {
        var hosts: Set<String> = ["terminus.run", "beta.terminus.run"]
        for s in Servers.choices + [Api.site] { if let h = URL(string: s)?.host?.lowercased() { hosts.insert(h) } }
        return hosts
    }

    static func scanned(_ s: String, hosts: Set<String> = hosts) -> String? {
        let text = s.trimmingCharacters(in: .whitespacesAndNewlines)
        if let url = URL(string: text), let host = url.host?.lowercased() {
            guard hosts.contains(host), url.path == "/pair" || url.path == "/pair/",
                let code = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems?.first(where: { $0.name == "code" })?.value
            else { return nil }
            return valid(code)
        }
        return valid(text)
    }

    private static func valid(_ code: String) -> String? {
        let c = code.uppercased()
        return c.count == length && c.allSatisfy { alphabet.contains($0) } ? c : nil
    }
}
