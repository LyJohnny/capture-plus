import AppKit

/// While Safari is in split full screen, a click (not a drag) on the divider between the
/// two halves opens a small Capture + menu: crop, Zoom/Stretch, toolbar, exit. The
/// divider belongs to macOS, so Capture + only watches for clicks on it and can't block
/// them; dragging it still resizes the halves.
@MainActor
final class SplitDividerMenu: NSObject {
    static let shared = SplitDividerMenu()

    private var monitor: Any?
    private var press: (point: NSPoint, time: TimeInterval)?

    func start() {
        guard monitor == nil else { return }
        monitor = NSEvent.addGlobalMonitorForEvents(matching: [.leftMouseDown, .leftMouseUp]) { [weak self] event in
            MainActor.assumeIsolated { self?.handle(event) }
        }
    }

    func stop() {
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }

    private func handle(_ event: NSEvent) {
        let point = NSEvent.mouseLocation
        if event.type == .leftMouseDown {
            press = (point, event.timestamp)
            return
        }
        // A click: released within half a second, less than 4 pt from where it went down.
        guard let press, hypot(point.x - press.point.x, point.y - press.point.y) < 4,
              event.timestamp - press.time < 0.5, isDivider(at: point) else { return }
        self.press = nil
        showMenu(at: point)
    }

    /// The divider is a thin, full-height window; check the frontmost normal window there.
    private func isDivider(at point: NSPoint) -> Bool {
        guard let primary = NSScreen.screens.first else { return false }
        let p = CGPoint(x: point.x, y: primary.frame.maxY - point.y)   // to top-left origin
        let list = CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID)
            as? [[String: Any]] ?? []
        for info in list where info[kCGWindowLayer as String] as? Int == 0 {
            guard let dict = info[kCGWindowBounds as String] as? NSDictionary,
                  let rect = CGRect(dictionaryRepresentation: dict), rect.contains(p) else { continue }
            return rect.width <= 24 && rect.height >= 300
        }
        return false
    }

    private func showMenu(at point: NSPoint) {
        let menu = NSMenu()
        menu.autoenablesItems = false
        menu.addItem(item("Crop Black Bars", #selector(crop), shortcut: "crop"))
        menu.addItem(item("Switch Zoom / Stretch", #selector(mode), shortcut: "mode"))
        menu.addItem(.separator())
        let toolbar = item("Show Safari Toolbar", #selector(toggleToolbar))
        toolbar.state = SafariSplitScreen.toolbarHidden ? .off : .on
        menu.addItem(toolbar)
        menu.addItem(.separator())
        menu.addItem(item("Exit Split Full Screen", #selector(exit)))
        NSApp.activate(ignoringOtherApps: true)   // an accessory app's menu needs focus to track
        menu.popUp(positioning: nil, at: point, in: nil)
    }

    private func item(_ title: String, _ action: Selector, shortcut: String? = nil) -> NSMenuItem {
        let item = NSMenuItem(title: title, action: action, keyEquivalent: "")
        item.target = self
        if let shortcut, let combo = SafariSplitScreen.shortcut(shortcut), !combo.isEmpty {
            item.title += "    " + WebShortcut.label(combo)
        }
        return item
    }

    @objc private func crop() { SafariSplitScreen.sendShortcut("crop") }
    @objc private func mode() { SafariSplitScreen.sendShortcut("mode") }
    @objc private func toggleToolbar() { SafariSplitScreen.toggleToolbar() }
    @objc private func exit() { SafariSplitScreen.exitFromMenu() }
}
