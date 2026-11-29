# Capture + Video (Safari extension): gotchas

Verified in real Safari (macOS 26) on 2026-11-27, by driving it with key events and screenshots.

- **YouTube swallows arrow keys.** Its own early `keydown` listener stops arrow
  combos, so ⌘⇧← never reached a `document_idle` content script. Fix: `keys.js` runs at
  `document_start`, so its capture listener is registered before the page's scripts.
- **Ask only the top frame.** `tabs.sendMessage` without `{ frameId: 0 }` lets any frame
  answer. A YouTube ad iframe's empty reply looked like "no video found", so fill and
  split worked only some of the time.
- **The background script sleeps.** Safari stops the MV3 service worker after about 30 s
  idle. Anything it must remember (which tab is split) goes in `storage.session`,
  not in memory.
- **One script group, one world.** Safari gives each `content_scripts` entry its own
  isolated world. A script in a second entry can't see `shared.js` globals from the
  first. Keep all page scripts in one entry. `shared.js` uses `var` so loading it
  twice is harmless.
- **Reinstalls leave stale page contexts.** Each rebuild/reinstall adds another
  extension world to pages that are already open (the Web Inspector context menu listed
  about 17). The old worlds can't reach the extension, but their keydown listeners still
  ran first and stopped the key, so ⌘⇧← did nothing in old tabs, even after ⌘R (the old
  world loads again). Fix (1.35): `keys.js` stamps `data-cpxv-keys` on `<html>` with its
  version, the newest copy owns the keyboard, older copies ignore keys. A copy whose
  messages fail reloads the page once and replays the shortcut; a second failure says to
  restart Safari. Tabs still running a copy from before 1.35 need closing once.
- **The toolbar setting is Safari-wide.** View › Always Show Toolbar in Full Screen applies
  to every Safari window, including a Safari window picked for the other half. Its menu
  check mark reads reliably only while a window is in full screen, and can lag about 1 s
  behind a press. Capture + reads the real check mark each time (in full screen, and
  not within 1.5 s of its own press) instead of trusting a saved flag. A flag-only
  version drifted when Capture + was restarted mid-split: the setting stayed off while
  the flag said on, so "show toolbar" did nothing. The user's setting is saved at split
  start (`safariVideo.toolbarOriginal`) and put back at the end.
  A change takes effect in the window that's key at that moment, and other windows keep
  their current look. So when a Safari window is picked for the other half, Capture +
  focuses it, shows the toolbar, then refocuses the video and hides it (`showToolbar`). Since
  2026-11-27 that runs only when the focus stayed on the video; normally macOS focuses the picked
  window, so the toolbar is shown there directly and the focus is left alone.
  The browsing window keeps its toolbar. After that the toolbar follows focus (`followFocus`).
- **Testing with posted key events:** release the modifiers with `flagsChanged` events.
  Otherwise macOS thinks ⇧/⌘ are still held, which puts animations in slow motion and
  stalls Capture +'s "wait for keys up" for 2 s (it looked like 3 s of lag).
- **macOS can end the split itself.** This happens with the green button, ⌃⌘F, or Esc in
  the window picker. Capture + polls the split window (`SafariSplitScreen.watch`) and
  clears `safariVideo.splitActive`. The page re-checks on resize (`check-split`).
- **Close the popup before tiling.** Window › Full Screen Tile acts on whatever has focus.
  If it's pressed while the extension popup is still open, Safari goes full screen across
  the whole display instead of one half. The popup's Left/Right buttons send the request
  and close themselves right away. (An old fixed 0.25 s delay in Capture + used to hide
  this; removing it to cut lag brought it back.)
- **The window picker owns the keyboard.** While macOS shows "pick a window for the other
  half", page shortcuts don't arrive, and Esc is sometimes ignored. Click the video, then Esc.
- **Never add a second `content_scripts` entry.** On a page that two entries match, Safari
  delivered `tabs.sendMessage` to the wrong world, so fill, split and toasts silently did
  nothing there (seen 2026-11-27 with a topstreamer-only entry). Site scripts go in the one
  entry and check `location.hostname` themselves.
- **Safari's extension can wedge after a reinstall.** Content scripts still load and can
  message the background, but `tabs.sendMessage` from the background never arrives, in any
  tab. So shortcuts for fill and split run in the page: `keys.js` checks the extension
  answers, then `content.js` fills by itself and asks the background only to tile
  (`split-check`, then `split-go`). `check-split` answers the page instead of messaging it.
  The popup still goes through the background; quitting and reopening Safari fixes that.
- **Fill survives a page reload.** `content.js` remembers fill in `sessionStorage` (per tab and
  URL) and puts it back once the page has loaded, so a site that refreshes itself comes back
  filled inside split full screen. If macOS ended the split meanwhile, `check-split` turns it off.
- **topstreamer.site (`site-topstreamer.js`).** Loaded with the other page scripts, it does
  nothing outside topstreamer's top frame. It stubs `window.open` and blocks the llvpn.com
  ad script in the page's own world (an inline `<script>`, since content scripts can't
  override page globals), sets the site's own `noads` cookie, and closes its "1 Ad remaining"
  dialog. Auto-resume calls `play()` once the video has metadata (`readyState >= 1`: the site
  sits at 0:00 with nothing buffered until play is pressed). Safari blocks play with sound
  unless the site's Auto-Play is "Allow All", so it falls back to muted and says so once.
  A pause counts as the viewer's only right after a click on the player (or a key press); it is
  kept in `sessionStorage` per page, so the timed reload doesn't restart a paused video.
  Tested in Safari against a local fake of the page (reload timer, ad tab on click, llvpn
  script, ad dialog), since no live game was on to test the real thing.
  The site also rebuilds its player in place when a stream stalls (no page reload, so its own
  full screen stays): resume fires on `loadedmetadata`, within about a second.
  The site's timed reload only runs for live streams; replays are never reloaded.
  Replays there are ClearKey-encrypted, which Safari doesn't support: they stay on the
  spinner at 0:00 in Safari with or without this script (checked 2026-11-27; the same page
  plays in a Chromium browser).
- **Manual zoom matches Ultrawidey.** Zoom mode draws the video at its own shape
  (`object-fit: contain`) and scales it to fill the player; the manual zoom multiplies that
  fill scale, as Ultrawidey does. So zooming out goes from "fills the ultrawide" down to the
  video's original 16:9 (bars at the sides, the floor), and up to 2x the fill. Each wheel tick
  sets it directly (lines = 25 px, at most 20 px a tick, 0.2% per px) with no CSS transition:
  a transition restarted every tick felt rubbery, and easing felt laggy. A scroll ending
  within 2% of the fill lands on it. ⌥ + / ⌥ − step 3% of the original size and repeat when
  held. ⌥ + drag moves the picture (`translate`), clamped to how far it overflows.
- **Every copy hears DOM events.** `cpxv-action`, `cpxv-zoom-step` and the wheel/pointer
  listeners check `mine()` (the `data-cpxv-keys` owner), or two copies would zoom or split twice.
- **Crop is per tab and off by default.** It used to be one global `storage.local` flag, so
  every video everywhere opened zoomed. Now `content.js` keeps it in `sessionStorage` (per tab,
  survives the page reloading itself) and passes it to embedded players by `postMessage`.
  ⌘U and ⇧⌘U (Zoom/Stretch) run in the page like split, so they work when Safari drops
  background-to-page messages; Zoom/Stretch is still saved in Capture +.
- **Speed and stuck-state fixes (1.43, from a code review on 2026-11-27).**
  - The split watcher reads Safari's toolbar check mark once, about 1.2 s after hiding it. It used
    to read it every 0.1 s for the whole split (a full menu walk each time), and that re-hid a
    toolbar shown on purpose (another tab in the split window, or the divider menu).
  - It looks for a Safari window on the other half every tick for 10 s, then once a second.
  - A failed Accessibility read ends the split only if the window is gone or reads fail for 1 s
    in a row. Waits for an unresponsive Safari are capped at 1 s (the default 6 s froze Capture +).
  - Restoring the user's "Always Show Toolbar" setting retries for 3 s. A setting still saved from
    a restore that never landed is no longer overwritten by the next split.
  - The Option-scroll wheel listener (which can cancel scrolling) is added only while a video is
    cropped, not on every frame of every page.
  - ⌘U doesn't wait for the extension: crop is per tab and done entirely in the page.
  - A copy with the same version as the current owner takes over the keyboard if it can still
    reach the extension (after a rebuild without a version bump, the dead copy used to keep it).
  - Fill off passes between the page and an embedded player by `postMessage`, both ways, so Esc
    inside the player clears the page too, even when the background can't reach the page.
  - A second split key within 1.5 s of a split is ignored (Capture + is still waiting for ⌘⇧
    to be let go, and it used to undo the first).
- **The toolbar got stuck hidden outside a split (fixed 2026-11-29).** If macOS ended the split
  without the extension noticing (fill already off, so no resize check), the tab stayed in
  `splitTabs`, and every tab switch in that window still sent `captureplus://toolbar`. Switching
  to the old video tab turned "Always Show Toolbar in Full Screen" off for good, so full-screen
  Safari had no search field or new-tab button. Now Capture + ignores toolbar requests unless
  it's watching a split, and the background drops a split tab that Capture + says is over.
