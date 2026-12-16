---
status: draft
issue: 247
author: olafkfreund
---

# Intent: Declarative autostart and keys in the Home Manager module

## Problem

Enabling `services.nixi.companion.enable = true` (`nix/hm-module.nix:118-223`, `:374-437`) installs
`nixi-companion`. It sets up the theme hook and restarts a running companion on rebuild. It sets up no autostart
and no keys.

Every user must hand-edit their Hyprland or nixarchy Lua bindings to start the companion at login and to bind
show/hide, listen and push-to-talk (`nixoarchy-snowflake/README.md:128-159`). On the owner's machines these binds
live outside this module, in nixos_config `hosts/common/nixos/omarchy-nixi-companion.nix:171-183`. That file is a
generated `nixi-companion-binds.lua` that `bindings.lua` loads with `pcall(require, ...)`.

ai-mirror already ships its binds and startup this way, from its own Home Manager options: a generated
`~/.config/hypr/ai-mirror-binds.lua` (`ai-mirror/flake.nix:363-379`).

## Proposed outcome

- **O1.** With `services.nixi.companion.enable = true` (and `package` set), the companion starts at login with no
  hand edits to `bindings.lua` or `hyprland.conf`.
- **O2.** After a rebuild, working default keys exist for:
  - show/hide;
  - listen;
  - push-to-talk, on press and on release;
  - cancel, which is `nixi-companion cancel` from nixoarchy-snowflake #192. It must not be
    `nixi-companion stop`, which kills the server.
- **O3.** Autostart and each key are separate options that can be changed or turned off.
- **O4.** The binds live in their own generated Lua file, in the ai-mirror pattern. The module never writes the
  user's own Hyprland files.
- **O5.** The owner's nixos_config can drop its own `nixi-companion-binds.lua` in favour of the module without
  losing a key. A migration note says how.

## Affected users and systems

- **Repos:**
  - olafkfreund/nixi-nixarchy: `nix/hm-module.nix`.
  - olafkfreund/nixoarchy-snowflake: README step 4.
  - The owner's nixos_config: `omarchy-nixi-companion.nix`.
- **Hosts:** p620 first. razer deploys via p620. p510 needs the owner's OK.

## Constraints

- Follow ai-mirror's generated-Lua pattern. Never take over a user-edited `bindings.lua` or `hyprland.conf`.
- Every key and autostart can be turned off on its own.
- Existing features must keep working: the theme hook, restart on rebuild, `peers.json`, `echoCancel` and
  `commandDone`.
- Today's default keys on p620 stay the same: SUPER+ALT+H for show/hide, SUPER+ALT+SHIFT+S for listen, plus the
  size and text keys.

## Open questions

- Should the module support plain Hyprland (`hl.bind`) as well as nixarchy (`o.bind`), through an `integration`
  option like ai-mirror's (`ai-mirror/flake.nix:308-312`)? Or nixarchy only?
- Should the cancel key default to ai-mirror's kill-switch key? If so, should its default come from
  `programs.ai-mirror.killSwitch` when ai-mirror is on, as #192 does in nixos_config?
