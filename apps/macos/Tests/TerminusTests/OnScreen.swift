import AppKit
import ApplicationServices
import Testing

@MainActor
enum OnScreen {
    static func window(_ title: String) -> AXUIElement? {
        let windows = attribute(AXUIElementCreateApplication(getpid()), kAXWindowsAttribute) as? [AXUIElement] ?? []
        return windows.first { attribute($0, kAXTitleAttribute) as? String == title }
    }

    static func attribute(_ element: AXUIElement, _ name: String) -> AnyObject? {
        var value: AnyObject?
        return AXUIElementCopyAttributeValue(element, name as CFString, &value) == .success ? value : nil
    }

    static func children(_ element: AXUIElement) -> [AXUIElement] {
        attribute(element, kAXChildrenAttribute) as? [AXUIElement] ?? []
    }

    @discardableResult
    static func press(_ button: String, in window: NSWindow) -> Bool {
        func get(_ o: NSObject, _ name: String) -> Any? {
            let ask = NSSelectorFromString(name)
            return o.responds(to: ask) ? o.perform(ask)?.takeUnretainedValue() : nil
        }
        func find(_ e: Any) -> NSObject? {
            guard let e = e as? NSObject else { return nil }
            let names = ["accessibilityLabel", "accessibilityTitle"].map { get(e, $0) as? String }
            if get(e, "accessibilityRole") as? String == "AXButton", names.contains(button) { return e }
            for child in get(e, "accessibilityChildren") as? [Any] ?? [] { if let hit = find(child) { return hit } }
            return nil
        }
        let press = NSSelectorFromString("accessibilityPerformPress")
        guard let hit = find(window), hit.responds(to: press) else {
            Issue.record("no button \(button)")
            return false
        }
        typealias Press = @convention(c) (NSObject, Selector) -> Bool
        return unsafeBitCast(hit.method(for: press), to: Press.self)(hit, press)
    }
}
