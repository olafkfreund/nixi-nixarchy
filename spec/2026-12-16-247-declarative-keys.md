---
status: approved
issue: 247
intent: intent/2026-12-16-247-declarative-keys.md
---

# Spec: Declarative autostart and keys in the Home Manager module

## Design

Extend `nix/hm-module.nix` to generate `~/.config/hypr/nixi-companion-binds.lua` from options under
`services.nixi.companion`, following ai-mirror (`ai-mirror/flake.nix:294-380`).

### 1. Module arguments (`nix/hm-module.nix:8`)

- Take `options` as well: `{ config, options, lib, pkgs, ... }:`.
- `hasNixarchy = options ? programs.nixarchy.plugins`, as in `ai-mirror/flake.nix:299`.
- `hasAiMirror = options ? programs.ai-mirror.enable && config.programs.ai-mirror.enable`.

### 2. New options under `services.nixi.companion` (`nix/hm-module.nix:137-263`)

**`integration`.**
- `enum [ "auto" "nixarchy" "hyprland" ]`, default `"auto"`.
- `auto` means `nixarchy` when `hasNixarchy`, otherwise `hyprland` (`ai-mirror/flake.nix:300-312`).
- Owner decision 2026-12-16: both are supported.

**`autostart`.** `bool`, default `true`. It runs `nixi-companion show` at login.

**`keys`.** Each key is `nullOr str`, and `null` turns that key off on its own.

| Key | Default | Runs `nixi-companion …` |
|---|---|---|
| `toggle` | `SUPER + ALT + H` | (no argument: toggle) |
| `listen` | `SUPER + ALT + SHIFT + S` | `listen` |
| `pushToTalk` | `CTRL + ALT + SPACE` | `ptt-down` on press, `ptt-up` on release |
| `cancel` | `programs.ai-mirror.killSwitch` when ai-mirror is on, else `SUPER + SHIFT + ESCAPE` | `cancel` (from snowflake #192; never `stop`, which kills the server) |
| `sizeUp` / `sizeDown` / `sizeReset` | `SUPER + CTRL + ALT + code:21` / `:20` / `:19` | `size up` / `size down` / `size reset` |
| `textUp` / `textDown` / `textReset` | `SUPER + CTRL + ALT + SHIFT + code:21` / `:20` / `:19` | `text up` / `text down` / `text reset` |

- The defaults are today's p620 keys (nixos_config `omarchy-nixi-companion.nix:171-183`) plus the push-to-talk
  default from the README.
- The cancel key follows ai-mirror's kill switch when ai-mirror is on, so the two can't drift apart.

### 3. The generated file (`nix/hm-module.nix:418-484`)

**When it is written.**
- Inside `lib.mkIf cfg.companion.enable`, write `xdg.configFile."hypr/nixi-companion-binds.lua"`.
- Only when `package != null` and at least one line is emitted.
- Every string goes through `builtins.toJSON`.
- The header says the file is generated and is overwritten on rebuild.

**Autostart.**
- nixarchy: `o.exec_on_start(<cmd>)` (`nixoarchy-snowflake/README.md:141`).
- hyprland: `hl.on("hyprland.start", function() hl.exec_cmd(<cmd>) end)` (`ai-mirror/flake.nix:376-378`).

**Ordinary keys** (`toggle`, `listen`, `size*`, `text*`).
- nixarchy: `o.bind(<key>, <description>, <cmd>)`.
- hyprland: `hl.bind(<key>, hl.dsp.exec_cmd(<cmd>))`.

**Push-to-talk.**
- nixarchy: `o.bind_hold(<key>, "Nixi: talk", <ptt-down>, "Nixi: send", <ptt-up>)`.
  - Omarchy's helper (`default/hypr/helpers.lua:253-262`) exists because Hyprland skips a plain release bind once
    another key is released during the hold. A plain release bind would never send if you type while holding.
- hyprland: a press bind plus a release bind. The release flag name is checked against Hyprland's Lua API in the
  plan. Unverified here.

**Cancel.**
- In both modes, `hl.bind(<key>, hl.dsp.exec_cmd(<cancel>), { locked = true })`.
- It must be a plain `hl.bind`, never `o.rebind`. `rebind` unbinds first (`helpers.lua:179-182`), which would
  remove ai-mirror's kill switch.

**What is left alone.** `peers.json`, `shared.json`, `echoCancel`, the theme hook, `nixiCompanionRestart` and
`commandDone` are unchanged. The module never writes `bindings.lua` or `hyprland.conf`.

### 4. Docs and migration

- **README step 4.** `nixoarchy-snowflake/README.md:126-165` says the module generates the file, shows the one
  `pcall(require, "hypr.nixi-companion-binds")` line for `bindings.lua`, and shows how to change or turn off a key.
- **Migration note.** For configs that generate this file themselves, such as nixos_config
  `omarchy-nixi-companion.nix`:
  - remove your own `xdg.configFile."hypr/nixi-companion-binds.lua"`, or Home Manager reports a conflicting
    definition;
  - keep the `pcall(require, ...)` line;
  - set any non-default key under `services.nixi.companion.keys`.

## Alternatives rejected

- **Writing `bindings.lua` or `hyprland.conf`.** Breaks O4: users edit those by hand.
- **A systemd user service for autostart.** The companion needs the Hyprland session environment, and the launcher
  is built around `nixi-companion show` at compositor start. Lua matches ai-mirror and the README.
- **One `keys.enable` switch.** Breaks O3: you couldn't turn off or move one key alone.
- **A fixed cancel key.** It would drift from `programs.ai-mirror.killSwitch` when the user changes that.

## Risks

- **Duplicate file on p620 and razer.** Until nixos_config drops its own `nixi-companion-binds.lua`, enabling the
  binds fails Home Manager evaluation with a duplicate definition. Land the module first, then the nixos_config
  cleanup on p620, then razer via p620. p510 needs the owner's OK.
- **Plain-Hyprland release bind.** The flag name is unverified. A wrong one would leave push-to-talk stuck
  listening on plain-Hyprland setups. nixarchy uses `o.bind_hold` and isn't affected.
- **Order with #192.** Until snowflake #192 is deployed, the cancel key runs an unknown subcommand. That exits 2:
  harmless, but it doesn't cancel. Ship #192 first.

## Verification

- **O1.**
  - A Nix eval check (`hm-companion-binds` in `flake.nix`, next to `hm-companion-peers` at `flake.nix:117-163`)
    asserts that `autostart = true` emits `o.exec_on_start(... show)` for nixarchy and
    `hl.on("hyprland.start", ...)` for hyprland.
  - Desk check on p620: log out and in, and the companion starts.
- **O2.**
  - The eval check asserts the default file has every key: the six size and text keys, `ptt-down`/`ptt-up` (via
    `o.bind_hold` for nixarchy), and cancel.
  - Cancel runs `nixi-companion cancel` with `locked = true`, never `stop`, and follows `killSwitch` when ai-mirror
    is on.
  - Desk check: every key works, and `hyprctl binds -j` lists them.
- **O3.**
  - The eval check sets `autostart = false` and single keys to `null` or a custom string, and asserts each one
    changes alone.
  - With everything off, no file is written.
- **O4.** The eval check asserts that only `hypr/nixi-companion-binds.lua` is added for binds, and that
  `bindings.lua` and `hyprland.conf` are untouched.
- **O5.** Desk check on p620 after nixos_config drops its own file: the rebuild succeeds with no duplicate error,
  and every existing key still works.
