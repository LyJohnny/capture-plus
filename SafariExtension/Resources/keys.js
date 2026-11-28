// Keyboard shortcuts set in Capture +. Runs at document_start so this capture listener is
// registered before the page's own scripts: YouTube catches arrow keys (seek) in its own
// early listener and stops them, which used to swallow ⌘⇧← / ⌘⇧→ before content.js saw them.
(() => {
    if (window.__cpxvKeys) return;
    window.__cpxvKeys = true;

    // After Capture + is updated, Safari keeps the old copy of these scripts in tabs that were
    // already open, even across a reload, next to the new copy. The old copy can't reach the
    // extension any more but still caught the key and stopped it, so shortcuts did nothing.
    // So the newest copy on the page owns the keyboard, and the others stay out of the way.
    const root = document.documentElement;
    const OWNER = "data-cpxv-keys";
    const me = (() => {
        try { return browser.runtime.getManifest().version + "|" + Math.random().toString(36).slice(2); }
        catch { return null; }   // this copy has lost the extension: never handle keys
    })();
    const newer = (a, b) => {
        const x = a.split("|")[0].split(".").map(Number), y = b.split("|")[0].split(".").map(Number);
        for (let i = 0; i < Math.max(x.length, y.length); i++) {
            if ((x[i] || 0) !== (y[i] || 0)) return (x[i] || 0) > (y[i] || 0);
        }
        return false;   // same version: the first copy keeps it
    };
    const current = root.getAttribute(OWNER);
    if (me && (!current || newer(me, current))) root.setAttribute(OWNER, me);
    // Same version already stamped: after a rebuild that copy may be one that lost the
    // extension. Take over once this copy shows it can still reach the extension.
    else if (me && current !== me && !newer(current, me)) {
        try {
            browser.runtime.sendMessage({ type: "refresh-settings" }).then((r) => {
                if (r && r.ok && root.getAttribute(OWNER) === current) root.setAttribute(OWNER, me);
            }, () => { });
        } catch { }
    }
    const mine = () => me !== null && root.getAttribute(OWNER) === me;
    window.__cpxvMe = me;   // content.js (same copy) checks ownership with it too

    let shortcuts = cpxvMerge().shortcuts;
    const load = (s) => { shortcuts = cpxvMerge(s.settings).shortcuts; };
    browser.storage.local.get("settings").then(load).catch(() => { });
    browser.storage.onChanged.addListener((changes, area) => {
        if (area === "local" && changes.settings) load({ settings: changes.settings.newValue });
    });

    // Shown by content.js in this same copy, which doesn't need the extension for it.
    const note = (text) => document.dispatchEvent(new CustomEvent("cpxv-toast", { detail: text }));

    // If this copy can't reach the extension (no answer, or an error), reload the page so the
    // current copy loads, and run the shortcut again once it has. Only once per shortcut: if
    // it still fails after the reload, say how to fix it instead of reloading again.
    const RETRY = "cpxvRetry";
    function run(action) {
        let settled = false;
        const failed = () => {
            if (settled) return;
            settled = true;
            recover(action);
        };
        const timer = setTimeout(failed, 3000);
        let reply;
        const top = window === window.top;
        try { reply = browser.runtime.sendMessage({ type: "shortcut", action, top }); }
        catch { clearTimeout(timer); return failed(); }
        reply.then((r) => {
            clearTimeout(timer);
            if (settled) return;   // too late: the page is already reloading to retry
            if (!r || !r.ok) return failed();
            settled = true;
            try { sessionStorage.removeItem(RETRY); } catch { }
            // Fill, split, crop and Zoom/Stretch are done by content.js in this same copy.
            if ((top && ["fill", "splitLeft", "splitRight"].includes(action)) || ["crop", "mode"].includes(action)) {
                document.dispatchEvent(new CustomEvent("cpxv-action", { detail: action }));
            }
        }, () => { clearTimeout(timer); failed(); });
    }
    function recover(action) {
        if (window !== window.top) return;
        let again = false;
        try { again = sessionStorage.getItem(RETRY) === action; } catch { }
        try { sessionStorage.removeItem(RETRY); } catch { }
        if (again) {
            note("Capture + isn't responding · quit and reopen Safari (⌘Q)");
            return;
        }
        try { sessionStorage.setItem(RETRY, action); } catch { }
        note("Capture + was updated · reloading this page…");
        setTimeout(() => location.reload(), 700);
    }
    // After that reload: run the shortcut once the page (and its video) has loaded.
    let pending = null;
    try { pending = window === window.top ? sessionStorage.getItem(RETRY) : null; } catch { }
    if (pending && mine()) {
        const go = () => setTimeout(() => run(pending), 800);
        if (document.readyState === "complete") go(); else addEventListener("load", go, { once: true });
    }

    window.addEventListener("keydown", (e) => {
        if (!mine()) return;
        // Esc leaves the fill window (and split full screen), unless a video is in
        // real full screen, where Esc belongs to Safari.
        if (e.key === "Escape" && root.classList.contains("cpxv-fill")
            && !(document.fullscreenElement || document.webkitFullscreenElement)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            // content.js drops the fill on this event even when this script has lost its
            // link to the extension (after an update), so Esc always restores the page.
            document.dispatchEvent(new CustomEvent("cpxv-esc"));
            browser.runtime.sendMessage({ type: "fill-off" }).catch(() => { });
            return;
        }
        const t = e.target;
        const typing = t && (t.isContentEditable || /^(INPUT|TEXTAREA|SELECT)$/.test(t.tagName));
        // Option + / Option −: zoom the cropped video 3% per press (held keys repeat).
        // content.js marks the event when it used it (only while cropping); otherwise the
        // key goes to the page.
        if (e.altKey && !e.metaKey && !e.ctrlKey && !typing) {
            const dir = /^(Equal|NumpadAdd)$/.test(e.code) ? 1 : /^(Minus|NumpadSubtract)$/.test(e.code) ? -1 : 0;
            if (dir && !document.dispatchEvent(new CustomEvent("cpxv-zoom-step", { detail: dir, cancelable: true }))) {
                e.preventDefault();
                e.stopImmediatePropagation();
                return;
            }
        }
        if (e.repeat || ["Shift", "Control", "Alt", "Meta"].includes(e.key)) return;
        const combo = cpxvComboFromEvent(e);
        const action = Object.keys(shortcuts).find((a) => shortcuts[a] === combo);
        if (!action) return;
        // In text fields leave plain/⇧/⌥ keys and every arrow combo (⌘⇧← selects text) alone.
        if (typing && (!e.metaKey && !e.ctrlKey || e.code.startsWith("Arrow"))) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        // Crop is done entirely in the page (per tab), so it doesn't wait on the extension.
        if (action === "crop") document.dispatchEvent(new CustomEvent("cpxv-action", { detail: action }));
        else run(action);
    }, true);
})();
