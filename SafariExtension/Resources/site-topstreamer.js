// topstreamer.site only: keep the stream playing and keep its pop-ups away.
//
// The site reloads the page whenever its stream stalls, and on purpose never presses play
// afterwards. It also opens ad tabs (window.open to topstreams.info, plus the llvpn.com
// pop-under network) and shows a "1 Ad remaining" dialog over the player.
(() => {
    // Loaded with the other page scripts on every site (see the manifest note in NOTES.md),
    // so it does nothing outside topstreamer's top frame.
    const site = /(^|\.)topstreamer\.site$/.test(location.hostname);
    if (!site || window !== window.top || window.__cpxvTopstreamer) return;
    window.__cpxvTopstreamer = true;

    // ---------- 1. Pop-ups: block them in the page itself ----------
    // A content script can't replace the page's own window.open, so this small guard is
    // added to the page. It runs at document_start, before any of the site's scripts.
    const guard = `(() => {
        const ad = /(^|\\.)(llvpn\\.com)$/i;
        const isAd = (u) => { try { return ad.test(new URL(u, location.href).hostname); } catch { return false; } };
        // Every window.open here is an ad tab. Hand back a dummy so the caller's .focus() works.
        window.open = () => ({ focus() {}, close() {}, closed: true });
        // The pop-under network is added as <script src=...>: drop it before it loads.
        const src = Object.getOwnPropertyDescriptor(HTMLScriptElement.prototype, "src");
        Object.defineProperty(HTMLScriptElement.prototype, "src", {
            ...src, set(v) { if (!isAd(v)) src.set.call(this, v); }
        });
        const setAttr = Element.prototype.setAttribute;
        Element.prototype.setAttribute = function (name, value) {
            if (this instanceof HTMLScriptElement && String(name).toLowerCase() === "src" && isAd(value)) return;
            return setAttr.call(this, name, value);
        };
    })();`;
    const s = document.createElement("script");
    s.textContent = guard;
    document.documentElement.appendChild(s);
    s.remove();

    // ---------- 2. The "1 Ad remaining" dialog ----------
    // Closing it sets the site's own "noads" cookie, so set that up front, and close the
    // dialog the normal way (its close button) if it shows up anyway.
    document.cookie = "noads=yes; path=/; max-age=" + 60 * 60 * 24 * 15;
    new MutationObserver(() => {
        const close = document.querySelector(".ui-dialog .ui-dialog-titlebar-close");
        if (close && close.offsetParent) close.click();
    }).observe(document.documentElement, { childList: true, subtree: true });

    // ---------- 3. Press play again after the site reloads or stalls ----------
    // Only when the viewer didn't pause it themselves: a pause right after a click on the
    // player or a key press. Clicks elsewhere (the stream picker) don't count. Their pause
    // is remembered for this tab and page, so the site's timed reload doesn't undo it.
    const pausedKey = "cpxvUserPaused:" + location.pathname;
    const remember = (on) => { try { on ? sessionStorage.setItem(pausedKey, "1") : sessionStorage.removeItem(pausedKey); } catch { } };
    let lastInput = 0, warned = false;
    let userPaused = (() => { try { return sessionStorage.getItem(pausedKey) === "1"; } catch { return false; } })();
    const noteInput = () => { lastInput = Date.now(); };
    addEventListener("pointerdown", (e) => {
        if (e.target.closest && e.target.closest("#playerContainer, video")) noteInput();
    }, true);
    addEventListener("keydown", (e) => {
        if (!e.target.closest || !e.target.closest("input, textarea, [contenteditable]")) noteInput();
    }, true);
    document.addEventListener("pause", (e) => {
        if (e.target.tagName !== "VIDEO" || Date.now() - lastInput >= 1500) return;
        userPaused = true;
        remember(true);
    }, true);
    document.addEventListener("play", (e) => {
        if (e.target.tagName !== "VIDEO") return;
        userPaused = false;   // playing again (the viewer pressed play): back to auto-resume
        remember(false);
    }, true);

    function resume() {
        const v = document.querySelector("video#video") || document.querySelector("video");
        if (!v || !v.paused || v.ended || userPaused || v.readyState < 1) return;   // the site sits at 0:00 with no data until play is pressed
        v.play().catch((err) => {
            if (err.name !== "NotAllowedError") return;
            // Safari only lets a site start video with sound if Auto-Play is allowed for it.
            // Silent playback is always allowed, so fall back to that and say how to fix it.
            v.muted = true;
            v.play().catch(() => { });
            if (warned) return;
            warned = true;
            browser.runtime.sendMessage({
                type: "toast",
                text: "Resumed muted · for sound: Safari › Settings for This Website › Auto-Play › Allow All"
            }).catch(() => { });
        });
    }
    // The site also rebuilds its player in place when the stream stalls, which leaves the
    // video paused: resume as soon as the new stream has loaded, not only on the timer.
    document.addEventListener("loadedmetadata", resume, true);   // media events don't bubble; capture does
    document.addEventListener("canplay", resume, true);
    setInterval(resume, 3000);
})();
