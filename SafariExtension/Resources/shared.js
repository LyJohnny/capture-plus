// Capture + Video: settings shared by the background, content script and popup.
// The real values live in Capture +'s Settings (Safari Video section); these are the
// defaults until the extension has read them. Shortcut format: modifiers in the order
// ctrl, alt, shift, meta, then the key's KeyboardEvent.code, joined with "+".
var CPXV_DEFAULTS = {   // var, not const: content scripts may load this file twice in one page world
    mode: "zoom",          // crop mode: "zoom" keeps proportions, "stretch" distorts to fill
    toasts: true,          // on-page notifications
    color: 4,              // notification color, index into CPXV_COLORS
    shortcuts: {
        crop: "meta+KeyU",
        mode: "shift+meta+KeyU",
        fill: "ctrl+shift+KeyF",   // not ⌃⌥F: Magnet uses it
        snapLeft: "ctrl+alt+ArrowLeft",
        snapRight: "ctrl+alt+ArrowRight",
        splitLeft: "shift+meta+ArrowLeft",   // pairs with Magnet's ⌘← / ⌘→ window snapping
        splitRight: "shift+meta+ArrowRight"
    }
};

var CPXV_COLORS = ["#f07c1f", "#e8484b", "#c43fd6", "#8f4cec", "#0a84ff", "#1f9c4a", "#6b7487"];

var CPXV_KEY_LABELS = {
    ArrowLeft: "←", ArrowRight: "→", ArrowUp: "↑", ArrowDown: "↓", Space: "Space", Enter: "↩",
    Tab: "⇥", Backspace: "⌫", Delete: "⌦", Escape: "⎋", Minus: "-", Equal: "=", BracketLeft: "[",
    BracketRight: "]", Backslash: "\\", Semicolon: ";", Quote: "'", Comma: ",", Period: ".",
    Slash: "/", Backquote: "`"
};

// "shift+meta+KeyU" -> "⇧⌘U"
function cpxvShortcutLabel(combo) {
    if (!combo) return "—";
    const parts = combo.split("+");
    const code = parts.pop();
    const mods = { ctrl: "⌃", alt: "⌥", shift: "⇧", meta: "⌘" };
    const key = CPXV_KEY_LABELS[code] || code.replace(/^Key|^Digit/, "");
    return ["ctrl", "alt", "shift", "meta"].filter((m) => parts.includes(m)).map((m) => mods[m]).join("") + key;
}

// The same format from a keyboard event.
function cpxvComboFromEvent(e) {
    const mods = [];
    if (e.ctrlKey) mods.push("ctrl");
    if (e.altKey) mods.push("alt");
    if (e.shiftKey) mods.push("shift");
    if (e.metaKey) mods.push("meta");
    return [...mods, e.code].join("+");
}

function cpxvMerge(stored) {
    const s = stored || {};
    return { ...CPXV_DEFAULTS, ...s, shortcuts: { ...CPXV_DEFAULTS.shortcuts, ...(s.shortcuts || {}) } };
}
