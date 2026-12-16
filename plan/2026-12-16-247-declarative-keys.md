---
status: draft
issue: 247
spec: spec/2026-12-16-247-declarative-keys.md
coders:
  1: codex   # independent: HM options, Lua generation, and flake.nix eval check pass on their own; Nix module + eval check → Codex
  2: agy     # independent: README options table and migration note are docs-only; owner asked for Codex and agy in parallel
tiers:
  1: "standard — new Home Manager options, nixarchy/hyprland Lua file generation, and hm-companion-binds eval check in flake.nix"
  2: "light — documentation only in README.md (options table and migration note)"
reviewers:
  - codex (plan)    # agent-team plan reviewer: step 1 is standard
  - claude (diff)   # agent-team diff reviewer: Codex and agy implement, so a fresh Claude reviews the diff
files:
  - plan/2026-12-16-247-declarative-keys.md
  - nix/hm-module.nix
  - flake.nix
  - README.md
dependencies: []
---

# Plan: Declarative autostart and keys in the Home Manager module

The approved spec, made self-contained:

- **Module arguments (`nix/hm-module.nix:8`).** Accept `options` as well (`{ config, options ? { }, lib, pkgs, ... }:`).
  - `hasNixarchy = options ? programs.nixarchy.plugins;` (matching `ai-mirror/flake.nix:299`).
  - `hasAiMirror = options ? programs.ai-mirror.enable && config.programs.ai-mirror.enable;`
- **New options under `services.nixi.companion` (`nix/hm-module.nix:137-263`):**
  - `integration`: `enum [ "auto" "nixarchy" "hyprland" ]`, default `"auto"` (`"nixarchy"` if `hasNixarchy`, else `"hyprland"`).
  - `autostart`: `bool`, default `true` — runs `nixi-companion show` at login.
  - `keys`: each `nullOr str` (`null` disables that key alone):
    - `toggle`: default `"SUPER + ALT + H"` → `nixi-companion`
    - `listen`: default `"SUPER + ALT + SHIFT + S"` → `nixi-companion listen`
    - `pushToTalk`: default `"CTRL + ALT + SPACE"` → `nixi-companion ptt-down` on press, `nixi-companion ptt-up` on release
    - `cancel`: default `if hasAiMirror then config.programs.ai-mirror.killSwitch else "SUPER + SHIFT + ESCAPE"` → `nixi-companion cancel` (never `stop`)
    - `sizeUp` / `sizeDown` / `sizeReset`: `"SUPER + CTRL + ALT + code:21"` / `:20` / `:19` → `nixi-companion size up|down|reset`
    - `textUp` / `textDown` / `textReset`: `"SUPER + CTRL + ALT + SHIFT + code:21"` / `:20` / `:19` → `nixi-companion text up|down|reset`
- **Generated file (`nix/hm-module.nix:418-484`).** Inside `lib.mkIf cfg.companion.enable`, write
  `xdg.configFile."hypr/nixi-companion-binds.lua"` only when `cfg.companion.package != null` and at least one line is emitted.
  - Every string goes through `builtins.toJSON`; header states the file is generated and overwritten on rebuild.
  - Autostart: nixarchy `o.exec_on_start(<cmd>)`; hyprland `hl.on("hyprland.start", function() hl.exec_cmd(<cmd>) end)`.
  - Ordinary keys (`toggle`, `listen`, `size*`, `text*`): nixarchy `o.bind(<key>, <desc>, <cmd>)`; hyprland `hl.bind(<key>, hl.dsp.exec_cmd(<cmd>))`.
  - Push-to-talk: nixarchy `o.bind_hold(<key>, "Nixi: talk", <ptt-down>, "Nixi: send", <ptt-up>)`; hyprland press + release bind (verify exact release option key against Hyprland's Lua API before writing).
  - Cancel (both modes): `hl.bind(<key>, hl.dsp.exec_cmd(<cancel>), { locked = true })` — plain `hl.bind`, never `o.rebind` (which would unbind ai-mirror's kill switch).
  - Never writes `bindings.lua` or `hyprland.conf`. Existing `peers.json`, `shared.json`, `echoCancel`, theme hook, `nixiCompanionRestart`, and `commandDone` stay unchanged.
- **Docs.** Update `README.md` in this repo with the new options and migration note; `nixoarchy-snowflake/README.md` step 4 is a separate repo and goes in Post-merge.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 With `services.nixi.companion.enable = true` (and `package` set), companion starts at login with no hand edits to `bindings.lua` or `hyprland.conf` | `hm-companion-binds` eval check (`o.exec_on_start` / `hl.on("hyprland.start", ...)`) + desk check on p620 (log out and in) | post-merge |
| O2 After a rebuild, working default keys exist for show/hide, listen, push-to-talk (press/release), and cancel (`nixi-companion cancel`, never `stop`) | `hm-companion-binds` eval check + desk check on p620 (`hyprctl binds -j` and pressing each key) | post-merge |
| O3 Autostart and each key are separate options that can be changed or turned off | `hm-companion-binds` eval check (`autostart = false`, single key `null` or custom string, all off → no file) | pre-merge |
| O4 Binds live in their own generated Lua file; the module never writes `bindings.lua` or `hyprland.conf` | `hm-companion-binds` eval check asserting only `hypr/nixi-companion-binds.lua` is added for binds | pre-merge |
| O5 Owner's `nixos_config` can drop its own `nixi-companion-binds.lua` without losing a key; migration note says how | migration note in `README.md` + desk check on p620 after `nixos_config` drops its file (no duplicate error, all keys work) | post-merge |

## Steps

1. Eval check and Home Manager module (`flake.nix`, `nix/hm-module.nix`):
   - Write `hm-companion-binds` in `flake.nix` first (next to `hm-companion-peers` at `flake.nix:117-163`) and show it failing (red):
     - Evaluate with `programs.nixarchy.plugins` present (`auto` → `nixarchy`): asserts `o.exec_on_start`, `o.bind` for toggle/listen/size*/text*, `o.bind_hold` for `ptt-down`/`ptt-up`, `hl.bind(..., { locked = true })` with `nixi-companion cancel` (and never `nixi-companion stop` or `o.rebind`), and that `bindings.lua` and `hyprland.conf` are absent.
     - Evaluate with `programs.ai-mirror = { enable = true; killSwitch = "SUPER + ALT + K"; }`: asserts `cancel` follows `killSwitch`.
     - Evaluate without `programs.nixarchy.plugins` (`auto` → `hyprland`): asserts `hl.on("hyprland.start", ...)`, `hl.bind` for ordinary keys, press+release binds for push-to-talk, and `hl.bind(..., { locked = true })` for cancel.
     - Evaluate with `autostart = false`, one key set to `null`, one key customised → asserts each changes alone; all off → `hypr/nixi-companion-binds.lua` absent.
   - `nix/hm-module.nix:8`: change module args to `{ config, options ? { }, lib, pkgs, ... }:` and compute `hasNixarchy`, `hasAiMirror`, and resolved `integration`.
   - `nix/hm-module.nix:137-263`: add `integration`, `autostart`, and `keys.*` options under `options.services.nixi.companion`.
   - `nix/hm-module.nix:418-484`: generate `xdg.configFile."hypr/nixi-companion-binds.lua"` inside `lib.mkIf cfg.companion.enable` when `cfg.companion.package != null && lines != []`.
   - Verify by `nix build .#checks.x86_64-linux.hm-companion-binds --no-link` and `nix flake check --print-build-logs`.
   Deps: none
   Traps:
   - `flake.nix:95-99` (`hm-module-eval`) calls `self.homeModules.default` without an `options` argument: keep `options ? { }` defaulted so `hm-module-eval` keeps evaluating.
   - Verify the exact plain-Hyprland Lua release bind option name (e.g. `{ release = true }`) against Hyprland's Lua API before writing that line.
   - Cancel must use plain `hl.bind` with `{ locked = true }`, never `o.rebind`, and must invoke `nixi-companion cancel`, never `stop`.
   - Ship `nixoarchy-snowflake` #192 before deploying this to p620 so `nixi-companion cancel` exists.
   Skills: none

2. Documentation and migration note (`README.md`):
   - `README.md:86-112`: add `services.nixi.companion.integration`, `autostart`, and `keys.*` to the options table and add a migration note under "The snowflake companion" explaining how configs that generate their own `hypr/nixi-companion-binds.lua` (such as `nixos_config` `omarchy-nixi-companion.nix`) should drop their own `xdg.configFile."hypr/nixi-companion-binds.lua"`, keep `pcall(require, "hypr.nixi-companion-binds")`, and set any non-default keys under `services.nixi.companion.keys`.
   - Verify by `nix flake check --print-build-logs`.
   Deps: none
   Traps: none
   Skills: none

## Post-merge

1. Follow-up docs PR in `nixoarchy-snowflake`: update `README.md:126-165` (step 4) to describe the generated file, the single `pcall(require, "hypr.nixi-companion-binds")` line, and how to override or disable keys.
2. Ensure `nixoarchy-snowflake` #192 (`nixi-companion cancel`) is merged and bumped in `nixos_config`.
3. In `nixos_config`: bump `nixi` (`nixi-nixarchy`) to the merge commit and remove the duplicate `xdg.configFile."hypr/nixi-companion-binds.lua"` from `hosts/common/nixos/omarchy-nixi-companion.nix` (keeping `pcall(require, ...)`). Open PR, wait for CI, merge.
4. Deploy p620 from a clean worktree (copy the uncommitted `~/.config/nixos` `nixarchy-theme.nix` in). Announce on the agent bus before and after.
5. Desk checks on p620:
   - **O5:** rebuild succeeds with no duplicate-file error.
   - **O1:** log out and in; companion starts automatically.
   - **O2:** `hyprctl binds -j` lists all default keys; test toggle, listen, push-to-talk, cancel, size, and text keys.
6. Tick O1, O2, and O5 on #247's issue checklist and close #247. razer follows via p620; p510 needs the owner's OK.

## Tests

- `nix build .#checks.x86_64-linux.hm-companion-binds --no-link`
- `nix flake check --print-build-logs`
- `nix shell --inputs-from . nixpkgs#nodejs -c bash -c 'cd bridge && npm ci --no-audit --no-fund && node --test ./*.test.js'`

## Rollback

- Revert the merge commit in `nixi-nixarchy`.
- Revert the `nixi` bump and restore `nixi-companion-binds.lua` in `nixos_config` `omarchy-nixi-companion.nix`.

## Deviations

None yet.

## Evidence

## Review triage
