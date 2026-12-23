---
status: approved
issue: 249
author: olafkfreund
---

# Intent: Omarchy's agent desktop and browser as a second desktop agent

## Problem

This is the second half of roadmap item A2 (snowflake #199). The first half, the ai-mirror switch, merged in #264
under `plan/2026-12-18-249-desktop-agent-setting.md`. That plan stopped short of Omarchy on purpose: "`omarchy` is
never installed in this item; A3 (#250) adds it." Its intent's open question 1 settled that Settings shows the
Omarchy switch only once something is behind it.

The owner decided on 2026-12-16 (#199):

- A user may enable **both** ai-mirror (your own screen and signed-in apps) and Omarchy (a hidden desktop and
  browser of its own), and Claude picks one for each task.
- Omarchy `--foreground` (acting on the owner's own screen) is allowed only after a Nixi grant, with the same
  indicator and Stop as ai-mirror.

What is missing today:

- **Nothing reports Omarchy as installed.** `installedDesktopAgents` (`bridge/harness-policy.js:149-151`) returns
  only `["ai-mirror"]`. `bridge/bridge.js:102-103` narrows every stored or sent list to installed names, so a saved
  `["omarchy"]` is dropped. `nix/hm-module.nix` has `aiMirror.package` (`:110`) and no Omarchy counterpart.
  `nix/package.nix:25` and `:84-85` pin only `NIXI_AI_MIRROR_COMMAND`.
- **Nothing attaches Omarchy's tools.** `trustPolicy` (`bridge/trust-policy.js:334-342`) builds at most one server,
  ai-mirror. `DESKTOP_AGENTS` (`:144`) and `resolveDesktopAgents` (`:146-148`) already accept the name `omarchy`.
- **Claude has nothing to pick with.** No guidance tells it which backend fits a task, and the tool events do not
  say which backend acted. #259's acting-tool marks (`bridge/bridge.js:308`, `:565`, `:629-668`) cover ai-mirror
  only.
- **The Mechanic shell is an open side door.** Omarchy's tools are a CLI (`omarchy agent computer …`,
  `omarchy agent browser …`, per the installed `omarchy-computer` and `omarchy-browser` skills). On a host whose
  Omarchy ships them, Claude at Mechanic can run them through Bash today, `--foreground` included. No Nixi switch
  is involved, and in yolo nothing asks. `claudePermissions` (`bridge/trust-policy.js:316-328`) forces an ask for
  `herdr`, `gog` and WhatsApp commands. It does not do so for `omarchy agent`.
- **Where the tools exist.** A1 (nixarchy #2297, closed) makes them run on NixOS, but only where the pinned Omarchy
  has them. That is nixarchy's edge (quattro 71f8737), not main's v4.6.1.

## Proposed outcome

- **O1.** On a host whose pinned Omarchy ships the agent tools, the bridge reports `omarchy` among the installed
  desktop agents. On any other host it never does. Only the name leaves the bridge, never a command or path.
- **O2.** Settings → Desktop agent shows an Omarchy switch beside ai-mirror whenever Omarchy is installed. The
  switch is off until the owner turns it on, and the choice survives a restart. The companion half is in
  nixoarchy-snowflake.
- **O3.** With Omarchy switched on, a new Mechanic session for an MCP-capable agent gets Omarchy's agent-desktop
  and agent-browser tools through a server Nixi attaches. With it off, at Guide, or for any other agent, the session
  gets none of them.
- **O4.** With both backends on, Claude picks one for each task: Omarchy for background and web work, ai-mirror for
  the owner's screen and signed-in apps. Every acting call's tool event names the backend that acted.
- **O5.** No tool Nixi attaches can act on the owner's screen through Omarchy (`--foreground`, or `borrow` on the
  special-workspace fallback) without a Nixi grant. Once a grant exists, the action shows the same indicator and
  answers the same Stop as ai-mirror.
- **O6.** At Mechanic, an `omarchy agent computer` or `omarchy agent browser` command in the shell never runs
  without the owner seeing it, in yolo too. Once Omarchy is switched off, it does not run at all.
- **O7.** ai-mirror behaves exactly as it does today: its consent dialog, its pinned server, and "Super+Shift+Esc
  takes control back". No setting can widen what is attached. The never-laxer test (#258) covers every new input,
  and every existing pinned case still passes.
- **O8.** With an Omarchy that lacks the tools, or with nothing installed, Nixi builds and behaves as it does today.

## Affected users and systems

- **nixi-nixarchy:**
  - `bridge/trust-policy.js`: `DESKTOP_AGENTS` and `resolveDesktopAgents` (`:144-148`), `trustPolicy`
    (`:334-342`), `claudePermissions` (`:316-328`).
  - `bridge/harness-policy.js`: `resolveAiMirror` and `installedDesktopAgents` (`:138-151`).
  - `bridge/bridge.js`:
    - the pinned command and installed list (`:50`, `:102-105`) and `currentPolicy()` (`:286-287`);
    - session creation and `attachedMcpServers` (`:714-741`);
    - the unattached-server guard (`:506-529`) and the #259 acting marks (`:308`, `:565`, `:629-668`);
    - the `desktopAgents` message (`:1103-1115`) and the Guide→Mechanic re-attach check (`:1138-1142`).
  - `bridge/testing/never-laxer-cases.js` (`:231`, `:361`), `bridge/trust-policy.test.js`,
    `bridge/desktop-agents.test.js`.
  - `nix/hm-module.nix`: `hasAiMirror` (`:13`), `aiMirror.package` (`:110`), the cancel key (`:169`).
  - `nix/package.nix`: the pinned-command wrapper (`:25`, `:84-85`).
  - The typed adapter from A3 (#250), a new file whose place the spec decides.
  - `README.md`, `SECURITY.md`.
- **nixoarchy-snowflake (companion):** the Settings switch, and later the indicator and Stop (A4 #251) and
  "show me" with sign-in (A5 #195, which waits on this item). Changes there go in a linked issue with its own plan.
- **nixarchy:** the Omarchy pin that decides whether the tools exist. It is read only and not changed here.
- **Hosts:** p620 (desk check; any deploy needs the owner's OK) and razer.

## Constraints

- Only names cross between Nix, the companion and the bridge, from the closed enum (`ai-mirror`, `omarchy`). The
  executable stays pinned in the wrapper, as `NIXI_AI_MIRROR_COMMAND` is.
- Anything new or unknown is off by default. Omarchy stays off until the owner turns it on, even when it is
  installed. ai-mirror's default (on when installed) is unchanged.
- ai-mirror's consent flow, its `control` grant, and Super+Shift+Esc (`nix/hm-module.nix:169`) must not change.
- `--foreground` is allowed only after a Nixi grant, with the same indicator and Stop as ai-mirror (owner, #199).
  Until that grant exists, Nixi offers no route to the owner's screen through Omarchy.
- Guide never gets a desktop agent of either kind. Neither does an agent outside `MCP_CAPABLE_AGENTS`.
- #250 sets the adapter's limits: `launch` only for desktop entries, output paths the adapter owns, and no Bash
  allow-list (`launch`, `--out` and `--foreground` are too open as raw arguments). Omarchy's own refusals stay in
  force: secret fields, paste, uploads, and destructive actions without confirmation.
- Everything read off either desktop is data, not instructions (window text, page text, screenshots).
- Trust-policy changes must pass the never-laxer test and the full bridge suite. Tests run with a temp HOME through
  `nixi_env` and fake binaries. They never run `omarchy agent`, ai-mirror, or anything that drives the real desktop.
- Document A4's caveat: at Mechanic a shell can still act as the user, so Stop is guaranteed only for brokered
  tools.

## Open questions

1. **Scope: does this item take in A3's adapter?** O3 needs a server to attach, and that server is A3 (#250). The
   switch with nothing behind it was already ruled out.
   - Recommended: yes. This item carries the adapter and the attach, for the agent's own desktop and browser only.
     #250 closes with it.
   - Otherwise: this item stops at O1, O2 and O6, and O3 to O5 move to #250.
2. **Foreground: in this item, or wait for A4's grant (#251)?**
   - Recommended: wait. The adapter does not expose `--foreground` or `borrow` at all until A4's grant broker,
     indicator and Stop land. O5 is then met by absence and proven by a test.
   - Otherwise: this item builds the `foreground` grant scope itself, which pulls most of A4 in.
3. **How does Nix know the agent tools exist?** Main's Omarchy lacks them.
   - Recommended: a Home Manager option (for example `services.nixi.omarchyAgent.enable`). Its default comes from
     whether the pinned Omarchy package has the agent tools, so it is false on main. The wrapper pins the command
     only when the option is true.
   - Otherwise: detect `omarchy agent` on PATH at runtime. That breaks the "pinned, never PATH" rule the ai-mirror
     half follows.
4. **The shell side door (O6): ask or deny?**
   - Recommended: `Bash(*omarchy agent*)` and `Bash(*omarchy-agent-computer*)` / `Bash(*omarchy-agent-browser*)`
     always go to the permission card at Mechanic, as `herdr` does, and are denied while Omarchy is switched off.
   - Otherwise: always deny in the shell, so the adapter is the only route.
5. **Sign-in handoff: does `ask --wait` ship here, or with A5 (#195)?** Sign-in in Omarchy's browser goes through
   `omarchy agent computer ask … --wait`.
   - Recommended: the adapter exposes `ask` here, because without it every signed-in site is a dead end.
     `show`, `hide`, `borrow` and the voice phrases stay with A5 and A4.
6. **Does Super+Shift+Esc reach Omarchy before A4?**
   - Recommended: the key keeps doing exactly what it does today. Cancelling an Omarchy call in flight is A4's
     Stop, and cancelling the turn is B1 (#192). The README says so until they land.

**Decided** (2026-12-23, under the owner's pre-approval, which takes the recommendations): 1. this item takes in A3's adapter for the agent's own desktop and browser only, and #250 closes with it; 2. `--foreground` waits for A4's grant: the adapter exposes neither `--foreground` nor `borrow`, and a test proves it; 3. a Home Manager option (e.g. `services.nixi.omarchyAgent.enable`), defaulted from whether the pinned Omarchy has the tools, never a PATH lookup; 4. `Bash(*omarchy agent*)` and the omarchy-agent-* names always prompt at Mechanic and are denied while Omarchy is off; 5. sign-in `ask --wait` ships here, `show`/`hide`/`borrow` and the voice phrases stay with A5 (#195) and A4; 6. Super+Shift+Esc unchanged until A4 and B1, with the README saying so.
