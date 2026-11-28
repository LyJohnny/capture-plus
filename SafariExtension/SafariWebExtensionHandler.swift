import AppKit
import SafariServices

/// Native side of the Safari extension. The extension's settings (crop mode,
/// notifications, color, keyboard shortcuts) live in Capture +'s own preferences as
/// `safariVideo.*`, edited in Capture + Settings; the extension reads and writes them
/// through these messages. The sandbox exception in SafariExtension.entitlements allows
/// access to that one preferences domain.
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    private let domain = "com.joh.captureplus" as CFString
    private let keys = ["mode", "toasts", "color", "shortcuts"].map { "safariVideo.\($0)" }

    func beginRequest(with context: NSExtensionContext) {
        let item = context.inputItems.first as? NSExtensionItem
        let message = item?.userInfo?[SFExtensionMessageKey] as? [String: Any] ?? [:]
        var reply: [String: Any] = [:]

        switch message["type"] as? String {
        case "get-settings":
            CFPreferencesAppSynchronize(domain)
            var values: [String: Any] = [:]
            for key in keys {
                if let value = CFPreferencesCopyAppValue(key as CFString, domain) { values[key] = value }
            }
            reply["settings"] = values
            // Lets Capture + Settings show that the extension is connected.
            set("safariVideo.lastSeen", Date().timeIntervalSince1970)
        case "set-settings":
            for (key, value) in message["values"] as? [String: Any] ?? [:] where keys.contains(key) {
                set(key, value)
            }
        case "split-state":   // false once Capture + has seen the split end, however it ended
            CFPreferencesAppSynchronize(domain)
            reply["active"] = CFPreferencesCopyAppValue("safariVideo.splitActive" as CFString, domain) as? Bool ?? false
        case "open-settings":
            if let url = URL(string: "captureplus://settings") { NSWorkspace.shared.open(url) }
        case "split":   // Capture + presses Safari's Window › Full Screen Tile menu (needs Accessibility)
            openInBackground("captureplus://split?side=\(message["side"] as? String ?? "off")")
        case "toolbar": // Capture + toggles Safari's View › Always Show Toolbar in Full Screen
            openInBackground("captureplus://toolbar?hidden=\((message["hidden"] as? Bool ?? false) ? 1 : 0)")
        default:
            break
        }

        let response = NSExtensionItem()
        response.userInfo = [SFExtensionMessageKey: reply]
        context.completeRequest(returningItems: [response], completionHandler: nil)
    }

    private func openInBackground(_ link: String) {
        guard let url = URL(string: link) else { return }
        let config = NSWorkspace.OpenConfiguration()
        config.activates = false
        NSWorkspace.shared.open(url, configuration: config)
    }

    private func set(_ key: String, _ value: Any) {
        CFPreferencesSetAppValue(key as CFString, value as CFPropertyList, domain)
        CFPreferencesAppSynchronize(domain)
    }
}
