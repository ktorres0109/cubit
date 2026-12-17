# Cubit roadmap

The one checklist for Cubit: everything asked for, planned or recommended.

**Rule for every session and every model:** read this file first, check it against `git log`, continue from the first
open item, and before finishing tick what was done, add anything newly asked for or suggested, and update "Handoff".
`[x]` = built. `[~]` = built, not yet checked in the installed app. `[ ]` = open. `[-]` = decided against.

Standing decisions: new features are built into the app (never as extensions), no sound during testing, changes stay
small, no backups made by scripts, nothing personal goes in this repo.

## Now
- [~] Right-click a pinned tab or Top App > Open in New Tab
- [~] Command-click a Top App opens it in a new tab (replaces upstream's pop out)
- [x] Public GitHub repo with no personal data (Docs Look stays in)
- [~] DMG download for other people (Apple Silicon, not notarized)

## Check in the installed app
- [ ] Sign-ins and ad blocking after the Chromium 159 merge
- [ ] Dock icon is still the cube
- [ ] Command-Y sidebar library, Esc closes it; swiping skips hidden spaces
- [ ] Command-S hides the sidebar in Google Docs; repeat download says "You already have ..."
- [ ] Back and forward buttons in the sidebar header
- [ ] Make App: sheet, Dock icon, running dot, quit, remove, right-click items
- [ ] Sign-in codes from Messages (needs Full Disk Access)
- [ ] Keep This Site Awake and Your Own Style rows
- [ ] Keep in This Space; Save for Later and Close
- [ ] Docs Look, Video Enhance presets and Sound EQ on real sites
- [ ] PowerPoint viewer on a real deck

## Built
- [x] Back and forward buttons; find bar arrows to match
- [x] Library (Save for Later), highlights, Copy MLA citation
- [x] Zen-style sidebar library and page icon rail
- [x] Video Enhance with presets, Stats Overlay, Sound EQ
- [x] Pomodoro timer with scroll to change length
- [x] Screen Time, New Tab cards and native command bar
- [x] Page Theme, Docs Look, Reader, Listen, Markdown copy and save
- [x] Privacy: security levels, URL cleaning, fingerprint noise, Allow Once, HTTPS-Only warning, Privacy Report
- [x] Forget When Closed, Allow Copy & Paste, Keep This Site Awake, Your Own Style
- [x] Make App (websites as Mac apps with their iOS icons)
- [x] Peek with Shift + right-click, box select, drag without opening, pinch tab overview
- [x] Word, spreadsheet and PowerPoint viewers
- [x] Web panels, full page screenshot, mouse gestures
- [x] Sign-in codes from Messages, repeat download notice
- [x] Hidden spaces, sites that always open in one space
- [x] Update to Ardia v0.2.52-nightly.4

## Known limits of the public copy
- [ ] Copy Transcript does nothing: its add-on and the Instagram one are left out (no license to share them)
- [ ] New Tab weather uses a placeholder location; hand-made site styles are not included
- [ ] Listen needs a local voice server that is not included

## Recommended next (from a ChatGPT review on 2026-12-17, checked roughly against the code; ask before building)
Security, most important first:
- [ ] Update check or auto update for the DMG: today downloaders never get Chromium security fixes
- [ ] Developer ID signing, hardened runtime, notarization (paid Apple account)
- [ ] Phishing and malware protection in Chromium tabs (Safe Browsing lookups are off in this engine)
- [ ] Warnings for risky downloads
- [ ] Audit: sandbox and site isolation, page-to-app command paths, made apps' isolation
- [ ] Permissions that expire when a site is unused
- [ ] One security check page (engine version, extensions, permissions, protection settings)

General, to verify before building (some may already exist from Ardia):
- [ ] Print and PDF annotation, VoiceOver pass, custom shortcuts, sync, import from other browsers

## Open ideas (ask before building)
- [ ] Playback speed control in the floating video
- [ ] Skip Ad button in the floating video
- [ ] New Tab wallpaper
- [ ] Remember the last download folder
- [ ] Archive tabs unused for some hours into the Library
- [ ] Site blocking during a Pomodoro; "Start break" button when it ends
- [ ] Focus mode
- [ ] CPU per tab in the hover card
- [ ] Sync extension settings between profiles (only Grammarly today)
- [ ] Open .docx files downloaded from web links
- [ ] Charts and SmartArt in the PowerPoint viewer
- [ ] Press Command-W twice to confirm the close warning (needs an engine change)
- [ ] Load more page scripts without a rebuild
- [ ] Remove the unused old PDF dark mode code
- [ ] Own bundle id and data folder, so Cubit can sit beside Ardia on other Macs
- [ ] Developer ID signing and notarization for the DMG (needs a paid Apple account)
- [-] Lock Space
- [-] Snooze tab

## Handoff
The Mac app is Rust (`crates/`). Tests: `scripts/mine/test.sh -p <crate> --lib <filter>`. Build:
`scripts/mine/sync.sh quick`. Public copy: `scripts/mine/publish.sh`.
