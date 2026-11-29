// Capture + Video: background. Settings sync with Capture +, keyboard shortcut actions,
// window snapping, and relaying messages between frames of a tab.
importScripts("shared.js");

// Snap layouts as fractions of the screen's usable area: [x, y, width, height].
const LAYOUTS = {
    "left-half": [0, 0, 1 / 2, 1],
    "right-half": [1 / 2, 0, 1 / 2, 1],
    "left-third": [0, 0, 1 / 3, 1],
    "center-third": [1 / 3, 0, 1 / 3, 1],
    "right-third": [2 / 3, 0, 1 / 3, 1],
    "left-two-thirds": [0, 0, 2 / 3, 1],
    "right-two-thirds": [1 / 3, 0, 2 / 3, 1],
    "full": [0, 0, 1, 1]
};
// Pressing the same snap shortcut again steps through these.
const CYCLES = {
    left: ["left-half", "left-third", "left-two-thirds"],
    right: ["right-half", "right-third", "right-two-thirds"]
};

// ---------- settings: Capture + (via the native extension) is the source of truth ----------
// Stored in Capture +'s preferences as safariVideo.<name>; mirrored into storage.local so
// content scripts read them instantly.
const NATIVE_KEYS = ["mode", "toasts", "color", "shortcuts"];
let lastRefresh = 0;

async function refreshSettings(force = false) {
    if (!force && Date.now() - lastRefresh < 1500) return;
    lastRefresh = Date.now();
    try {
        const r = await browser.runtime.sendNativeMessage("application.id", { type: "get-settings" });
        const native = (r && r.settings) || {};
        const fromApp = {};
        for (const k of NATIVE_KEYS) if (native["safariVideo." + k] !== undefined) fromApp[k] = native["safariVideo." + k];
        const merged = cpxvMerge(fromApp);
        const { settings } = await browser.storage.local.get("settings");
        if (JSON.stringify(settings) !== JSON.stringify(merged)) await browser.storage.local.set({ settings: merged });
    } catch (e) {
        console.warn("[Capture + Video] couldn't read Capture + settings", e);
    }
}

async function currentSettings() {
    const { settings } = await browser.storage.local.get("settings");
    return cpxvMerge(settings);
}

// A change made from the popup or a shortcut: save here and in Capture +.
async function updateSettings(partial) {
    const settings = { ...(await currentSettings()), ...partial };
    await browser.storage.local.set({ settings });
    const values = {};
    for (const k of Object.keys(partial)) values["safariVideo." + k] = partial[k];
    browser.runtime.sendNativeMessage("application.id", { type: "set-settings", values }).catch(() => { });
    return settings;
}

// ---------- actions ----------
async function activeTab() {
    const [tab] = await browser.tabs.query({ active: true, currentWindow: true });
    return tab;
}

// Messages only the page's top frame answers. Without frameId Safari takes the first
// frame to reply, and an ad iframe's empty reply ("no video") could win the race.
const TOP = { frameId: 0 };

function toastIn(tab, text) {
    if (tab) browser.tabs.sendMessage(tab.id, { type: "toast", text }, TOP).catch(() => { });
}

// The usable area (minus menu bar and Dock) of the display the window is on, read by the
// page itself so it is right on any monitor: 14", 16", 27" or a 34" ultrawide.
async function screenArea(tab) {
    const s = await browser.tabs.sendMessage(tab.id, { type: "screen" }, TOP);
    if (!s || !s.width || !s.height) throw new Error("Can't read the screen size on this page.");
    return s;
}

function rectFor(name, s) {
    const [x, y, w, h] = LAYOUTS[name];
    return {
        left: Math.round(s.left + x * s.width),
        top: Math.round(s.top + y * s.height),
        width: Math.round(w * s.width),
        height: Math.round(h * s.height)
    };
}

const near = (a, b) => ["left", "top", "width", "height"].every((k) => Math.abs((a[k] ?? -1e6) - b[k]) <= 12);

async function snap(name, tab) {
    tab = tab || await activeTab();
    const rect = rectFor(name, await screenArea(tab));
    await browser.windows.update(tab.windowId, { state: "normal", ...rect });
    return rect;
}

async function snapCycle(direction, tab) {
    tab = tab || await activeTab();
    const s = await screenArea(tab);
    const win = await browser.windows.get(tab.windowId);
    const list = CYCLES[direction];
    const i = list.findIndex((n) => near(win, rectFor(n, s)));
    return snap(list[(i + 1) % list.length], tab);
}

async function toggleFill(tab) {
    tab = tab || await activeTab();
    return browser.tabs.sendMessage(tab.id, { type: "toggle-fill" }, TOP);
}

// Crop is per tab, kept by the page (content.js); the popup's switch asks the page.
async function toggleCrop(tab) {
    tab = tab || await activeTab();
    return browser.tabs.sendMessage(tab.id, { type: "toggle-crop" }, TOP);
}

async function toggleMode(tab) {
    const s = await currentSettings();
    const mode = s.mode === "stretch" ? "zoom" : "stretch";
    await updateSettings({ mode });
    toastIn(tab || await activeTab(), mode === "stretch" ? "Stretch Mode" : "Zoom Mode");
    return { mode };
}

// Split full screen: fill the window with the video, then have Capture + put Safari into
// macOS full screen on one half (Window > Full Screen Tile), which hides the tabs,
// toolbar and menu bar. Pressing it again (or Esc) goes back to a normal window.
// Safari reports a full-screen window as "normal", so the split tab of each window is
// remembered, in storage rather than memory: Safari stops this background script after
// about 30 idle seconds, which used to forget the split (Esc then left the half stuck).
const splitStore = browser.storage.session || browser.storage.local;
const getSplits = async () => (await splitStore.get("splitTabs")).splitTabs || {};   // tab id -> window id
const setSplits = (splits) => splitStore.set({ splitTabs: splits });
const native = (msg) => browser.runtime.sendNativeMessage("application.id", msg).catch(() => { });

// Messages from the background to a page are what Safari drops when it wedges after an
// update (page-to-background still works), so the shortcut path lets the page fill itself:
// it asks splitCheck, fills, then calls splitGo. The popup uses toggleSplit.
async function splitCheck(tab) {
    const splits = await getSplits();
    let splitTab = Object.keys(splits).find((id) => splits[id] === tab.windowId);
    if (splitTab && !(await splitActive())) {   // macOS ended it: forget it and split again
        dropSplit(splits, splitTab);
        splitTab = null;
    }
    if (!splitTab) return { split: "enter" };
    delete splits[splitTab];
    await setSplits(splits);
    if (Number(splitTab) !== tab.id) browser.tabs.sendMessage(Number(splitTab), { type: "set-fill-off" }).catch(() => { });
    await native({ type: "split", side: "off" });
    return { split: "off" };
}

async function splitGo(side, tab) {
    const splits = await getSplits();
    splits[tab.id] = tab.windowId;
    const saved = setSplits(splits);   // don't make the split wait on storage
    await native({ type: "split", side });
    await saved;
    return { split: side };
}

async function toggleSplit(side, tab) {
    tab = tab || await activeTab();
    const r = await splitCheck(tab);
    if (r.split === "off") {
        browser.tabs.sendMessage(tab.id, { type: "set-fill-off" }).catch(() => { });
        return r;
    }
    const f = await browser.tabs.sendMessage(tab.id, { type: "fill-on" }, TOP);
    if (!f || !f.fill) throw new Error("No video found on this page.");
    return splitGo(side, tab);
}

const splitActive = async () => {
    const r = await browser.runtime.sendNativeMessage("application.id", { type: "split-state" }).catch(() => null);
    return !r || r.active !== false;   // can't tell: assume still split
};
function dropSplit(splits, id) {
    delete splits[id];
    setSplits(splits);
    browser.tabs.sendMessage(Number(id), { type: "set-fill-off" }).catch(() => { });
}

// The page's window changed size while filled (or the page reloaded into fill): tell it
// whether the split is still on, so it can switch its own fill off if macOS ended it.
async function checkSplit(tab) {
    const splits = await getSplits();
    if (!(tab.id in splits)) return { split: "none" };
    if (await splitActive()) return { split: "active" };
    dropSplit(splits, tab.id);
    return { split: "gone" };
}

// Esc (or the fill shortcut) on the page: fill off in every frame, and out of split.
async function fillOff(tab) {
    browser.tabs.sendMessage(tab.id, { type: "set-fill-off" }).catch(() => { });
    const splits = await getSplits();
    if (!(tab.id in splits)) return;
    delete splits[tab.id];
    await setSplits(splits);
    native({ type: "split", side: "off" });
}

// While split, other tabs in that window are ordinary pages: show the toolbar for them
// (an auto-hidden full-screen toolbar slides over the page), hide it again on the video.
browser.tabs.onActivated.addListener(async ({ tabId, windowId }) => {
    const splits = await getSplits();
    const splitTab = Object.keys(splits).find((id) => splits[id] === windowId);
    if (!splitTab) return;
    if (!(await splitActive())) return dropSplit(splits, splitTab);   // macOS ended it: forget it
    native({ type: "toolbar", hidden: tabId in splits });
});
browser.tabs.onRemoved.addListener(async (tabId) => {
    const splits = await getSplits();
    if (!(tabId in splits)) return;
    delete splits[tabId];
    await setSplits(splits);
    native({ type: "split", side: "off" });   // the video's gone: leave split too
});

async function popOut() {
    const tab = await activeTab();
    const win = await browser.windows.create({ tabId: tab.id });
    return { windowId: win && win.id };
}

const PAGE_ACTIONS = ["fill", "splitLeft", "splitRight"];   // from the top frame
const FRAME_ACTIONS = ["crop", "mode"];                       // from any frame
const SHORTCUT_ACTIONS = {
    crop: (tab) => toggleCrop(tab),
    mode: (tab) => toggleMode(tab),
    snapLeft: (tab) => snapCycle("left", tab),
    snapRight: (tab) => snapCycle("right", tab),
    // Only for a key pressed inside an iframe; from the top frame the page does these itself.
    fill: (tab) => toggleFill(tab),
    splitLeft: (tab) => toggleSplit("left", tab),
    splitRight: (tab) => toggleSplit("right", tab)
};

// ---------- messages from the popup and content scripts ----------
browser.runtime.onMessage.addListener((msg, sender) => {
    const reply = (p) => p.then((r) => ({ ok: true, ...r }), (e) => ({ ok: false, error: String(e && e.message || e) }));
    switch (msg && msg.type) {
        case "fill-off":
            if (sender.tab) fillOff(sender.tab);
            return;
        case "check-split": return sender.tab ? reply(checkSplit(sender.tab)) : undefined;
        case "split-check": return sender.tab ? reply(splitCheck(sender.tab)) : undefined;
        case "split-go":
            if (sender.tab) splitGo(msg.side, sender.tab).catch(() => { });
            return;
        case "toast":
            toastIn(sender.tab, msg.text);
            return;
        case "shortcut": {
            // Fill and split run in the page itself (keys.js passes them to content.js once
            // this answers); the answer also tells keys.js its link to the extension works.
            if ((msg.top && PAGE_ACTIONS.includes(msg.action)) || FRAME_ACTIONS.includes(msg.action)) return Promise.resolve({ ok: true });
            const run = SHORTCUT_ACTIONS[msg.action];
            if (run) run(sender.tab).catch((e) => console.warn("[Capture + Video]", msg.action, e));
            return Promise.resolve({ ok: !!run });   // keys.js reads "no answer" as a stale page script
        }
        case "refresh-settings": return reply(refreshSettings(!!msg.force).then(() => ({})));
        case "set-settings": return reply(updateSettings(msg.values).then(() => ({})));
        case "open-settings":
            return reply(browser.runtime.sendNativeMessage("application.id", { type: "open-settings" }).then(() => ({})));
        case "toggle-fill": return reply(toggleFill());
        case "toggle-crop": return reply(toggleCrop());
        case "toggle-mode": return reply(toggleMode());
        case "snap": return reply(snap(msg.name));
        case "popout": return reply(popOut());
        case "split": return reply(toggleSplit(msg.side));
    }
});

refreshSettings(true);
browser.storage.local.remove("crop").catch(() => { });   // the old global crop setting
