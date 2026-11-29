import AppKit
import ApplicationServices

/// Puts Safari's front window into macOS split full screen (Window › Full Screen Tile ›
/// Left/Right of Screen), or takes it out of full screen, by pressing Safari's own menu
/// items through Accessibility. Safari extensions can't do this themselves, so the
/// "Capture + Video" extension asks for it via captureplus://split?side=left|right|off.
/// In full screen macOS hides the menu bar; Capture + also turns off Safari's
/// View › Always Show Toolbar in Full Screen (and turns it back on when leaving), so
/// the extension's fill-window video takes the whole half of the screen.
@MainActor
enum SafariSplitScreen {
    enum Side: String { case left, right, off }

    private static let safariID = "com.apple.Safari"
    private static let toolbarItem = ["View", "Always Show Toolbar in Full Screen"]
    /// What the option was when the split started (restored when it ends), and what it is
    /// now as far as Capture + knows (the menu's check mark lags right after a press).
    private static let toolbarOriginalKey = "safariVideo.toolbarOriginal"
    private static let toolbarShownKey = "safariVideo.toolbarShown"
    private static var lastToolbarPress = Date.distantPast

    static func handle(_ url: URL) {
        let side = URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "side" })?.value
        guard let side = side.flatMap(Side.init(rawValue:)) else { return }
        guard AXIsProcessTrusted() else {
            ScrollReverser.promptForPermission()   // standard "allow Accessibility" prompt
            return
        }
        guard let safari = NSRunningApplication.runningApplications(withBundleIdentifier: safariID).first else { return }
        let app = AXUIElementCreateApplication(safari.processIdentifier)
        limitWaits()

        // The shortcut (⌘⇧← / ⌘⇧→) is usually still held when this arrives, and macOS
        // plays window animations in slow motion while Shift is down. Wait for release.
        afterModifiersReleased {
            if side == .off { leave(app, safari: safari) } else { enter(app, safari: safari, side: side) }
        }
    }

    /// Capture + quit or restarted (an update) during a split: the split was left marked
    /// active with nothing watching it, so the next ⌘⇧← could do nothing. Watch it again if
    /// Safari is still in full screen; otherwise end it and put the toolbar setting back.
    static func resumeAfterLaunch() {
        let defaults = UserDefaults.standard
        guard defaults.bool(forKey: splitActiveKey) || defaults.object(forKey: toolbarOriginalKey) != nil else { return }
        guard AXIsProcessTrusted(), let safari = runningSafari() else {
            defaults.set(false, forKey: splitActiveKey)
            return
        }
        let app = AXUIElementCreateApplication(safari.processIdentifier)
        limitWaits()
        var value: CFTypeRef?
        if defaults.bool(forKey: splitActiveKey), let window = frontWindow(app),
           AXUIElementCopyAttributeValue(window, "AXFullScreen" as CFString, &value) == .success,
           (value as? Bool) == true {
            SplitDividerMenu.shared.start()
            watch(app)
        } else {
            defaults.set(false, forKey: splitActiveKey)
            restoreToolbar(app, reliable: false)
        }
    }

    /// Switching tabs while split: the video tab hides the toolbar, other tabs show it.
    /// Only while Capture + is watching a split: the extension can think a tab is still split
    /// after macOS ended it, and a tab switch then hid the toolbar in every full-screen window
    /// with nothing to bring it back (no search field, no new tab).
    static func handleToolbar(_ url: URL) {
        guard watcher != nil else { return }
        let hidden = URLComponents(url: url, resolvingAgainstBaseURL: false)?
            .queryItems?.first(where: { $0.name == "hidden" })?.value == "1"
        guard AXIsProcessTrusted(),
              let safari = NSRunningApplication.runningApplications(withBundleIdentifier: safariID).first else { return }
        let app = AXUIElementCreateApplication(safari.processIdentifier)
        limitWaits()
        afterModifiersReleased { setToolbarHidden(hidden, app) }
    }

    private static func enter(_ app: AXUIElement, safari: NSRunningApplication, side: Side) {
        whenFrontmost(safari) {
            let name = side == .left ? "Left of Screen" : "Right of Screen"
            guard let item = find(app, path: ["Window", "Full Screen Tile", name]),
                  AXUIElementPerformAction(item, kAXPressAction as CFString) == .success else {
                NSLog("Capture +: couldn't press Safari's Window › Full Screen Tile › \(name)")
                return
            }
            SplitDividerMenu.shared.start()
            watch(app)   // also hides the toolbar as soon as the window is full screen
        }
    }

    private static func leave(_ app: AXUIElement, safari: NSRunningApplication) {
        stopWatching()
        // Same rule on the way out: the toolbar toggle only lands while Safari is frontmost.
        whenFrontmost(safari) {
            restoreToolbar(app)   // while still full screen, where the check mark is reliable
            guard let window = frontWindow(app) else { return }
            // The window on the other half stays full screen on its own otherwise; bring
            // it back as well so both halves return to the desktop together.
            let partner = splitPartner(of: window)
            AXUIElementSetAttributeValue(window, "AXFullScreen" as CFString, kCFBooleanFalse)
            if let partner {
                AXUIElementSetAttributeValue(partner, "AXFullScreen" as CFString, kCFBooleanFalse)
            }
        }
    }

    /// Menu presses only apply to Safari's front window while Safari is the active app.
    /// From the shortcut it already is (no wait); otherwise activate it and give it a moment.
    private static func whenFrontmost(_ safari: NSRunningApplication, _ work: @escaping @MainActor () -> Void) {
        if safari.isActive { work(); return }
        safari.activate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { work() }
    }

    // MARK: - Noticing a split that macOS ended

    /// "safariVideo.splitActive" tells the extension (via its native handler) whether
    /// Capture + still has Safari split, so it can drop a split that macOS ended itself.
    private static let splitActiveKey = "safariVideo.splitActive"
    private static var watcher: Timer?

    /// macOS can end the split without Capture + (Esc in the window picker, the green
    /// button, ⌃⌘F). Check the split window ten times a second; once it is out of full
    /// screen, put the toolbar setting back and mark the split inactive.
    private static func watch(_ app: AXUIElement) {
        stopWatching(cleanUp: false)
        guard let window = frontWindow(app) else { return }
        UserDefaults.standard.set(true, forKey: splitActiveKey)
        var seenFull = false
        var ticks = 0, failures = 0
        var applied: AXUIElement?
        var partnerDone = false, busy = false
        var hiddenAt: Date?        // when the toolbar was hidden on the video window
        var verified = false       // that hide was confirmed by Safari's check mark
        let safari = runningSafari()
        watcher = Timer.scheduledTimer(withTimeInterval: 0.1, repeats: true) { _ in
            MainActor.assumeIsolated {
                ticks += 1
                var value: CFTypeRef?
                let result = AXUIElementCopyAttributeValue(window, "AXFullScreen" as CFString, &value)
                // A read can fail for a moment (Safari busy, waking from sleep): only a window
                // that's gone, or a second of failures in a row, ends the split.
                if result != .success && result != .invalidUIElement {
                    failures += 1
                    if failures < 10 { return }
                } else {
                    failures = 0
                }
                let full = result == .success && (value as? Bool) == true
                if full {
                    if !seenFull {
                        seenFull = true
                        rememberToolbar(app)
                    }
                    // Hide the toolbar while the video window is key (it still is during the
                    // macOS window picker). Check Safari's check mark once, a second later (the
                    // mark lags about that much), and press again if it didn't land. Only once:
                    // reading the menu every tick was costly, and it undid the toolbar shown on
                    // purpose (another tab in this window, or the divider menu).
                    if isFocused(window, app) {
                        if hiddenAt == nil {
                            if setToolbarHidden(true, app) { hiddenAt = Date(); verified = false }
                        } else if !verified, let at = hiddenAt, Date().timeIntervalSince(at) > 1.2 {
                            switch toolbarChecked(app) {
                            case true?: hiddenAt = nil   // didn't land: press again on the next tick
                            case false?: verified = true
                            case nil: break              // menu out of reach: look again next tick
                            }
                        }
                    }
                    // A Safari window picked for the other half: focus it (Safari leaves the focus
                    // on the video after the picker) and show its toolbar there, in one step; the
                    // video side keeps the hidden toolbar it got while it was key. Only if that
                    // hide never landed, hide it on the video first. Looked for every tick at
                    // first, then once a second (the other half may be another app, or empty).
                    if !partnerDone, ticks < 100 || ticks % 10 == 0,
                       let safari, let partner = splitPartner(of: window, in: safari) {
                        partnerDone = true
                        busy = true
                        if hiddenAt == nil {
                            showToolbar(on: partner, video: window, app) { busy = false; applied = partner }
                        } else {
                            focus(partner, app) {
                                setToolbarHidden(false, app)
                                busy = false
                                applied = partner
                            }
                        }
                    }
                    if !busy && hiddenAt != nil { followFocus(app, video: window, applied: &applied) }
                    return
                }
                // Gone (window closed), or out of full screen after having been in it, or
                // never got there within 5 s: the split is over.
                if result != .success || seenFull || ticks > 50 {
                    stopWatching()
                    restoreToolbar(app, reliable: false)   // out of full screen: trust what we know
                }
            }
        }
    }

    /// A toolbar change lands only in Safari's key window and other windows keep their look.
    /// The fix-up when the video side still shows its toolbar after you picked a window:
    /// focus the video, hide it there, then focus your window again (it keeps its toolbar).
    /// Each step waits only until the focus has actually moved (at most 0.3 s).
    private static func showToolbar(on partner: AXUIElement, video: AXUIElement, _ app: AXUIElement,
                                    done: @escaping @MainActor () -> Void) {
        focus(video, app) {
            setToolbarHidden(true, app)
            focus(partner, app) {
                setToolbarHidden(false, app)
                done()
            }
        }
    }

    private static func focus(_ window: AXUIElement, _ app: AXUIElement, waited: Double = 0,
                              then: @escaping @MainActor () -> Void) {
        if waited == 0 { AXUIElementSetAttributeValue(window, kAXMainAttribute as CFString, kCFBooleanTrue) }
        if isFocused(window, app) || waited >= 0.3 { then(); return }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.02) {
            focus(window, app, waited: waited + 0.02, then: then)
        }
    }

    /// Safari's real setting (its check mark), or nil when the menu can't be reached.
    private static func toolbarChecked(_ app: AXUIElement) -> Bool? {
        find(app, path: toolbarItem).map(isChecked)
    }

    /// The toolbar setting is Safari-wide, so it follows focus: clicking into another Safari
    /// window (usually the browsing window on the other half) shows the toolbar, clicking
    /// back into the video hides it. Acts only when focus moves, so tab switches inside the
    /// video window (handled by the extension) and the divider menu aren't overridden.
    private static func followFocus(_ app: AXUIElement, video: AXUIElement, applied: inout AXUIElement?) {
        guard NSWorkspace.shared.frontmostApplication?.bundleIdentifier == safariID else { return }
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value) == .success,
              let value else { return }
        let focused = value as! AXUIElement
        if let applied, CFEqual(applied, focused) { return }
        let isVideo = CFEqual(focused, video)
        // Remember the window only once the toolbar matches it, so a press that couldn't
        // land (menu unreachable mid-animation) is retried on the next tick.
        if applied == nil && isVideo { applied = focused; return }   // start: already hidden
        if setToolbarHidden(isVideo, app) { applied = focused }   // hidden on the video only
    }

    private static func isFocused(_ window: AXUIElement, _ app: AXUIElement) -> Bool {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXFocusedWindowAttribute as CFString, &value) == .success,
              let value else { return false }
        return CFEqual(value as! AXUIElement, window)
    }

    private static func stopWatching(cleanUp: Bool = true) {
        watcher?.invalidate()
        watcher = nil
        if cleanUp {
            SplitDividerMenu.shared.stop()
            UserDefaults.standard.set(false, forKey: splitActiveKey)
        }
    }

    /// The full-screen window sharing the screen with `window` in split view: same
    /// height and top, and touching its left or right edge (the divider sits between).
    private static func splitPartner(of window: AXUIElement, in only: NSRunningApplication? = nil) -> AXUIElement? {
        guard let mine = frame(window) else { return nil }
        let apps = only.map { [$0] } ?? NSWorkspace.shared.runningApplications.filter { $0.activationPolicy == .regular }
        for running in apps {
            let app = AXUIElementCreateApplication(running.processIdentifier)
            var value: CFTypeRef?
            guard AXUIElementCopyAttributeValue(app, kAXWindowsAttribute as CFString, &value) == .success else { continue }
            for other in value as? [AXUIElement] ?? [] where !CFEqual(other, window) {
                var full: CFTypeRef?
                guard AXUIElementCopyAttributeValue(other, "AXFullScreen" as CFString, &full) == .success,
                      (full as? Bool) == true, let theirs = frame(other) else { continue }
                let sameRow = abs(theirs.minY - mine.minY) < 2 && abs(theirs.height - mine.height) < 2
                let touching = abs(theirs.minX - mine.maxX) < 40 || abs(mine.minX - theirs.maxX) < 40
                if sameRow && touching { return other }
            }
        }
        return nil
    }

    private static func frame(_ window: AXUIElement) -> CGRect? {
        var pos: CFTypeRef?, size: CFTypeRef?
        guard AXUIElementCopyAttributeValue(window, kAXPositionAttribute as CFString, &pos) == .success,
              AXUIElementCopyAttributeValue(window, kAXSizeAttribute as CFString, &size) == .success else { return nil }
        var p = CGPoint.zero, s = CGSize.zero
        AXValueGetValue(pos as! AXValue, .cgPoint, &p)
        AXValueGetValue(size as! AXValue, .cgSize, &s)
        return CGRect(origin: p, size: s)
    }

    /// Turns View › Always Show Toolbar in Full Screen off (hidden) or on. Reads Safari's
    /// real setting (its check mark) rather than trusting a saved flag, which could drift,
    /// e.g. when Capture + quit mid-split. The mark is only trustworthy in full screen and
    /// lags about a second behind a press, so then the last known state is used instead.
    /// Returns false when the menu couldn't be reached (mid-animation), to retry later.
    @discardableResult
    private static func setToolbarHidden(_ hidden: Bool, _ app: AXUIElement, reliable: Bool = true) -> Bool {
        guard let item = find(app, path: toolbarItem) else { return false }
        let defaults = UserDefaults.standard
        let known = defaults.object(forKey: toolbarShownKey) as? Bool
        let recent = Date().timeIntervalSince(lastToolbarPress) < 1.5
        let shown = (recent || !reliable) ? (known ?? isChecked(item)) : isChecked(item)
        if shown == hidden {
            guard AXUIElementPerformAction(item, kAXPressAction as CFString) == .success else { return false }
            lastToolbarPress = Date()
        }
        defaults.set(!hidden, forKey: toolbarShownKey)
        return true
    }

    /// At the start of a split (in full screen, nothing pressed yet): note the user's setting.
    /// A setting still saved from a split whose restore never landed is kept: the toolbar is
    /// hidden now only because Capture + hid it.
    private static func rememberToolbar(_ app: AXUIElement) {
        guard let item = find(app, path: toolbarItem) else { return }
        let defaults = UserDefaults.standard
        if defaults.object(forKey: toolbarOriginalKey) == nil { defaults.set(isChecked(item), forKey: toolbarOriginalKey) }
        defaults.set(isChecked(item), forKey: toolbarShownKey)
    }

    /// At the end of a split: put the user's setting back. The menu can be out of reach while
    /// the window animates out of full screen, so keep trying for up to 3 s.
    private static func restoreToolbar(_ app: AXUIElement, reliable: Bool = true, tries: Int = 10) {
        let defaults = UserDefaults.standard
        guard let original = defaults.object(forKey: toolbarOriginalKey) as? Bool else { return }
        if setToolbarHidden(!original, app, reliable: reliable) {
            defaults.removeObject(forKey: toolbarOriginalKey)
        } else if tries > 1 {
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) {
                guard watcher == nil else { return }   // a new split started: it restores later
                restoreToolbar(app, reliable: false, tries: tries - 1)
            }
        }
    }

    // MARK: - Divider menu (SplitDividerMenu)

    static var toolbarHidden: Bool { (UserDefaults.standard.object(forKey: toolbarShownKey) as? Bool) == false }

    /// The extension's shortcut for an action ("crop", "mode", "splitLeft"…), as set in Settings.
    static func shortcut(_ action: String) -> String? {
        let saved = UserDefaults.standard.dictionary(forKey: "safariVideo.shortcuts") as? [String: String] ?? [:]
        return saved[action] ?? SafariVideoSettings.defaultShortcuts[action]
    }

    /// Presses an extension shortcut in Safari, so the extension does the work as if typed.
    @discardableResult
    static func sendShortcut(_ action: String) -> Bool {
        guard let combo = shortcut(action), !combo.isEmpty, let safari = runningSafari() else { return false }
        var parts = combo.split(separator: "+").map(String.init)
        let code = parts.removeLast()
        guard let key = WebShortcut.codes.first(where: { $0.value == code })?.key else { return false }
        var flags: CGEventFlags = []
        if parts.contains("ctrl") { flags.insert(.maskControl) }
        if parts.contains("alt") { flags.insert(.maskAlternate) }
        if parts.contains("shift") { flags.insert(.maskShift) }
        if parts.contains("meta") { flags.insert(.maskCommand) }
        safari.activate()
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.2) {
            let source = CGEventSource(stateID: .hidSystemState)
            for down in [true, false] {
                let event = CGEvent(keyboardEventSource: source, virtualKey: CGKeyCode(key), keyDown: down)
                event?.flags = flags
                event?.postToPid(safari.processIdentifier)
            }
        }
        return true
    }

    static func toggleToolbar() {
        guard AXIsProcessTrusted(), let safari = runningSafari() else { return }
        let app = AXUIElementCreateApplication(safari.processIdentifier)
        safari.activate()   // the toggle only lands while Safari is frontmost
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.25) { setToolbarHidden(!toolbarHidden, app) }
    }

    /// Exit via the extension's split shortcut, so it also switches the video fill off. If
    /// the page doesn't get the key (focus in the hidden address bar), leave directly.
    static func exitFromMenu() {
        guard AXIsProcessTrusted(), let safari = runningSafari() else { return }
        let app = AXUIElementCreateApplication(safari.processIdentifier)
        let sent = sendShortcut("splitLeft") || sendShortcut("splitRight")
        DispatchQueue.main.asyncAfter(deadline: .now() + (sent ? 1.5 : 0)) {
            var value: CFTypeRef?
            if let window = frontWindow(app),
               AXUIElementCopyAttributeValue(window, "AXFullScreen" as CFString, &value) == .success,
               (value as? Bool) == true {
                leave(app, safari: safari)
            }
        }
    }

    private static func runningSafari() -> NSRunningApplication? {
        NSRunningApplication.runningApplications(withBundleIdentifier: safariID).first
    }

    /// Runs `work` once ⇧⌃⌥⌘ are all up (checked every 30 ms, gives up after 2 s).
    private static func afterModifiersReleased(_ work: @escaping @MainActor () -> Void, waited: Double = 0) {
        let held: CGEventFlags = [.maskShift, .maskControl, .maskAlternate, .maskCommand]
        if CGEventSource.flagsState(.combinedSessionState).intersection(held).isEmpty || waited >= 2 {
            work()
            return
        }
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.03) {
            afterModifiersReleased(work, waited: waited + 0.03)
        }
    }

    // MARK: - Accessibility helpers

    /// These calls run on Capture +'s main thread. By default each waits up to 6 s for an
    /// unresponsive Safari, which froze Capture + (recording included); 1 s is plenty.
    private static var waitsLimited = false
    private static func limitWaits() {
        guard !waitsLimited else { return }
        waitsLimited = true
        AXUIElementSetMessagingTimeout(AXUIElementCreateSystemWide(), 1.0)
    }

    private static func frontWindow(_ app: AXUIElement) -> AXUIElement? {
        for attribute in [kAXMainWindowAttribute, kAXFocusedWindowAttribute] {
            var value: CFTypeRef?
            if AXUIElementCopyAttributeValue(app, attribute as CFString, &value) == .success, let value {
                return (value as! AXUIElement)
            }
        }
        return nil
    }

    private static func children(_ element: AXUIElement) -> [AXUIElement] {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, kAXChildrenAttribute as CFString, &value) == .success else { return [] }
        return value as? [AXUIElement] ?? []
    }

    private static func string(_ element: AXUIElement, _ attribute: String) -> String? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(element, attribute as CFString, &value) == .success else { return nil }
        return value as? String
    }

    /// A menu item shows a check mark when its mark character is set.
    private static func isChecked(_ item: AXUIElement) -> Bool {
        !(string(item, kAXMenuItemMarkCharAttribute) ?? "").isEmpty
    }

    /// Walks the menu bar by item titles (menu bar item › menu › item › submenu › item).
    private static func find(_ app: AXUIElement, path: [String]) -> AXUIElement? {
        var value: CFTypeRef?
        guard AXUIElementCopyAttributeValue(app, kAXMenuBarAttribute as CFString, &value) == .success,
              let menuBar = value else { return nil }
        var current = menuBar as! AXUIElement
        for name in path {
            // Menu bar items and menu items hold their items inside a single AXMenu child.
            let candidates = children(current).flatMap { child -> [AXUIElement] in
                string(child, kAXTitleAttribute) == nil ? children(child) : [child]
            }
            guard let next = candidates.first(where: { string($0, kAXTitleAttribute) == name }) else { return nil }
            current = next
        }
        return current
    }
}
