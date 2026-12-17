---
status: approved
issue: 247
spec: spec/2026-12-16-247-declarative-keys.md
coders:
  1: codex   # independent: the module change and its eval check pass on their own (`nix flake check`); Nix module logic → Codex
tiers:
  1: "standard — new Home Manager options and Lua generation in nix/hm-module.nix, with a new hm-companion-binds eval check"
  2: "light — README.md only: options table, loader line for plain Hyprland, migration note; checked by grep"
reviewers:
  - codex (plan)    # agent-team plan reviewer: step 1 is standard
  - claude (diff)   # agent-team diff reviewer: Codex implements step 1, so a fresh Claude reviews the diff
files:
  - plan/2026-12-16-247-declarative-keys.md
  - nix/hm-module.nix
  - flake.nix
  - README.md
dependencies: []
---

# Plan: Declarative autostart and keys in the Home Manager module

The approved spec, made self-contained.

**Module arguments (`nix/hm-module.nix:8`).**
- Take `options` too, with a default: `{ config, options ? { }, lib, pkgs, ... }:`. The `hm-module-eval` check
  (`flake.nix:95`) applies the module directly without `options`; the default keeps it working.
- `hasNixarchy = options ? programs.nixarchy.plugins;` (as `ai-mirror/flake.nix:299`).
- `hasAiMirror = (options ? programs.ai-mirror.enable) && config.programs.ai-mirror.enable;`

**New options under `services.nixi.companion` (`nix/hm-module.nix:137-263`).**
- `integration`: `enum [ "auto" "nixarchy" "hyprland" ]`, default `"auto"`. `auto` is `nixarchy` when `hasNixarchy`,
  else `hyprland`. An explicit `"nixarchy"` without `hasNixarchy` fails an assertion (as `ai-mirror/flake.nix:340`).
- `autostart`: `bool`, default `true`. Runs `nixi-companion show` at login.
- `keys.<name>`: each `nullOr str`; `null` turns that key off alone.

| Key | Default | Runs `nixi-companion …` |
|---|---|---|
| `toggle` | `SUPER + ALT + H` | (no argument) |
| `listen` | `SUPER + ALT + SHIFT + S` | `listen` |
| `pushToTalk` | `CTRL + ALT + SPACE` | `ptt-down` on press, `ptt-up` on release |
| `cancel` | `config.programs.ai-mirror.killSwitch` when `hasAiMirror`, else `SUPER + SHIFT + ESCAPE` | `cancel`, never `stop` |
| `sizeUp` / `sizeDown` / `sizeReset` | `SUPER + CTRL + ALT + code:21` / `:20` / `:19` | `size up` / `size down` / `size reset` |
| `textUp` / `textDown` / `textReset` | `SUPER + CTRL + ALT + SHIFT + code:21` / `:20` / `:19` | `text up` / `text down` / `text reset` |

**The generated file (inside `lib.mkIf cfg.companion.enable`, `nix/hm-module.nix:418`).**
- `xdg.configFile."hypr/nixi-companion-binds.lua"`, written only when `cfg.companion.package != null` and at least
  one line is emitted. The whole module already sits under `services.nixi.enable` (`nix/hm-module.nix:356`).
- Every string goes through `builtins.toJSON`; commands use `${package}/bin/nixi-companion`. A header says the file
  is generated and overwritten on rebuild.
- Autostart: nixarchy `o.exec_on_start(<cmd>)`; hyprland
  `hl.on("hyprland.start", function() hl.exec_cmd(<cmd>) end)`.
- Ordinary keys: nixarchy `o.bind(<key>, "Nixi: <what>", <cmd>)`; hyprland `hl.bind(<key>, hl.dsp.exec_cmd(<cmd>))`.
- Push-to-talk: nixarchy `o.bind_hold(<key>, "Nixi: talk", <ptt-down>, "Nixi: send", <ptt-up>)`
  (Omarchy `default/hypr/helpers.lua:253-262`); hyprland `hl.bind(<key>, hl.dsp.exec_cmd(<ptt-down>))` plus
  `hl.bind(<key>, hl.dsp.exec_cmd(<ptt-up>), { release = true })`, the flag already in use at
  `~/.config/hypr/bindings.lua:173`.
- Cancel, both modes: `hl.bind(<key>, hl.dsp.exec_cmd(<cancel>), { locked = true })`. Never `o.rebind`: it unbinds
  first (`helpers.lua:179-182`) and would remove ai-mirror's kill switch.
- Unchanged: `peers.json`, `shared.json`, `echoCancel`, the theme hook, `nixiCompanionRestart`, `commandDone`. The
  module never writes `bindings.lua`, `hyprland.lua` or `hyprland.conf`.

**Loading (owner decisions 2026-12-17).**
- nixarchy loads the file automatically through one optional require in its store `hyprland.lua`. That is a
  separate nixarchy issue and PR (Post-merge 1), not part of this repo's diff. It also adds `hypr.ai-mirror-binds`.
- Plain Hyprland: the README documents one line for the user's own `hyprland.lua`:
  `if package.searchpath("nixi-companion-binds", package.path) then require("nixi-companion-binds") end`.
  It tolerates an absent file (everything off) and still surfaces errors inside a present one.
- `require` caches by module name, so a hand-written `pcall(require, "hypr.nixi-companion-binds")` line and
  nixarchy's loader together load the file once.

## Done when

| Outcome | Proven by | When |
|---|---|---|
| O1 On nixarchy the companion starts at login and its keys work with no hand edits, fresh home too; plain Hyprland needs one documented line | `hm-companion-binds` (autostart lines per mode) + the nixarchy loader PR's check + p620 login with the hand-written line removed | post-merge |
| O2 Working default keys for show/hide, listen, push-to-talk on press and release, and cancel (`cancel`, never `stop`) | `hm-companion-binds` (every default key, `bind_hold`, `release = true`, `locked = true`, no `stop`) + p620 `hyprctl binds -j` and pressing each key | post-merge |
| O3 Autostart and each key are separate options that can be changed or turned off | `hm-companion-binds` (`autostart = false`, one key `null`, one key custom, all off → no file) | pre-merge |
| O4 The binds live in their own generated file; the module never writes the user's Hyprland files | `hm-companion-binds` (binds on minus binds off is exactly `hypr/nixi-companion-binds.lua`, and the protected paths are absent from `xdg.configFile` and `home.file` in both evaluations) | pre-merge |
| O5 The owner's nixos_config can drop its own file without losing a key; a migration note says how | README migration note + p620 rebuild after nixos_config drops `home.file.".config/hypr/nixi-companion-binds.lua"` | post-merge |

## Steps

1. `nix/hm-module.nix` and `flake.nix`: add the arguments, options, assertion and generated file above, and a new
   check `hm-companion-binds` next to `hm-companion-peers` (`flake.nix:117-163`) → verify by
   `nix build .#checks.x86_64-linux.hm-companion-binds` and `nix flake check`.
   Deps: none.
   Traps:
   - The existing fixture declares `programs` as one opaque option, so `options ? programs.nixarchy.plugins` is
     always false there. The new check uses its own eval helper that declares `programs.nixarchy.plugins`,
     `programs.ai-mirror.enable` and `programs.ai-mirror.killSwitch` as real nested options, and one variant without
     them, so both detection paths run.
   - Cases the check must cover, each asserting on the generated text:
     - nixarchy detected + `auto`: `o.exec_on_start(<show>)`, `o.bind`, `o.bind_hold`, cancel `hl.bind … locked = true`.
     - nixarchy detected + explicit `integration = "nixarchy"`: same `o.` output.
     - no nixarchy + explicit `integration = "nixarchy"`: the integration assertion is false (assert on its message).
     - Pairing, both modes: each default chord appears on the same generated line as its own command (for example
       `SUPER + CTRL + ALT + code:21` with `size up`, `:20` with `size down`), autostart runs `show`, and push-to-talk
       runs `ptt-down` on press and `ptt-up` on release, in that order. A table of `{ chord; command; }` in the check
       drives this, so swapping two commands fails.
     - nixarchy detected + explicit `integration = "hyprland"`: `hl.` forms only, no `o.` (so `auto` can't mask it).
     - no nixarchy + `auto`: `hl.on("hyprland.start"`, and `{ release = true }` on the `ptt-up` bind.
     - ai-mirror on with `killSwitch = "SUPER + F12"`: cancel uses it.
     - `autostart = false`; `keys.listen = null`; `keys.toggle = "SUPER + N"`: each changes alone.
     - all keys `null` and `autostart = false`: no `hypr/nixi-companion-binds.lua` attribute.
     - `companion.enable = false`: no file.
     - `package = null`: the existing assertion is false, and no file.
     - O4: `attrNames xdg.configFile` with binds on minus binds off = `[ "hypr/nixi-companion-binds.lua" ]`, and in
       both evaluations none of `hypr/bindings.lua`, `hypr/hyprland.lua`, `hypr/hyprland.conf` is in
       `xdg.configFile`, and none of `.config/hypr/bindings.lua`, `.config/hypr/hyprland.lua`,
       `.config/hypr/hyprland.conf` is in `home.file`.
     - No generated text runs `nixi-companion stop`.
   - Keep `options ? { }`: `hm-module-eval` (`flake.nix:95`) calls the module without it.
   - Never `o.rebind`. Strings only through `builtins.toJSON`.
   Skills: nix-language, home-manager.
2. `README.md`, the companion section (`README.md:89-111`): the options table with every key (`toggle`, `listen`,
   `pushToTalk`, `cancel`, `sizeUp`, `sizeDown`, `sizeReset`, `textUp`, `textDown`, `textReset`) and `autostart`,
   `integration`; that both `services.nixi.enable` and `services.nixi.companion.enable` are needed; that nixarchy
   loads the file once its nixarchy pin includes the loader; the one guarded line for plain Hyprland (above); an
   example that moves one key and turns one off; the migration note (remove your own
   `home.file.".config/hypr/nixi-companion-binds.lua"` or `xdg.configFile."hypr/nixi-companion-binds.lua"`, keep a
   hand-written `pcall(require, "hypr.nixi-companion-binds")` line until your nixarchy has the loader, move
   non-default keys to `services.nixi.companion.keys`) → verify with the section only, so other README text can't
   satisfy it:
   `sec=$(sed -n '/^#### The snowflake companion/,/^### /p' README.md); for k in toggle listen pushToTalk cancel sizeUp sizeDown sizeReset textUp textDown textReset autostart integration 'services.nixi.enable' 'services.nixi.companion.enable' 'package.searchpath("nixi-companion-binds"' 'pcall(require, "hypr.nixi-companion-binds")' 'home.file.".config/hypr/nixi-companion-binds.lua"' '= null'; do printf '%s' "$sec" | grep -qF -- "$k" || echo "missing $k"; done`
   printing nothing, then read the section against this list by hand.
   Deps: 1 (option names).
   Traps: none.
   Skills: none.

## Post-merge

1. nixarchy: open an issue and a routine single-file plan for the two optional requires in
   `pkgs/omarchy/default.nix` (after the Hyprforge line at `:2322`, same `--replace-fail` style):
   `hypr.nixi-companion-binds` and `hypr.ai-mirror-binds`. Its check: the built store `hyprland.lua` contains both
   lines. That task gets its own approvals.
2. nixoarchy-snowflake README step 4 (`README.md:126-165`): say the module generates the file, show the
   `pcall(require, "hypr.nixi-companion-binds")` line for `bindings.lua` (needed until the nixarchy loader is in
   the host's pin), and show how to change or turn off a key. Separate small PR.
3. Prerequisite, met: the cancel key needs snowflake #192's `nixi-companion cancel`. The package deployed on p620
   (nixi-companion 1.13.0, `bin/.nixi-companion-wrapped:276`) has it; confirm the pin you bump to is at or past
   snowflake `d57c56b`. Then nixos_config: bump the nixi input, delete `home.file.".config/hypr/nixi-companion-binds.lua"` from
   `hosts/common/nixos/omarchy-nixi-companion.nix:171-184` and the #192 cancel bind (the module now emits it), keep
   the `pcall` line in `~/.config/hypr/bindings.lua`. Merge via PR.
4. Deploy p620 from a clean worktree at origin/main as before (closure diff, agent-bus announce, switch), then check
   `hyprctl configerrors` is empty, `hyprctl binds -j` lists every Nixi key once, and each key works (O2, O5).
5. After the nixarchy loader reaches p620's pin: remove the hand-written `pcall` line, reload, and confirm the keys
   still load and the companion autostarts on the next login (O1).
6. razer via p620 when the owner says. p510 needs the owner's OK.

## Tests

- `nix build .#checks.x86_64-linux.hm-companion-binds` → builds.
- `nix flake check` → passes, `hm-companion-peers` and `hm-module-eval` included.
- The step 2 section loop → prints nothing.

## Rollback

- Revert the merge commit here. Before Post-merge 3 nothing changes on any host. After it, revert the nixos_config
  PR to restore its own file.

## Deviations

- Step 1: the `hm-companion-binds` check also runs `luac -p` on the nixarchy and plain-Hyprland output, so both
  modes must parse as Lua, not only match the expected strings (diff review r1 suggestion F5).
- Step 2: the migration note says an `xdg.configFile` entry gives no error (its text is joined, or a `source`
  replaces the file) and only `home.file` fails the rebuild (diff review r1 F1).

## Evidence

- 1: `nix build .#checks.x86_64-linux.hm-companion-binds --no-link` → exit 0
- 1: `nix flake check` → all checks passed (x86_64-linux; aarch64-linux omitted as incompatible)
- 1 red: `nix build .#checks.x86_64-linux.hm-companion-binds --no-link` with sizeUp running `size down` → exit 1, "nixarchy chord SUPER + CTRL + ALT + code:21 must run nixi-companion size up"
- 2: `sec=$(sed -n '/^#### The snowflake companion/,/^### /p' README.md); for k in … ; do … || echo "missing $k"; done` (the step 2 loop) → prints nothing; section read by hand against the list
- 1: `nix build .#checks.x86_64-linux.hm-companion-binds --no-link` with luac → exit 0; `nix flake check` → all checks passed
- 1 red: `nix build .#checks.x86_64-linux.hm-companion-binds --no-link` with the header comment broken to `- Generated` → exit 1, "luac: …:1: unexpected symbol near '-'"
- O3: `nix build .#checks.x86_64-linux.hm-companion-binds --no-link` → exit 0 (autostart off, listen null, custom toggle, all off → no file)
- O4: `nix build .#checks.x86_64-linux.hm-companion-binds --no-link` → exit 0 (binds on minus off = hypr/nixi-companion-binds.lua; protected paths absent in xdg.configFile and home.file)

## Review triage

- codex-plan r1: 6 findings
- codex-plan r1 F1 [blocker] O1 has no loading path on a fresh home, and the parent services.nixi.enable gate is unmentioned => fixed (spec reopened with the nixarchy loader, ae154db; step 2 documents both switches)
- codex-plan r1 F2 Migration names xdg.configFile, but the owner's config uses home.file => fixed (spec ae154db; step 2 and Post-merge 3)
- codex-plan r1 F3 Plain-Hyprland release flag left open until implementation => fixed (`{ release = true }` in spec ae154db; step 1 case)
- codex-plan r1 F4 Deploy copies an uncommitted theme file outside the reviewed commits => rejected: the copy only keeps p620's live theme unchanged (owner rule); none of this plan's checks depend on it, and Post-merge 4 no longer names it
- codex-plan r1 F5 Step 1 can pass with broken behaviour (auto only, missing guards, no O4 path-set diff, opaque programs fixture) => fixed (step 1 cases and trap)
- codex-plan r1 F6 Step 2 has no check for its deliverable => fixed (step 2 grep loop)
- codex-plan r2: 5 findings
- codex-plan r2 F1 [blocker] The documented plain-Hyprland require fails when every key and autostart is off and no file is written => fixed (spec and plan: guarded `package.searchpath` line)
- codex-plan r2 F2 [blocker] The O4 check misses a protected path written in both evaluations or through home.file => fixed (step 1 O4 case checks both interfaces in both evaluations)
- codex-plan r2 F3 Step 1 misses the explicit-nixarchy assertion and key-to-command pairing => fixed (step 1 cases: explicit nixarchy both ways, chord/command table)
- codex-plan r2 F4 The rollout drops the #192 cancel prerequisite => fixed (Post-merge 3 prerequisite; deployed nixi-companion 1.13.0 has `cancel` at bin/.nixi-companion-wrapped:276)
- codex-plan r2 F5 The README check misses required content, and Post-merge 2 contradicts the spec => fixed (step 2 section-scoped check; Post-merge 2 follows spec section 5)
- claude-diff r1: 5 findings
- claude-diff r1 F1 [blocker] README migration note says Home Manager reports a conflict, but an xdg.configFile text entry is joined silently => fixed (README migration note)
- claude-diff r1 F2 Plain-Hyprland push-to-talk release bind can be skipped when modifiers change during the hold => deferred: #253 (matches the approved plan; a fix needs bind_hold's held-state guard in plain Hyprland, untried there)
- claude-diff r1 F3 hasNixarchy checks the option is declared, not that nixarchy's Lua config is in use => rejected: the spec chose ai-mirror's detection; importing the nixarchy module means its session config is in use, and `integration` overrides it
- claude-diff r1 F4 builtins.toJSON writes control characters as \u00XX, which Lua rejects => rejected: store paths and chords never hold control characters
- claude-diff r1 F5 The check never parses the generated Lua => fixed (luac -p in hm-companion-binds)
