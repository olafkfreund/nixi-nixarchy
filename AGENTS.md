# AGENTS.md

Guide for AI agents **installing** or **changing** Nixi, the nixarchy guide card for the Omarchy
shell. Nixi's own brief for the agent inside the card is another file, `share/AGENTS.md`.

To change the code, read [CONTRIBUTING.md](CONTRIBUTING.md) (checks and house rules) and
[docs/architecture.md](docs/architecture.md). The rest of this file is for an agent told to
"install and configure this".

## Install and configure it on a system

You need no checkout: the user's own flake fetches this repository.

**Rules**

- Ask before each rebuild, shell restart, commit or push. Show the diff first, and use the rebuild
  command the user's configuration already uses.
- Never choose the trust level. Do not edit `trust` in `~/.config/omarchy/nixi.json`, and do not
  switch to Mechanic or YOLO: the user does that in the card. A new install starts at Guide, which
  changes nothing on the machine.
- Turn on an optional feature only when the user asks for it.
- Never ask for, read or copy an API key or a login. The user signs in to their agent themselves.

**1. Check the system**, from a terminal inside the desktop session.

- `omarchy plugin list` must answer. The card is part of the Omarchy shell, so without that shell
  there is nothing to draw it: stop and tell the user.
- If the list has `io.github.olafkfreund.nixi`, Nixi is already installed. If it says `enabled`,
  continue at step 4. If it is off, the user may have turned it off: ask, then run

  ```sh
  omarchy plugin enable io.github.olafkfreund.nixi
  omarchy plugin enable io.github.olafkfreund.nixi-button --section right
  ```

- Choose the way in:

| System | Way |
|---|---|
| nixarchy | Nixi is part of it and on by default. Do not import the module again; if it is missing, look for `services.nixi.enable = false` or an old nixarchy. Continue at step 3 |
| NixOS or Home Manager with the Omarchy shell | The flake, step 2 |
| Omarchy without Home Manager | The plugin manager, step 2 |

**2. Install it.**

*The flake.* In `flake.nix`:

```nix
inputs.nixi.url = "github:olafkfreund/nixi-nixarchy";
inputs.nixi.inputs.nixpkgs.follows = "nixpkgs";
```

In the user's Home Manager configuration:

```nix
{ inputs, ... }: {
  imports = [ inputs.nixi.homeModules.default ];
  services.nixi.enable = true;
}
```

`inputs` must reach that module: `extraSpecialArgs = { inherit inputs; };` in
`homeManagerConfiguration`, or `home-manager.extraSpecialArgs` when Home Manager runs inside NixOS.
In a git repository, `git add` new files or the flake does not see them. Build first and read the
warnings: an agent adapter that cannot be built is skipped with a warning, not an error. Claude's
adapter needs unfree packages allowed. Then ask to switch. The first switch turns the card and its
bar button on, once.

*The plugin manager.* Show the user both commands before you run them; the second places files
in their home directory:

```sh
omarchy plugin add https://github.com/olafkfreund/nixi-nixarchy.git --enable
~/.config/omarchy/plugins/io.github.olafkfreund.nixi/install.sh
```

It needs `node` and `fd`, and an agent adapter on `PATH`; the script says which adapters it found.

**3. Configure.** All under `services.nixi`; each change needs a rebuild. The full list is in the
[README](README.md#any-nixos--home-manager-setup--the-flake).

| Option | Default | What it does |
|---|---|---|
| `agents` | `[ "claude" "codex" ]` | Which agents to install adapters for; also `"opencode"` |
| `barWidget.enable` | `true` | The button in the bar |
| `skill.enable` | `true` | Tutor skill in `~/.claude/skills/nixi` |
| `manual.autoUpdate` | `true` | Weekly refresh of the local manuals |
| `watcher.enable` | `false` | Tips about unused features, at most one a day |
| `omarchyHooks.enable` | `false` | Welcome at first start, refresh after `omarchy update` |
| `menuEntry.enable` | `false` | "Help" in the Omarchy menu. Nix then owns `~/.config/omarchy/extensions/omarchy-menu.jsonc`: move the user's own entries to `menuEntry.extraEntries` first |
| `companion.enable` | `false` | The desktop snowflake that listens and talks; needs [its own flake](README.md#the-snowflake-companion-optional) |

With the plugin manager, use `install.sh --with-watcher`, `--with-skill` or `--with-hooks` instead.

- **A key.** Nixi binds none itself. Offer one line for `~/.config/hypr/bindings.lua`, after checking
  that the key is free: `o.bind("SUPER + H", "Nixi", "nixi")`. If the file is a link into
  `/nix/store`, edit its source in the configuration.
- **The agent.** Claude Code is the default; SUPER+, in the card picks another. It must be signed in:
  if it is not, ask the user to run `claude` once in a terminal. Codex does not work at Guide and can
  read secrets without asking at Mechanic, so say that before you suggest it.
- **Desktop control.** Nixi uses [ai-mirror](https://github.com/olafkfreund/ai-mirror) when it is
  installed. It is a separate install with its own `AGENTS.md`; offer it, do not add it unasked.

**4. Verify.**

1. `omarchy plugin list` shows `io.github.olafkfreund.nixi` as `enabled`, and
   `io.github.olafkfreund.nixi-button` too unless the user turned the button off.
2. `nixi-context "install an app"` prints an excerpt from the notes or the manual.
3. Tell the user the card will open, then run `nixi --tour`. This needs no agent and no network.
4. Ask the user to type a question, such as "how do I install an app?". The answer names nixarchy's
   own way. This step needs the agent, and it sends the question to the agent's provider.

After an upgrade the running shell keeps the old card until `omarchy restart shell`. Ask first.

Report what you changed, what you verified and what is left for the user. To take it out again, see
[Uninstall](README.md#uninstall).
