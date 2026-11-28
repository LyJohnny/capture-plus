// Capture + Video: content script (runs in every frame, after shared.js).
//
// Fill window: the page's video player is pinned over the whole browser viewport and
// everything else on the page is hidden, so the Safari window itself becomes the player
// and can be snapped anywhere. Unlike real fullscreen it never takes over the display.
//
// Crop: the video is stretched to its player box with object-fit, which pushes
// letterbox/pillarbox bars outside the visible area. Zoom mode keeps proportions
// (drawn at its own shape, scaled to fill); Stretch mode distorts to fill (object-fit: fill). Option + scroll
// and Option + / Option − (3% steps) zoom between the video's original size and twice the
// fill, and Option + drag moves the zoomed picture.
//
// Keyboard shortcuts live in keys.js (loaded first, so pages like YouTube can't swallow them).
(() => {
    if (window.__cpxvLoaded) return;
    window.__cpxvLoaded = true;

    const IS_TOP = window === window.top;
    const C = {
        root: "cpxv-fill",       // <html> while a player fills the window
        player: "cpxv-player",   // the pinned player (or the iframe that holds it)
        anc: "cpxv-anc",         // ancestors of the player: containing-block traps removed
        inner: "cpxv-inner",     // elements between player and video: stretched to 100%
        video: "cpxv-video",     // the video while filling
        crop: "cpxv-crop",       // the video while cropping (zoom mode)
        stretch: "cpxv-stretch", // the video while cropping (stretch mode)
        cinner: "cpxv-cinner"    // elements between player and video while cropping
    };

    // Sites whose player box we know exactly; anything else uses the heuristic in findPlayer.
    const KNOWN_PLAYERS = ["#movie_player", ".html5-video-player", ".vjs-tech-wrapper", ".video-js", ".jwplayer", ".plyr"];

    // Several copies of these scripts can run on one page after an update (see keys.js). DOM
    // events reach all of them, so only the copy that owns the keyboard acts on input.
    const mine = () => !!window.__cpxvMe && document.documentElement.getAttribute("data-cpxv-keys") === window.__cpxvMe;

    let settings = cpxvMerge();
    let fill = null;   // { player, video, marked: [el, cls][] }
    let crop = null;   // { video, marked: [el, cls][] }
    // Crop is per tab and off until turned on (it used to be one setting for every video
    // everywhere). Kept in sessionStorage, so it survives the page reloading itself.
    const CROP_KEY = "cpxvCrop";
    let cropWanted = (() => { try { return sessionStorage.getItem(CROP_KEY) === "1"; } catch { return false; } })();
    let zoom = 1;

    // ---------- styles ----------
    const CSS = `
html.${C.root}, html.${C.root} body { overflow: hidden !important; background: #000 !important; }
html.${C.root} body *:not(.${C.player}):not(.${C.player} *) { visibility: hidden !important; }
.${C.anc} {
  transform: none !important; translate: none !important; scale: none !important; rotate: none !important;
  filter: none !important; backdrop-filter: none !important; -webkit-backdrop-filter: none !important;
  perspective: none !important; contain: none !important; will-change: auto !important;
  clip-path: none !important; mask: none !important; -webkit-mask: none !important;
  content-visibility: visible !important; animation: none !important;
}
.${C.player} {
  position: fixed !important; inset: 0 !important; left: 0 !important; top: 0 !important;
  width: 100vw !important; height: 100vh !important; min-width: 0 !important; min-height: 0 !important;
  max-width: none !important; max-height: none !important; aspect-ratio: auto !important;
  margin: 0 !important; padding: 0 !important; border: 0 !important; border-radius: 0 !important;
  transform: none !important; z-index: 2147483646 !important; background: #000 !important;
  visibility: visible !important;
}
.${C.inner}, .${C.cinner} {
  width: 100% !important; height: 100% !important; max-width: none !important; max-height: none !important;
}
video.${C.video}, video.${C.crop}, video.${C.stretch} {
  left: 0 !important; top: 0 !important; width: 100% !important; height: 100% !important;
  max-width: none !important; max-height: none !important;
}
video.${C.video} { object-fit: contain !important; }
video.${C.crop}, video.${C.stretch} {
  scale: var(--cpxv-zoom, 1) !important; translate: var(--cpxv-x, 0px) var(--cpxv-y, 0px) !important;
}
video.${C.crop} { object-fit: contain !important; }
video.${C.stretch} { object-fit: fill !important; }
#cpxv-toast {
  position: fixed !important; top: 16px; right: 16px; z-index: 2147483647 !important;
  max-width: 320px; padding: 10px 16px; border-radius: 10px; color: #fff;
  font: 500 13px/1.4 -apple-system, BlinkMacSystemFont, sans-serif; pointer-events: none;
  box-shadow: 0 10px 40px rgba(0, 0, 0, 0.25); opacity: 0; transition: opacity 0.3s ease, background 0.3s ease;
  visibility: visible !important; -webkit-backdrop-filter: blur(12px); backdrop-filter: blur(12px);
}`;

    function ensureStyle() {
        if (document.getElementById("cpxv-style")) return;
        const s = document.createElement("style");
        s.id = "cpxv-style";
        s.textContent = CSS;
        (document.head || document.documentElement).appendChild(s);
    }

    // ---------- toast (top right, in the notification color picked in Capture +) ----------
    let toastTimer = null;
    function toast(text, ms = 2200, always = false) {
        if (!settings.toasts && !always) return;
        if (!IS_TOP && !(document.fullscreenElement || document.webkitFullscreenElement)) {
            browser.runtime.sendMessage({ type: "toast", text }).catch(() => { });
            return;
        }
        ensureStyle();
        const host = document.fullscreenElement || document.webkitFullscreenElement;
        const parent = host && host.tagName !== "VIDEO" ? host : document.documentElement;
        let t = document.getElementById("cpxv-toast");
        if (t && t.parentNode !== parent) { t.remove(); t = null; }
        if (!t) {
            t = document.createElement("div");
            t.id = "cpxv-toast";
            t.setAttribute("role", "status");
            parent.appendChild(t);
        }
        t.textContent = text;
        t.style.background = (CPXV_COLORS[settings.color] || CPXV_COLORS[4]) + "d9";
        requestAnimationFrame(() => { t.style.opacity = "1"; });
        clearTimeout(toastTimer);
        toastTimer = setTimeout(() => { t.style.opacity = "0"; }, ms);
    }

    // ---------- finding the video and its player ----------
    const parentOf = (el) => el.parentElement || (el.getRootNode() instanceof ShadowRoot ? el.getRootNode().host : null);

    function allVideos() {
        const list = Array.from(document.querySelectorAll("video"));
        for (const el of document.querySelectorAll("*")) {
            if (el.shadowRoot) list.push(...el.shadowRoot.querySelectorAll("video"));
        }
        return list;
    }

    // Largest visible video, strongly preferring one that is playing.
    function bestVideo() {
        let best = null, bestScore = 0;
        for (const v of allVideos()) {
            const r = v.getBoundingClientRect();
            if (r.width < 160 || r.height < 90) continue;
            const score = r.width * r.height * (v.paused ? 1 : 4) * (v.readyState > 0 ? 2 : 1);
            if (score > bestScore) { best = v; bestScore = score; }
        }
        return best;
    }

    function biggestFrame() {
        let best = null, bestArea = 0;
        for (const f of document.querySelectorAll("iframe, embed, object")) {
            const r = f.getBoundingClientRect();
            const area = r.width * r.height;
            if (r.width >= 200 && r.height >= 112 && area > bestArea) { best = f; bestArea = area; }
        }
        return best;
    }

    // The element the site's own fullscreen button would use: the box around the video that
    // also holds its controls. Walk up while the box stays about the video's size.
    function findPlayer(video) {
        for (const sel of KNOWN_PLAYERS) {
            const p = video.closest(sel);
            if (p && p !== video) return p;
        }
        const vr = video.getBoundingClientRect();
        let outer = video, withControls = null;
        for (let p = parentOf(video); p && p !== document.body && p !== document.documentElement; p = parentOf(p)) {
            const r = p.getBoundingClientRect();
            if (r.width > vr.width * 1.1 + 4 || r.height > vr.height * 1.25 + 4) break;
            outer = p;
            if (!withControls && p.querySelector('button, [role="button"], [role="slider"], input[type="range"]')) withControls = p;
        }
        return withControls || outer;
    }

    function mark(list, el, cls) { el.classList.add(cls); list.push([el, cls]); }
    function unmark(list) { for (const [el, cls] of list) el.classList.remove(cls); }

    // Players resize themselves on window resize; nudge them after we change their box.
    function nudgeLayout() {
        requestAnimationFrame(() => window.dispatchEvent(new Event("resize")));
        setTimeout(() => window.dispatchEvent(new Event("resize")), 250);
    }

    // ---------- fill window ----------
    function enterFill() {
        if (fill) return true;
        const video = bestVideo();
        if (video) {
            startFill(findPlayer(video), video);
            return true;
        }
        const frame = biggestFrame();
        if (frame) {
            startFill(frame, null);
            try { frame.contentWindow.postMessage({ cpxv: "fill" }, "*"); } catch { }
            return true;
        }
        return false;
    }

    function startFill(player, video) {
        ensureStyle();
        const marked = [];
        for (let p = parentOf(player); p && p !== document.documentElement; p = parentOf(p)) mark(marked, p, C.anc);
        mark(marked, player, C.player);
        if (video && video !== player) {
            for (let p = parentOf(video); p && p !== player; p = parentOf(p)) mark(marked, p, C.inner);
            mark(marked, video, C.video);
        }
        document.documentElement.classList.add(C.root);
        fill = { player, video, marked };
        rememberFill(true);
        nudgeLayout();
    }

    function exitFill() {
        if (!fill) return;
        // An embedded player filled by this page (see enterFill) drops its fill too, without
        // waiting on the background, which may not reach it.
        if (!fill.video) { try { fill.player.contentWindow.postMessage({ cpxv: "fill-off" }, "*"); } catch { } }
        unmark(fill.marked);
        document.documentElement.classList.remove(C.root);
        fill = null;
        rememberFill(false);
        nudgeLayout();
    }

    // Fill (and so split full screen) survives the page reloading itself: a live stream that
    // refreshes the page used to come back as the normal page inside the full-screen half.
    // Remembered per tab (sessionStorage) and per page, so other pages and tabs aren't affected.
    const FILL_KEY = "cpxvFill";
    function rememberFill(on) {
        if (!IS_TOP) return;
        try { on ? sessionStorage.setItem(FILL_KEY, location.href) : sessionStorage.removeItem(FILL_KEY); } catch { }
    }
    function restoreFill() {
        let wanted = false;
        try { wanted = sessionStorage.getItem(FILL_KEY) === location.href; } catch { }
        if (!IS_TOP || !wanted) return;
        const since = Date.now();
        const timer = setInterval(() => {
            if (fill || Date.now() - since > 30000) return clearInterval(timer);
            if (!mine()) return;   // an older copy of these scripts on the page: leave it to the current one
            // Wait for the page to finish loading, so the site's player has built its controls.
            if (document.readyState !== "complete" || !enterFill()) return;
            clearInterval(timer);
            checkSplit(false);   // macOS may have ended the split meanwhile
        }, 500);
    }

    // Ask whether this tab's split is still on; if macOS ended it, drop the fill here.
    // Capture + checks the window ten times a second, so ask again once if it's still "on".
    function checkSplit(retry) {
        browser.runtime.sendMessage({ type: "check-split" }).then((r) => {
            if (r && r.split === "gone") exitFill();
            else if (r && r.split === "active" && retry) setTimeout(() => checkSplit(false), 1500);
        }, () => { });
    }

    // Shortcuts (from keys.js, after the extension answered): done here in the page, so they
    // don't depend on messages from the background, which Safari can drop after an update.
    // A second press before Capture + has tiled the window (it waits for ⌘⇧ to be let go)
    // would undo the first, so presses within 1.5 s of a split are ignored.
    let splitSentAt = 0;
    async function pageSplit(side) {
        if (Date.now() - splitSentAt < 1500) return;
        let r;
        try { r = await browser.runtime.sendMessage({ type: "split-check" }); } catch { return; }
        if (!r || !r.ok) return;
        if (r.split === "off") { exitFill(); return; }
        if (!enterFill()) { toast("No video found on this page"); return; }
        splitSentAt = Date.now();
        browser.runtime.sendMessage({ type: "split-go", side }).catch(() => { });
    }
    document.addEventListener("cpxv-action", (e) => {
        if (!mine()) return;
        if (e.detail === "crop") return toggleCropHere();
        if (e.detail === "mode") {
            const mode = settings.mode === "stretch" ? "zoom" : "stretch";
            setMode(mode);
            browser.runtime.sendMessage({ type: "set-settings", values: { mode } }).catch(() => { });   // saved in Capture +
            toast(mode === "stretch" ? "Stretch Mode" : "Zoom Mode");
            return;
        }
        if (!IS_TOP) return;
        if (e.detail === "splitLeft") pageSplit("left");
        else if (e.detail === "splitRight") pageSplit("right");
        else if (e.detail === "fill") {
            if (fill) { exitFillEverywhere(); toast("Fill window: Off"); return; }
            toast(enterFill() ? "Fill window: On · Esc to exit" : "No video found on this page");
        }
    });

    // Ask the background to switch fill off in every frame of this tab.
    function exitFillEverywhere() {
        exitFill();
        browser.runtime.sendMessage({ type: "fill-off" }).catch(() => { });
    }

    // ---------- crop ----------
    function applyCrop() {
        const video = cropWanted ? bestVideo() : null;
        const cls = settings.mode === "stretch" ? C.stretch : C.crop;
        if (crop && crop.video === video && crop.cls === cls) return;
        if (crop) {
            unmark(crop.marked);
            for (const v of ["--cpxv-zoom", "--cpxv-x", "--cpxv-y"]) crop.video.style.removeProperty(v);
            crop = null;
            zoomListeners(false);
        }
        if (!video) return;
        ensureStyle();
        const marked = [];
        const player = findPlayer(video);
        if (player !== video) {
            for (let p = parentOf(video); p && p !== player; p = parentOf(p)) mark(marked, p, C.cinner);
        }
        mark(marked, video, cls);
        crop = { video, player, cls, marked };
        zoomListeners(true);
        applyZoom();
    }

    // ---------- manual zoom and position: Option + scroll, Option + / −, Option + drag ----------
    // Like Ultrawidey: the video is drawn at its own shape (16:9 on an ultrawide leaves bars
    // at the sides) and scaled up to fill the player; `zoom` multiplies that fill scale, so
    // 1 = fills the player. Zooming out goes down to the video's original size (no further,
    // so no black space above or below it); zooming in goes to twice the fill. Each wheel
    // tick sets the zoom directly at Ultrawidey's rate; Option + / − step 3% of the original
    // size (hold to repeat); Option + drag moves the picture, only as far as it overflows.
    const ZOOM_MAX = 2;
    let panX = 0, panY = 0, snapTimer = 0;
    // The picture's size at "original size" (object-fit: contain) and the scale that fills.
    function geometry() {
        const v = crop.video, bw = v.offsetWidth, bh = v.offsetHeight;
        if (crop.cls === C.stretch || !v.videoWidth || !v.videoHeight || !bw || !bh) {
            return { fill: 1, w: bw, h: bh, bw, bh };   // stretch mode fills by distorting
        }
        const k = Math.min(bw / v.videoWidth, bh / v.videoHeight);
        const w = v.videoWidth * k, h = v.videoHeight * k;
        return { fill: Math.max(bw / w, bh / h), w, h, bw, bh };
    }
    function applyZoom() {
        if (!crop) return;
        const g = geometry();
        zoom = Math.min(ZOOM_MAX, Math.max(1 / g.fill, zoom));
        const scale = g.fill * zoom;
        // How far the scaled picture overflows the player on each side.
        const maxX = Math.max(0, (g.w * scale - g.bw) / 2), maxY = Math.max(0, (g.h * scale - g.bh) / 2);
        panX = Math.max(-maxX, Math.min(maxX, panX));
        panY = Math.max(-maxY, Math.min(maxY, panY));
        crop.video.style.setProperty("--cpxv-zoom", scale.toFixed(4));
        crop.video.style.setProperty("--cpxv-x", panX.toFixed(1) + "px");
        crop.video.style.setProperty("--cpxv-y", panY.toFixed(1) + "px");
        return g;
    }
    function zoomTo(z) {
        zoom = z;
        const g = applyZoom();
        const scale = g.fill * zoom;
        const where = Math.abs(zoom - 1) < 0.001 ? " · fills the player"
            : Math.abs(scale - 1) < 0.001 && g.fill > 1 ? " · original size" : "";
        toast(`Zoom ${Math.round(scale * 100)}%${where}`, 1500);
    }
    function overPlayer(e) {
        // Hit-test the player, not the video: the video's box is scaled.
        const r = (crop.player.isConnected ? crop.player : crop.video).getBoundingClientRect();
        return e.clientX >= r.left && e.clientX <= r.right && e.clientY >= r.top && e.clientY <= r.bottom;
    }
    function onWheel(e) {
        if (!e.altKey || !crop || !crop.video.isConnected || !mine() || !overPlayer(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        if (Math.abs(e.deltaY) < Math.abs(e.deltaX)) return;
        // Ultrawidey's numbers: lines count as 25 px, at most 20 px per tick, 0.2% per px.
        const delta = Math.max(-20, Math.min(20, e.deltaMode === 1 ? e.deltaY * 25 : e.deltaY));
        zoomTo(zoom - delta * 0.002);
        // A scroll that stops just short of (or past) filling the player lands on filling it,
        // so no thin bars are left at the edges.
        clearTimeout(snapTimer);
        snapTimer = setTimeout(() => { if (zoom !== 1 && Math.abs(zoom - 1) < 0.02) zoomTo(1); }, 250);
    }
    // Option + / Option − (from keys.js): 1% per press.
    document.addEventListener("cpxv-zoom-step", (e) => {
        if (!crop || !crop.video.isConnected || !mine()) return;
        e.preventDefault();   // tells keys.js the key was used
        const fill = geometry().fill;
        zoomTo((Math.round(fill * zoom * 100) + 3 * e.detail) / 100 / fill);   // 3% of the original size
    });
    // Option + drag: move the picture. The click that ends the drag doesn't reach the player.
    let drag = null;
    window.addEventListener("pointerdown", (e) => {
        if (!e.altKey || e.button !== 0 || !crop || !crop.video.isConnected || !mine() || !overPlayer(e)) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        drag = { x: e.clientX - panX, y: e.clientY - panY };
        document.documentElement.style.setProperty("cursor", "grabbing", "important");
    }, true);
    function onDragMove(e) {
        if (!drag) return;
        e.preventDefault();
        e.stopImmediatePropagation();
        panX = e.clientX - drag.x;
        panY = e.clientY - drag.y;
        applyZoom();
    }
    // Option + scroll and drag listen only while a video is cropped: a wheel listener that
    // can cancel scrolling makes Safari check with the page before every scroll, on every site.
    function zoomListeners(on) {
        const method = on ? "addEventListener" : "removeEventListener";
        window[method]("wheel", onWheel, { capture: true, passive: false });
        window[method]("pointermove", onDragMove, true);
    }
    const endDrag = (e) => {
        if (!drag) return;
        drag = null;
        document.documentElement.style.removeProperty("cursor");
        e.preventDefault();
        e.stopImmediatePropagation();
        window.addEventListener("click", (c) => { c.preventDefault(); c.stopImmediatePropagation(); }, { capture: true, once: true });
    };
    window.addEventListener("pointerup", endDrag, true);
    window.addEventListener("pointercancel", endDrag, true);

    // Crop and Zoom/Stretch apply in this frame and are passed down to embedded players.
    function toFrames(data) {
        for (const f of document.querySelectorAll("iframe")) { try { f.contentWindow.postMessage(data, "*"); } catch { } }
    }
    function setCrop(on) {
        cropWanted = on;
        try { on ? sessionStorage.setItem(CROP_KEY, "1") : sessionStorage.removeItem(CROP_KEY); } catch { }
        if (!on) zoom = 1, panX = panY = 0;
        applyCrop();
        toFrames({ cpxv: "crop", on });
    }
    function setMode(mode) {
        settings = { ...settings, mode };
        applyCrop();
        toFrames({ cpxv: "mode", mode });
    }
    function toggleCropHere() {
        setCrop(!cropWanted);
        toast(cropWanted ? "Crop: On" : "Crop: Off");
    }

    // ---------- events ----------
    // A new or changed video (SPA navigation, autoplay next): re-pick the crop target.
    ["playing", "loadedmetadata"].forEach((name) => document.addEventListener(name, (e) => {
        if (!cropWanted || !e.target || e.target.tagName !== "VIDEO") return;
        applyCrop();
        if (crop && crop.video === e.target) applyZoom();   // the video's shape is known now
    }, true));
    // The player changed size (window resized, fill or split): the fill scale changes too.
    window.addEventListener("resize", () => { if (crop) applyZoom(); });

    // Esc (from keys.js): drop the fill here and in the page this frame was filled by, which
    // the background can't always reach (see NOTES.md, "wedge").
    function exitFillUp() {
        exitFill();
        if (!IS_TOP) { try { window.parent.postMessage({ cpxv: "fill-off-up" }, "*"); } catch { } }
    }
    document.addEventListener("cpxv-esc", exitFillUp);
    // From keys.js when the extension can't be reached: shown even with notifications off.
    document.addEventListener("cpxv-toast", (e) => { if (IS_TOP && mine()) toast(String(e.detail), 4000, true); });

    // Pick up changes made in Capture + when coming back to Safari.
    window.addEventListener("focus", () => browser.runtime.sendMessage({ type: "refresh-settings" }).catch(() => { }));

    // A real window resize while filled may be macOS ending split full screen on its own
    // (green button, ⌃⌘F, Esc in its window picker): let the background check.
    let resizeTimer = 0;
    window.addEventListener("resize", (e) => {
        if (!e.isTrusted || !fill || window !== window.top) return;
        clearTimeout(resizeTimer);
        resizeTimer = setTimeout(() => checkSplit(true), 800);
    });

    // From the parent frame: fill (its iframe is the parent's player), crop, Zoom/Stretch.
    window.addEventListener("message", (e) => {
        if (!e.data) return;
        // From the embedded player this page filled: Esc was pressed inside it.
        if (e.data.cpxv === "fill-off-up") {
            if (fill && !fill.video && e.source === fill.player.contentWindow) exitFillUp();
            return;
        }
        if (e.source !== window.parent) return;
        if (e.data.cpxv === "fill") enterFill();
        else if (e.data.cpxv === "fill-off") exitFill();
        else if (e.data.cpxv === "crop") setCrop(!!e.data.on);
        else if (e.data.cpxv === "mode" && (e.data.mode === "zoom" || e.data.mode === "stretch")) setMode(e.data.mode);
    });

    browser.runtime.onMessage.addListener((msg) => {
        switch (msg && msg.type) {
            case "toggle-fill": {
                if (!IS_TOP) return;
                if (fill) { exitFillEverywhere(); toast("Fill window: Off"); return Promise.resolve({ fill: false }); }
                const ok = enterFill();
                toast(ok ? "Fill window: On · Esc to exit" : "No video found on this page");
                return Promise.resolve({ fill: ok });
            }
            case "fill-on": {
                if (!IS_TOP) return;
                const ok = enterFill();
                if (!ok) toast("No video found on this page");
                return Promise.resolve({ fill: ok });
            }
            case "set-fill-off":
                exitFill();
                return;
            case "toggle-crop":   // the popup's switch
                if (!IS_TOP) return;
                toggleCropHere();
                return Promise.resolve({ crop: cropWanted });
            case "state":
                if (!IS_TOP) return;
                return Promise.resolve({ fill: !!fill, crop: cropWanted, hasVideo: !!(bestVideo() || biggestFrame()) });
            case "screen":
                if (!IS_TOP) return;
                return Promise.resolve({
                    left: screen.availLeft ?? 0, top: screen.availTop ?? 0,
                    width: screen.availWidth, height: screen.availHeight
                });
            case "toast":
                if (IS_TOP) toast(msg.text);
                return;
        }
    });

    function load(s) {
        settings = cpxvMerge(s.settings);
        applyCrop();
    }

    browser.storage.onChanged.addListener((changes, area) => {
        if (area !== "local" || !changes.settings) return;
        browser.storage.local.get("settings").then(load).catch(() => { });
    });

    browser.storage.local.get("settings").then(load).catch(() => { });
    restoreFill();
    if (IS_TOP) browser.runtime.sendMessage({ type: "refresh-settings" }).catch(() => { });
})();
