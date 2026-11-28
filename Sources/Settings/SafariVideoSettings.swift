import AppKit
import ApplicationServices
import SafariServices
import SwiftUI

/// Settings for the "Capture + Video" Safari extension. Stored in Capture +'s own
/// preferences as `safariVideo.*`; the extension reads (and, for the popup's toggles,
/// writes) the same keys through its native handler. Shortcut format matches the
/// extension: modifiers (ctrl, alt, shift, meta) then the key's web `KeyboardEvent.code`,
/// joined by "+", e.g. "shift+meta+KeyU".
@MainActor
final class SafariVideoSettings: ObservableObject {
    static let extensionID = "com.joh.captureplus.SafariExtension"

    enum Action: String, CaseIterable, Identifiable {
        case crop, mode, splitLeft, splitRight, fill, snapLeft, snapRight
        var id: String { rawValue }
        var title: String {
            switch self {
            case .crop: return "Crop black bars on/off"
            case .mode: return "Switch Zoom/Stretch mode"
            case .fill: return "Fill window with video"
            case .snapLeft: return "Snap window left"
            case .snapRight: return "Snap window right"
            case .splitLeft: return "Full screen on left half"
            case .splitRight: return "Full screen on right half"
            }
        }
    }

    /// Same defaults as the extension's shared.js (crop keys match Ultrawidey's).
    static let defaultShortcuts: [String: String] = [
        "crop": "meta+KeyU",
        "mode": "shift+meta+KeyU",
        "fill": "ctrl+shift+KeyF",   // not ⌃⌥F: Magnet uses it
        "snapLeft": "ctrl+alt+ArrowLeft",
        "snapRight": "ctrl+alt+ArrowRight",
        "splitLeft": "shift+meta+ArrowLeft",   // pairs with Magnet's ⌘← / ⌘→
        "splitRight": "shift+meta+ArrowRight"
    ]

    /// Notification colors, in the extension's order (shared.js CPXV_COLORS).
    static let colors: [(name: String, hex: UInt32)] = [
        ("Orange", 0xF07C1F), ("Red", 0xE8484B), ("Pink", 0xC43FD6), ("Purple", 0x8F4CEC),
        ("Blue", 0x0A84FF), ("Green", 0x1F9C4A), ("Gray", 0x6B7487)
    ]

    private enum Key {
        static let mode = "safariVideo.mode"
        static let toasts = "safariVideo.toasts"
        static let color = "safariVideo.color"
        static let shortcuts = "safariVideo.shortcuts"
        static let lastSeen = "safariVideo.lastSeen"
    }

    private let defaults = UserDefaults.standard

    @Published var stretch = false { didSet { defaults.set(stretch ? "stretch" : "zoom", forKey: Key.mode) } }
    @Published var toasts = true { didSet { defaults.set(toasts, forKey: Key.toasts) } }
    @Published var color = 4 { didSet { defaults.set(color, forKey: Key.color) } }
    @Published private(set) var shortcuts = defaultShortcuts
    @Published private(set) var extensionEnabled: Bool?
    @Published private(set) var lastSeen: Date?
    /// "Full screen on one side" presses Safari's menu through Accessibility.
    @Published private(set) var accessibilityOK = AXIsProcessTrusted()

    /// Re-read everything: the extension's popup may have changed mode or notifications.
    func reload() {
        stretch = defaults.string(forKey: Key.mode) == "stretch"
        toasts = defaults.object(forKey: Key.toasts) as? Bool ?? true
        color = defaults.object(forKey: Key.color) as? Int ?? 4
        let saved = defaults.dictionary(forKey: Key.shortcuts) as? [String: String] ?? [:]
        shortcuts = Self.defaultShortcuts.merging(saved) { _, new in new }
        let seen = defaults.double(forKey: Key.lastSeen)
        lastSeen = seen > 0 ? Date(timeIntervalSince1970: seen) : nil
        accessibilityOK = AXIsProcessTrusted()
        SFSafariExtensionManager.getStateOfSafariExtension(withIdentifier: Self.extensionID) { state, _ in
            let enabled = state?.isEnabled
            Task { @MainActor in self.extensionEnabled = enabled }
        }
    }

    func shortcut(for action: Action) -> String { shortcuts[action.rawValue] ?? "" }

    /// Returns the action already using `combo`, if any (the change is then not made).
    @discardableResult
    func setShortcut(_ combo: String, for action: Action) -> Action? {
        if !combo.isEmpty, let other = Action.allCases.first(where: { $0 != action && shortcut(for: $0) == combo }) {
            return other
        }
        shortcuts[action.rawValue] = combo
        defaults.set(shortcuts, forKey: Key.shortcuts)
        return nil
    }

    func restoreDefaults() {
        shortcuts = Self.defaultShortcuts
        defaults.set(shortcuts, forKey: Key.shortcuts)
        stretch = false
        toasts = true
        color = 4
    }

    func openSafariSettings() {
        SFSafariApplication.showPreferencesForExtension(withIdentifier: Self.extensionID) { _ in }
    }
}

// MARK: - Shortcut format

enum WebShortcut {
    /// macOS virtual key code -> web KeyboardEvent.code.
    static let codes: [UInt16: String] = {
        var map: [UInt16: String] = [
            0: "KeyA", 1: "KeyS", 2: "KeyD", 3: "KeyF", 4: "KeyH", 5: "KeyG", 6: "KeyZ", 7: "KeyX",
            8: "KeyC", 9: "KeyV", 11: "KeyB", 12: "KeyQ", 13: "KeyW", 14: "KeyE", 15: "KeyR",
            16: "KeyY", 17: "KeyT", 31: "KeyO", 32: "KeyU", 34: "KeyI", 35: "KeyP", 37: "KeyL",
            38: "KeyJ", 40: "KeyK", 45: "KeyN", 46: "KeyM",
            18: "Digit1", 19: "Digit2", 20: "Digit3", 21: "Digit4", 22: "Digit6", 23: "Digit5",
            25: "Digit9", 26: "Digit7", 28: "Digit8", 29: "Digit0",
            24: "Equal", 27: "Minus", 30: "BracketRight", 33: "BracketLeft", 39: "Quote",
            41: "Semicolon", 42: "Backslash", 43: "Comma", 44: "Slash", 47: "Period", 50: "Backquote",
            36: "Enter", 48: "Tab", 49: "Space", 51: "Backspace", 117: "Delete",
            115: "Home", 119: "End", 116: "PageUp", 121: "PageDown",
            123: "ArrowLeft", 124: "ArrowRight", 125: "ArrowDown", 126: "ArrowUp"
        ]
        let fKeys: [UInt16] = [122, 120, 99, 118, 96, 97, 98, 100, 101, 109, 103, 111]
        for (i, code) in fKeys.enumerated() { map[code] = "F\(i + 1)" }
        return map
    }()

    /// The combo for a key press, or nil if it can't be a shortcut (unknown key, or a
    /// plain/Shift-only key that would type text in the page).
    static func combo(from event: NSEvent) -> String? {
        guard let code = codes[event.keyCode] else { return nil }
        let flags = event.modifierFlags
        let isFKey = code.hasPrefix("F") && code.count <= 3
        guard isFKey || flags.contains(.command) || flags.contains(.control) || flags.contains(.option) else { return nil }
        var parts: [String] = []
        if flags.contains(.control) { parts.append("ctrl") }
        if flags.contains(.option) { parts.append("alt") }
        if flags.contains(.shift) { parts.append("shift") }
        if flags.contains(.command) { parts.append("meta") }
        return (parts + [code]).joined(separator: "+")
    }

    /// "shift+meta+KeyU" -> "⇧⌘U"
    static func label(_ combo: String) -> String {
        guard !combo.isEmpty else { return "" }
        var parts = combo.split(separator: "+").map(String.init)
        let code = parts.removeLast()
        let symbols = [("ctrl", "⌃"), ("alt", "⌥"), ("shift", "⇧"), ("meta", "⌘")]
        let mods = symbols.filter { parts.contains($0.0) }.map(\.1).joined()
        let names = ["ArrowLeft": "←", "ArrowRight": "→", "ArrowUp": "↑", "ArrowDown": "↓", "Space": "Space",
                     "Enter": "↩", "Tab": "⇥", "Backspace": "⌫", "Delete": "⌦", "Minus": "-", "Equal": "=",
                     "BracketLeft": "[", "BracketRight": "]", "Backslash": "\\", "Semicolon": ";", "Quote": "'",
                     "Comma": ",", "Period": ".", "Slash": "/", "Backquote": "`", "Home": "↖", "End": "↘",
                     "PageUp": "⇞", "PageDown": "⇟"]
        let key = names[code] ?? code.replacingOccurrences(of: "Key", with: "").replacingOccurrences(of: "Digit", with: "")
        return mods + key
    }
}

// MARK: - Settings section

struct SafariVideoSection: View {
    @StateObject private var model = SafariVideoSettings()
    @State private var conflict: String?

    var body: some View {
        Section("Safari Video Extension") {
            HStack {
                statusLabel
                Spacer()
                Button("Open Safari Settings…", action: model.openSafariSettings)
            }

            if !model.accessibilityOK {
                HStack {
                    Label("“Full screen on one side” needs Accessibility permission for Capture +.",
                          systemImage: "exclamationmark.triangle.fill")
                        .font(.caption)
                        .foregroundStyle(.orange)
                        .fixedSize(horizontal: false, vertical: true)
                    Spacer()
                    Button("Grant…") { ScrollReverser.promptForPermission() }
                }
            }

            Picker("Crop mode", selection: $model.stretch) {
                Text("Zoom").tag(false)
                Text("Stretch").tag(true)
            }
            .pickerStyle(.segmented)
            Text("Zoom keeps the picture's proportions and trims the edges. Stretch fills the player by distorting it.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)

            Toggle("Show notifications on the page", isOn: $model.toasts)

            HStack {
                Text("Notification color")
                Spacer()
                ForEach(SafariVideoSettings.colors.indices, id: \.self) { i in
                    ColorDot(hex: SafariVideoSettings.colors[i].hex,
                             name: SafariVideoSettings.colors[i].name,
                             selected: model.color == i) { model.color = i }
                }
            }
            .disabled(!model.toasts)
        }

        Section("Safari Video Shortcuts") {
            Text("Click a shortcut, then press the keys. Esc cancels, Delete removes it. "
               + "These work while a web page has focus.")
                .font(.caption)
                .foregroundStyle(.secondary)
                .fixedSize(horizontal: false, vertical: true)
            ForEach(SafariVideoSettings.Action.allCases) { action in
                HStack {
                    Text(action.title)
                    Spacer()
                    WebShortcutRecorder(combo: model.shortcut(for: action)) { combo in
                        if let other = model.setShortcut(combo, for: action) {
                            conflict = "\(WebShortcut.label(combo)) is already used for “\(other.title)”."
                        } else {
                            conflict = nil
                        }
                    }
                }
            }
            if let conflict {
                Label(conflict, systemImage: "exclamationmark.triangle.fill")
                    .font(.caption)
                    .foregroundStyle(.orange)
            }
            fixedRow("Open the extension menu", keys: "⌃U",
                     note: "Change in Safari Settings › Extensions › Capture + Video.")
            fixedRow("Adjust zoom while cropping", keys: "⌥ Scroll", note: nil)
            HStack {
                Spacer()
                Button("Restore Defaults") {
                    model.restoreDefaults()
                    conflict = nil
                }
            }
        }
        .onAppear(perform: model.reload)
        .onReceive(NotificationCenter.default.publisher(for: NSApplication.didBecomeActiveNotification)) { _ in
            model.reload()
        }
    }

    @ViewBuilder private var statusLabel: some View {
        VStack(alignment: .leading, spacing: 2) {
            switch model.extensionEnabled {
            case true?:
                Label("On in Safari", systemImage: "checkmark.circle.fill").foregroundStyle(.green)
            case false?:
                Label("Off in Safari", systemImage: "exclamationmark.circle.fill").foregroundStyle(.orange)
            case nil:
                Label("Checking Safari…", systemImage: "circle.dotted").foregroundStyle(.secondary)
            }
            Text(lastSeenText)
                .font(.caption)
                .foregroundStyle(.secondary)
        }
    }

    private var lastSeenText: String {
        guard let lastSeen = model.lastSeen else { return "Hasn't connected yet. Open a web page in Safari." }
        let f = RelativeDateTimeFormatter()
        f.unitsStyle = .full
        return "Last read these settings \(f.localizedString(for: lastSeen, relativeTo: Date()))."
    }

    private func fixedRow(_ title: String, keys: String, note: String?) -> some View {
        HStack(alignment: .firstTextBaseline) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                if let note {
                    Text(note).font(.caption).foregroundStyle(.secondary)
                }
            }
            Spacer()
            Text(keys)
                .font(.system(.body, design: .rounded).weight(.medium))
                .foregroundStyle(.secondary)
                .padding(.horizontal, 8)
        }
    }
}

private struct ColorDot: View {
    let hex: UInt32
    let name: String
    let selected: Bool
    let action: () -> Void

    var body: some View {
        Button(action: action) {
            Circle()
                .fill(Color(red: Double(hex >> 16 & 0xFF) / 255,
                            green: Double(hex >> 8 & 0xFF) / 255,
                            blue: Double(hex & 0xFF) / 255))
                .frame(width: 16, height: 16)
                .overlay(Circle().strokeBorder(.white, lineWidth: selected ? 2 : 0))
                .overlay(Circle().strokeBorder(Color.primary.opacity(selected ? 0.6 : 0), lineWidth: 1).padding(-2))
                .padding(2)
        }
        .buttonStyle(.plain)
        .help(name)
        .accessibilityLabel(name)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

/// Click, then press a key combination. Records web shortcuts for the Safari extension
/// (it does not register a system-wide hotkey).
struct WebShortcutRecorder: View {
    let combo: String
    let onChange: (String) -> Void
    @State private var recording = false
    @State private var monitor: Any?

    var body: some View {
        Button(action: toggle) {
            Text(recording ? "Press keys…" : (combo.isEmpty ? "Record Shortcut" : WebShortcut.label(combo)))
                .frame(minWidth: 110)
                .foregroundStyle(recording || combo.isEmpty ? .secondary : .primary)
        }
        .onDisappear(perform: stop)
    }

    private func toggle() { recording ? stop() : start() }

    private func start() {
        recording = true
        monitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { event in
            let plain = event.modifierFlags.intersection([.command, .control, .option, .shift]).isEmpty
            if plain && event.keyCode == 53 {                       // Esc: cancel
                stop()
            } else if plain && (event.keyCode == 51 || event.keyCode == 117) {   // Delete: remove
                onChange("")
                stop()
            } else if let combo = WebShortcut.combo(from: event) {
                onChange(combo)
                stop()
            } else {
                NSSound.beep()                                       // needs ⌘, ⌃ or ⌥
            }
            return nil
        }
    }

    private func stop() {
        recording = false
        if let monitor { NSEvent.removeMonitor(monitor) }
        monitor = nil
    }
}
