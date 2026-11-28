const $ = (id) => document.getElementById(id);

function showError(text) {
    $("error").textContent = text;
    $("error").hidden = false;
}

async function send(msg) {
    const r = await browser.runtime.sendMessage(msg);
    if (!r || !r.ok) throw new Error((r && r.error) || "Something went wrong.");
    return r;
}

function friendly(e) {
    return /Could not establish connection|Receiving end|Can't read/i.test(e.message)
        ? "This page doesn't let extensions in. Open a regular web page (or reload this one) and try again."
        : e.message;
}

// Close the popup so the result is visible, or explain what went wrong.
async function act(msg) {
    try {
        await send(msg);
        window.close();
    } catch (e) {
        showError(friendly(e));
    }
}

let pageCrop = false;   // crop is per tab: the page reports it (see the state query below)
function render(settings) {
    $("crop").checked = pageCrop;
    const stretch = settings.mode === "stretch";
    $("mode").setAttribute("aria-pressed", String(stretch));
    $("mode").title = stretch ? "Stretch Mode (fills the player, distorts)" : "Zoom Mode (keeps proportions)";
    $("toasts").setAttribute("aria-pressed", String(!!settings.toasts));
    $("toasts").title = settings.toasts ? "On-page notifications: On" : "On-page notifications: Off";
    $("crop-key").textContent = cpxvShortcutLabel(settings.shortcuts.crop);
    $("crop-key").title = `Crop on/off: ${cpxvShortcutLabel(settings.shortcuts.crop)} · Zoom/Stretch: `
        + `${cpxvShortcutLabel(settings.shortcuts.mode)}. Change them in Capture +.`;
    for (const k of document.querySelectorAll("[data-key]")) k.textContent = cpxvShortcutLabel(settings.shortcuts[k.dataset.key]);
    document.documentElement.style.setProperty("--accent", CPXV_COLORS[settings.color] || CPXV_COLORS[4]);
}

async function load() {
    const s = await browser.storage.local.get("settings");
    render(cpxvMerge(s.settings));
}

$("crop").addEventListener("change", () => send({ type: "toggle-crop" }).then((r) => { pageCrop = !!r.crop; $("crop").checked = pageCrop; }).catch((e) => showError(friendly(e))));
$("mode").addEventListener("click", () => send({ type: "toggle-mode" }).catch((e) => showError(e.message)));
$("toasts").addEventListener("click", async () => {
    const s = cpxvMerge((await browser.storage.local.get("settings")).settings);
    send({ type: "set-settings", values: { toasts: !s.toasts } }).catch((e) => showError(e.message));
});
const openSettings = () => act({ type: "open-settings" });
$("crop-key").addEventListener("click", openSettings);
$("customize").addEventListener("click", openSettings);
$("fill").addEventListener("click", () => act({ type: "toggle-fill" }));
$("popout").addEventListener("click", () => act({ type: "popout" }));
// Close the popup first: Safari tiles whichever window has focus, and while the popup is
// open that isn't the page's window. "No video" is reported on the page itself.
for (const b of document.querySelectorAll("[data-split]")) {
    b.addEventListener("click", () => {
        browser.runtime.sendMessage({ type: "split", side: b.dataset.split }).catch(() => { });
        window.close();
    });
}
for (const b of document.querySelectorAll("[data-snap]")) {
    b.addEventListener("click", () => act({ type: "snap", name: b.dataset.snap }));
}

browser.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.settings) load();
});

function noVideo(label) {
    for (const b of [$("fill"), ...document.querySelectorAll("[data-split]")]) b.disabled = true;
    if (label) $("fill").querySelector(".label").textContent = label;
}

(async () => {
    await load();
    browser.runtime.sendMessage({ type: "refresh-settings", force: true }).catch(() => { });
    try {
        const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
        const state = await browser.tabs.sendMessage(tab.id, { type: "state" }, { frameId: 0 });
        pageCrop = !!(state && state.crop);
        $("crop").checked = pageCrop;
        if (state && state.fill) {
            $("fill").setAttribute("aria-pressed", "true");
            $("fill").querySelector(".label").textContent = "Exit fill window";
        } else if (state && !state.hasVideo) {
            noVideo("No video on this page");
        }
    } catch {
        // Page without our content script (Safari start page, settings, not reloaded yet).
        noVideo(null);
    }
})();
