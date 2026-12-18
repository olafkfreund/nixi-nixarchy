---
status: approved
issue: 249
author: olafkfreund
---

# Intent: choose the desktop agent: ai-mirror, Omarchy, both or neither

## Problem

Roadmap item A2 (snowflake #199). The owner decided on 2026-12-16 that a user may enable **both** desktop agents,
ai-mirror (your own screen and signed-in apps) and Omarchy's agent tools (a hidden desktop and browser of its own),
and that Claude picks one for each task. Nothing in Nixi can express that choice today:

- The only desktop option is `services.nixi.aiMirror.package` (`nix/hm-module.nix:101-116`). It is baked into the
  wrapper as `NIXI_AI_MIRROR_COMMAND` (`nix/package.nix:21-25`, `:84-85`). Installing ai-mirror is the same thing as
  turning it on for every Mechanic session, and switching it off takes a rebuild.
- The bridge attaches ai-mirror when the command is pinned, the agent is MCP-capable and trust is not Guide
  (`bridge/trust-policy.js:285-293`, `bridge/bridge.js:44-46`, `:250`). No setting from the companion takes part.
- The companion detects ai-mirror with `shutil.which("ai-mirror")` (snowflake `app/server.py:830`). It has no list
  of installed backends from Nix and no switch in Settings.
- Nothing in this repo references Omarchy's agent tools. A1 (nixarchy #2297) was rescoped: the tools come only with
  the Omarchy that nixarchy pins. That is **edge** today (quattro 71f8737); main's v4.6.1 does not have them.

Scouted read-only on 2026-12-18: agy for the companion; a Claude explorer for this repo (Codex could not read the
raw files in its sandbox).

## Proposed outcome

- **O1.** The Home Manager module declares which desktop agents are installed (ai-mirror, Omarchy, or none), and
  the companion receives only their names, never a path or command.
- **O2.** Settings → Desktop agent shows one switch for each installed backend and nothing for one that isn't
  installed. The choice survives a restart.
- **O3.** With ai-mirror switched off, a new Mechanic session gets no ai-mirror tools, even though it is installed.
  With it on, behaviour is the same as today.
- **O4.** No setting can widen what is attached. Guide still never gets a desktop agent, nor does an agent that
  isn't verified. An unknown or malformed stored value counts as off. The never-laxer test (#258) covers the new
  input.
- **O5.** With nothing installed, or with the Omarchy-less main branch, Nixi builds and behaves as it does today.

## Affected users and systems

- nixi-nixarchy: `nix/hm-module.nix`, `nix/package.nix`, the bridge (`trust-policy.js`, `bridge.js`,
  `harness-policy.js`) and the shared settings file `~/.config/omarchy/nixi.json`.
- nixoarchy-snowflake (companion): the settings list and Settings page in `app/server.py` and
  `app/static/index.html`. A linked snowflake issue carries that half, with its own spec and plan.
- Hosts: p620 (desk check after deploy; deploying needs the owner's OK) and razer.

## Constraints

- Names only, as a closed enum (`ai-mirror`, `omarchy`), between Nix, the companion and the bridge. Executable
  paths stay pinned in the wrapper.
- Off is the safe default for anything new or unknown. ai-mirror stays on by default when it is installed, so
  today's setups do not change.
- A2 only chooses. Attaching Omarchy's tools is A3 (#250); one grant, indicator and Stop is A4 (#251). A4 gates
  turning Omarchy on for real.
- Trust-policy changes must pass the never-laxer test (#258) and the bridge's own tests. Tests run with
  `nixi_env` and never under the real HOME.

## Open questions

1. **Before A3 lands, does the Omarchy switch appear?** A switch with nothing behind it would mislead.
   Recommended: the Nix option and the enum accept `omarchy` now, but Settings shows its switch only once A3
   attaches something. Until then the companion receives the name and ignores it.
2. **When does switching ai-mirror off take effect?** Recommended: at the next session, as switching Guide→Mechanic
   does today (`bridge/bridge.js:1007-1013`). Settings says so. Detaching from a running session belongs to A4's
   Stop.
3. **Which file carries the installed names to the companion?** Recommended: a Home Manager file beside
   `nixi-companion/peers.json` (`nix/hm-module.nix:382`), for example `nixi-companion/desktop-agents.json` holding
   `["ai-mirror"]`. The companion then stops relying on `which`.
