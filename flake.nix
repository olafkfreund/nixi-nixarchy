{
  description = "Nixi — an offline-first guide, tour and AI tutor for nixarchy";

  inputs.nixpkgs.url = "github:NixOS/nixpkgs/nixos-unstable";
  # One file of it, MenuModel.js, is copied into the store at build time for
  # MenuSearch.qml. nixarchy makes this follow its own.
  inputs.omarchy = { url = "github:basecamp/omarchy/v4.6.1"; flake = false; };

  outputs = { self, nixpkgs, omarchy }:
    let
      systems = [ "x86_64-linux" "aarch64-linux" ];
      forAllSystems = f:
        nixpkgs.lib.genAttrs systems (system: f nixpkgs.legacyPackages.${system});
    in
    {
      packages = forAllSystems (pkgs: rec {
        nixi = pkgs.callPackage ./nix/package.nix { omarchySrc = omarchy; };
        default = nixi;
      });

      # The supported way in. `homeManagerModules` is the older spelling and
      # is kept as an alias so either name works.
      homeModules.default = import ./nix/hm-module.nix self;
      homeManagerModules.default = self.homeModules.default;

      devShells = forAllSystems (pkgs: {
        default = pkgs.mkShell {
          packages = with pkgs; [ python3 curl jq nixpkgs-fmt ];
          shellHook = ''
            echo "nixi dev shell — ./install.sh for an imperative install,"
            echo "                 nix build .#nixi for the packaged one."
          '';
        };
      });

      checks = forAllSystems (pkgs: {
        # QML syntax (#121): qmllint exits 255 only on a parse error. Its type
        # checks are not used -- on Conversation.qml they silently skip most of
        # the file (a loop with `continue` in a binding is one trigger), so a
        # typo'd component name passes; test_nixi.py checks packaging instead.
        qml-syntax = pkgs.runCommand "nixi-qml-syntax"
          { nativeBuildInputs = [ pkgs.qt6.qtdeclarative ]; } ''
          cd ${./.}
          for f in *.qml button/*.qml; do
            rc=0; qmllint "$f" >/dev/null 2>&1 || rc=$?
            [ "$rc" -ne 255 ] || { qmllint "$f"; echo "QML syntax error in $f"; exit 1; }
          done
          touch $out
        '';

        # Building the package runs its installCheckPhase (py_compile on every
        # program, bash -n on the launcher, and every shipped file non-empty).
        package = self.packages.${pkgs.stdenv.hostPlatform.system}.nixi;

        # The behavioural self-check: updater precedence, offline search, tour
        # and search data, portability, and the invariant that no Omarchy
        # runtime integration point was renamed. Needs git and a writable HOME.
        selfcheck = pkgs.runCommand "nixi-selfcheck"
          { nativeBuildInputs = [ pkgs.python3 pkgs.git ]; } ''
          cp -r ${./.} src && chmod -R u+w src && cd src
          export HOME=$(mktemp -d) && mkdir -p "$HOME/.cache"
          git init -q . && git add -A
          python3 tools/test_nixi.py
          touch $out
        '';

        menu-translations = pkgs.runCommand "nixi-menu-translations"
          { nativeBuildInputs = [ pkgs.python3 pkgs.quickshell ]; } ''
          export QML2_IMPORT_PATH=${pkgs.qt6.qtdeclarative}/lib/qt-6/qml
          export QT_PLUGIN_PATH=${pkgs.qt6.qtbase}/lib/qt-6/plugins
          python3 ${./tools}/menu_translation_check.py \
            --package ${self.packages.${pkgs.stdenv.hostPlatform.system}.nixi}
          touch $out
        '';

        # Replies that try to call out, drawn in real Qt against a listener on
        # loopback (#279). qtsvg, or the bridge's charts are not decoded at all.
        reply-fetch = pkgs.runCommand "nixi-reply-fetch"
          { nativeBuildInputs = [ pkgs.python3 pkgs.qt6.qtdeclarative ]; } ''
          export QML2_IMPORT_PATH=${pkgs.qt6.qtdeclarative}/lib/qt-6/qml
          export QT_PLUGIN_PATH=${pkgs.qt6.qtbase}/lib/qt-6/plugins:${pkgs.qt6.qtsvg}/lib/qt-6/plugins
          export FONTCONFIG_FILE=${pkgs.makeFontsConf { fontDirectories = [ pkgs.dejavu_fonts ]; }}
          bash ${./.}/tools/reply-fetch-check.sh
          touch $out
        '';

        # The agents default and its capability probe (#16). CI already builds
        # the module's activation package (.github/workflows/ci.yml), including
        # one configuration that sets no `agents` and so uses the default -- but
        # it only asserts that the default EVALUATES, never what it resolves to,
        # and it evaluates it with allowUnfree = false, where the old expression
        # happened to give the right answer. That is how a default that silently
        # pinned one agent fewer than asked for survived. This check asserts the
        # value, on both kinds of pkgs.
        #
        # legacyPackages cannot be reconfigured, so nixpkgs is imported twice
        # here to get a pkgs that allows unfree and one that refuses it. The
        # probe under test is the shipped nix/adapters.nix, not a copy.
        hm-module-eval =
          let
            system = pkgs.stdenv.hostPlatform.system;
            # The module's OWN default, not a copy of it: a check that asserts
            # against a literal cannot notice the default drifting, which is the
            # class of bug this is here to catch. Reading `options` needs no
            # Home Manager evaluation, so no extra flake input.
            agents = (self.homeModules.default {
              config = { };
              inherit (nixpkgs) lib;
              inherit pkgs;
            }).options.services.nixi.agents.default;
            probe = allowUnfree: import ./nix/adapters.nix {
              inherit (nixpkgs) lib;
              inherit agents;
              pkgs = import nixpkgs { inherit system; config = { inherit allowUnfree; }; };
            };
            refused = probe false;
            allowed = probe true;
          in
          assert agents == [ "claude" "codex" ];  # the default is unconditional (#16)
          assert refused.claudeAcp == null;      # unfree refused: skipped, not an eval error
          assert refused.codexAcp != null;       # ... and the free adapter is still pinned
          assert allowed.claudeAcp != null;      # unfree allowed: pinned, whatever config says
          pkgs.runCommand "nixi-hm-module-eval" { } "touch $out";

        # The wrapper decides which desktop agents the bridge can run (#249).
        # It builds the package the MODULE selects, never a direct override, so
        # an option that is not wired through fails here. Pins inherited from
        # the environment must never survive the wrapper.
        wrapper-pins =
          let
            inherit (nixpkgs) lib;
            eval = programs: extra: (lib.evalModules {
              modules = [
                self.homeModules.default
                {
                  options = {
                    assertions = lib.mkOption { type = lib.types.listOf lib.types.raw; default = [ ]; };
                    home = lib.mkOption { type = lib.types.lazyAttrsOf lib.types.raw; default = { }; };
                    inherit programs;
                    systemd = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    xdg = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.attrsOf lib.types.raw); default = { }; };
                  };
                  config._module.args.pkgs = pkgs;
                  config.services.nixi = { enable = true; agents = [ ]; };
                }
                extra
              ];
            }).config;
            noNixarchy = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
            withNixarchy = {
              bash.initExtra = lib.mkOption { type = lib.types.lines; default = ""; };
              zsh.initContent = lib.mkOption { type = lib.types.lines; default = ""; };
              nixarchy.package = lib.mkOption { type = lib.types.nullOr lib.types.package; default = null; };
            };
            # A stand-in nixarchy Omarchy: launchers in the tree, the fixture as its fetched source.
            omarchy = pkgs.runCommand "stub-omarchy" { } ''
              mkdir -p $out/share/omarchy/bin
              touch $out/share/omarchy/bin/omarchy-agent-{computer,browser}
              chmod +x $out/share/omarchy/bin/omarchy-agent-*
            '' // { src = ./nix/testdata/omarchy-agent-src; };
            plugin = cfg: "${builtins.head cfg.home.packages}/share/omarchy/plugins/io.github.olafkfreund.nixi";
            defaults = eval noNixarchy { };
            pinned = eval withNixarchy { programs.nixarchy.package = omarchy; };
            probe = ''console.log(JSON.stringify([process.env.NIXI_AI_MIRROR_COMMAND ?? null, process.env.NIXI_OMARCHY_AGENT_PATH ?? null]))'';
            installed = plugin: ''const m = await import("${plugin}/bridge/harness-policy.js"); console.log(JSON.stringify(m.installedDesktopAgents()))'';
          in
          pkgs.runCommand "nixi-wrapper-pins" { } ''
            export NIXI_AI_MIRROR_COMMAND='["/inherited/ai-mirror","mcp"]' NIXI_OMARCHY_AGENT_PATH=/inherited/omarchy
            got=$(${plugin defaults}/bridge/nixi-node -e ${lib.escapeShellArg probe})
            [ "$got" = '[null,null]' ] || { echo "module defaults: inherited pins survive the wrapper: $got"; exit 1; }
            got=$(${plugin pinned}/bridge/nixi-node -e ${lib.escapeShellArg probe})
            [ "$got" = '[null,"${omarchy}/share/omarchy"]' ] || { echo "stub nixarchy: wrong pins: $got"; exit 1; }
            got=$(${plugin defaults}/bridge/nixi-node --input-type=module -e ${lib.escapeShellArg (installed (plugin defaults))})
            [ "$got" = '[]' ] || { echo "module defaults: installedDesktopAgents() is $got, not []"; exit 1; }
            touch $out
          '';

        # The Omarchy agent option's default and assertion (#249), with stub
        # Home Manager options. Only the option and the assertions are forced.
        hm-omarchy-agent =
          let
            inherit (nixpkgs) lib;
            eval = programs: extra: (lib.evalModules {
              modules = [
                self.homeModules.default
                {
                  options = {
                    assertions = lib.mkOption { type = lib.types.listOf lib.types.raw; default = [ ]; };
                    home = lib.mkOption { type = lib.types.lazyAttrsOf lib.types.raw; default = { }; };
                    inherit programs;
                    systemd = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    xdg = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.attrsOf lib.types.raw); default = { }; };
                  };
                  config._module.args.pkgs = pkgs;
                  config.services.nixi = { enable = true; agents = [ ]; };
                }
                extra
              ];
            }).config;
            noNixarchy = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
            withNixarchy = {
              bash.initExtra = lib.mkOption { type = lib.types.lines; default = ""; };
              zsh.initContent = lib.mkOption { type = lib.types.lines; default = ""; };
              nixarchy.package = lib.mkOption { type = lib.types.nullOr lib.types.package; default = null; };
            };
            stub = src: pkgs.emptyFile // { inherit src; };
            ships = stub ./nix/testdata/omarchy-agent-src;
            lacks = stub ./nix;
            picked = cfg: cfg.services.nixi.omarchyAgent.package;
            failed = cfg: builtins.any (a: !a.assertion && lib.hasInfix "omarchyAgent.package" a.message) cfg.assertions;
            none = eval noNixarchy { };
            edge = eval withNixarchy { programs.nixarchy.package = ships; };
            main = eval withNixarchy { programs.nixarchy.package = lacks; };
            forced = eval noNixarchy {
              services.nixi = { companion.enable = false; omarchyAgent.package = lacks; };
            };
            # A package without src metadata is unavailable, not an evaluation error (diff review F7).
            bare = builtins.removeAttrs pkgs.emptyFile [ "src" ];
            nosrc = eval withNixarchy { programs.nixarchy.package = bare; };
            forcedBare = eval noNixarchy { services.nixi.omarchyAgent.package = bare; };
          in
          assert picked none == null;
          assert (picked edge).src == ships.src && (picked edge).outPath == ships.outPath;
          assert picked main == null;
          assert builtins.all (cfg: !(failed cfg)) [ none edge main ];
          assert failed forced;  # holds with the companion off (plan review F5)
          assert picked nosrc == null && !(failed nosrc);
          assert failed forcedBare;
          pkgs.runCommand "nixi-hm-omarchy-agent" { } "touch $out";

        # Companion peers (#168): evaluates the module's real config with stub
        # Home Manager options, so no extra flake input. Only the lazy values
        # under test are forced.
        hm-companion-peers =
          let
            eval = extra: (nixpkgs.lib.evalModules {
              modules = [
                (self.homeModules.default)
                ({ lib, ... }: {
                  options = {
                    assertions = lib.mkOption { type = lib.types.listOf lib.types.raw; default = [ ]; };
                    home = lib.mkOption { type = lib.types.lazyAttrsOf lib.types.raw; default = { }; };
                    programs = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    systemd = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    xdg = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.attrsOf lib.types.raw); default = { }; };  # attrsOf, as Home Manager: a mkIf false entry is absent
                  };
                  config._module.args.pkgs = pkgs;
                  config.services.nixi = {
                    enable = true;
                    companion = {
                      enable = true;
                      package = pkgs.hello;
                    } // extra;
                  };
                })
              ];
            }).config;
            peers = [
              { name = "p620"; address = "100.69.100.115"; }          # port left to its default
              { name = "razer"; address = "100.90.72.124"; port = 9200; }
            ];
            ok = eval { inherit peers; peerTokenFile = "/run/agenix/tok"; };
            bad = eval { inherit peers; };
            empty = eval { };                                       # the default: no peers
            inStore = eval { inherit peers; peerTokenFile = "/nix/store/42psygl9aaaaaaaaaaaaaaaaaaaaaaaa-tok"; };
            json = ok.xdg.configFile."nixi-companion/peers.json".text;
            visitPeers = key: [ (builtins.head peers) ((builtins.elemAt peers 1) // { visitKeyFile = key; }) ];
            visits = eval { peers = visitPeers "/run/agenix/visit"; peerTokenFile = "/run/agenix/tok"; };
            command = keys: eval { peers = [ (builtins.head peers) ((builtins.elemAt peers 1) // keys) ]; peerTokenFile = "/run/agenix/tok"; };
            commands = command { visitKeyFile = "/run/agenix/visit"; commandKeyFile = "/run/agenix/command"; };
            commandOnly = command { commandKeyFile = "/run/agenix/command"; };
            commandSame = command { visitKeyFile = "/run/agenix/visit"; commandKeyFile = "/run/agenix//visit"; };
            commandInStore = command { visitKeyFile = "/run/agenix/visit"; commandKeyFile = "/nix/store/42psygl9aaaaaaaaaaaaaaaaaaaaaaaa-key"; };
            visitInStore = eval { peers = visitPeers "/nix/store/42psygl9aaaaaaaaaaaaaaaaaaaaaaaa-key"; peerTokenFile = "/run/agenix/tok"; };
          in
          assert builtins.fromJSON json == {
            peers = [ ((builtins.head peers) // { port = 9188; }) (builtins.elemAt peers 1) ];
            token_file = "/run/agenix/tok";
          };
          assert builtins.all (a: a.assertion) ok.assertions;
          # only the peer with a key can be visited
          assert (builtins.fromJSON visits.xdg.configFile."nixi-companion/peers.json".text).peers == [
            ((builtins.head peers) // { port = 9188; })
            ((builtins.elemAt peers 1) // { visit_port = 9189; visit_key_file = "/run/agenix/visit"; })
          ];
          assert !(builtins.tryEval (builtins.deepSeq visitInStore.xdg.configFile."nixi-companion/peers.json".text true)).success;
          # ... and asked to do something only with a second key
          assert (builtins.fromJSON commands.xdg.configFile."nixi-companion/peers.json".text).peers == [
            ((builtins.head peers) // { port = 9188; })
            ((builtins.elemAt peers 1) // { visit_port = 9189; visit_key_file = "/run/agenix/visit"; command_key_file = "/run/agenix/command"; })
          ];
          assert builtins.all (a: a.assertion) commands.assertions;
          assert !(builtins.all (a: a.assertion) commandOnly.assertions);
          assert !(builtins.all (a: a.assertion) commandSame.assertions);
          assert !(builtins.tryEval (builtins.deepSeq commandInStore.xdg.configFile."nixi-companion/peers.json".text true)).success;
          # peers without a token file must fail, and for that reason
          assert builtins.any (a: !a.assertion && pkgs.lib.hasInfix "peerTokenFile" a.message) bad.assertions;
          # no peers (every user's default): no peer assertion, no peers.json
          assert builtins.all (a: a.assertion) empty.assertions;
          assert !(empty.xdg.configFile ? "nixi-companion/peers.json");
          # a token file in the store would be world-readable: refused by the type
          assert !(builtins.tryEval (builtins.deepSeq inStore.xdg.configFile."nixi-companion/peers.json".text true)).success;
          pkgs.runCommand "nixi-hm-companion-peers" { } "touch $out";

        hm-companion-binds =
          let
            inherit (nixpkgs) lib;
            package = lib.makeOverridable (_: pkgs.hello) { };
            eval = integrations: extra: (lib.evalModules {
              modules = [
                self.homeModules.default
                {
                  options = {
                    assertions = lib.mkOption { type = lib.types.listOf lib.types.raw; default = [ ]; };
                    home = lib.mkOption { type = lib.types.lazyAttrsOf lib.types.raw; default = { }; };
                    programs = {
                      bash.initExtra = lib.mkOption { type = lib.types.lines; default = ""; };
                      zsh.initContent = lib.mkOption { type = lib.types.lines; default = ""; };
                    } // lib.optionalAttrs integrations {
                      nixarchy.plugins = lib.mkOption { type = lib.types.attrs; default = { }; };
                      ai-mirror.enable = lib.mkEnableOption "ai-mirror";
                      ai-mirror.killSwitch = lib.mkOption { type = lib.types.str; default = "SUPER + F12"; };
                    };
                    systemd = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    xdg = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.attrsOf lib.types.raw); default = { }; };
                  };
                  config._module.args.pkgs = pkgs;
                  config.services.nixi = {
                    enable = true;
                    agents = [ ];
                    companion = {
                      enable = lib.mkDefault true;
                      package = lib.mkDefault package;
                    };
                  };
                }
                extra
              ];
            }).config;
            withNixarchy = eval true;
            plain = companion: eval false { services.nixi.companion = companion; };
            path = "hypr/nixi-companion-binds.lua";
            hasFile = cfg: builtins.hasAttr path cfg.xdg.configFile;
            text = cfg: cfg.xdg.configFile.${path}.text;
            lines = cfg: lib.splitString "\n" (text cfg);
            auto = withNixarchy { };
            nixarchy = withNixarchy { services.nixi.companion.integration = "nixarchy"; };
            hyprland = plain { };
            forcedHyprland = withNixarchy { services.nixi.companion.integration = "hyprland"; };
            mirror = withNixarchy {
              programs.ai-mirror = { enable = true; killSwitch = "SUPER + F12"; };
            };
            noAutostart = plain { autostart = false; };
            noListen = plain { keys.listen = null; };
            customToggle = plain { keys.toggle = "SUPER + N"; };
            off = plain {
              autostart = false;
              keys = lib.genAttrs (builtins.attrNames hyprland.services.nixi.companion.keys) (_: null);
            };
            missingPackage = plain { package = null; };
            badNixarchy = plain { integration = "nixarchy"; };
            failed = option: cfg: builtins.any
              (a: !a.assertion && lib.hasInfix "services.nixi.companion.${option}" a.message)
              cfg.assertions;
            cmd = command: builtins.toJSON ("${pkgs.hello}/bin/nixi-companion" + lib.optionalString (command != "") " ${command}");
            dispatch = command: "hl.dsp.exec_cmd(${cmd command})";
            hyprBind = chord: command: ''hl.bind(${builtins.toJSON chord}, ${dispatch command})'';
            cancel = chord: ''hl.bind(${builtins.toJSON chord}, ${dispatch "cancel"}, { locked = true })'';
            show = ''hl.on("hyprland.start", function() hl.exec_cmd(${cmd "show"}) end)'';
            ptt = "CTRL + ALT + SPACE";
            pttBind = ''hl.bind(${builtins.toJSON ptt}, function()'';
            pttParts = lib.splitString "\n  ${pttBind}" (text hyprland);
            pttFlags = "{ release = true, transparent = true, ignore_mods = true, non_consuming = true }";
            chords = [
              { chord = "SUPER + ALT + H"; command = ""; }
              { chord = "SUPER + ALT + SHIFT + S"; command = "listen"; }
              { chord = "SUPER + CTRL + ALT + code:21"; command = "size up"; }
              { chord = "SUPER + CTRL + ALT + code:20"; command = "size down"; }
              { chord = "SUPER + CTRL + ALT + code:19"; command = "size reset"; }
              { chord = "SUPER + CTRL + ALT + SHIFT + code:21"; command = "text up"; }
              { chord = "SUPER + CTRL + ALT + SHIFT + code:20"; command = "text down"; }
              { chord = "SUPER + CTRL + ALT + SHIFT + code:19"; command = "text reset"; }
            ];
            protected = [ "hypr/bindings.lua" "hypr/hyprland.lua" "hypr/hyprland.conf" ];
            untouched = cfg: builtins.all
              (name:
                !(builtins.hasAttr name cfg.xdg.configFile)
                && !(builtins.hasAttr ".config/${name}" cfg.home.file)
              )
              protected;
          in
          assert builtins.all (cfg: builtins.all (a: a.assertion) cfg.assertions) [ auto nixarchy hyprland forcedHyprland ];
          assert text nixarchy == text auto;
          assert failed "integration" badNixarchy;
          assert text forcedHyprland == text hyprland;
          assert !(lib.hasInfix "o." (text hyprland));
          assert builtins.elem "o.exec_on_start(${cmd "show"})" (lines auto);
          assert builtins.elem ''o.bind_hold(${builtins.toJSON ptt}, "Nixi: talk", ${cmd "ptt-down"}, "Nixi: send", ${cmd "ptt-up"})'' (lines auto);
          assert builtins.elem show (lines hyprland);
          assert lib.assertMsg
            (builtins.length pttParts == 3
              && lib.hasInfix "\ndo\n" (builtins.head pttParts)
              && lib.hasInfix "\n    ${pttFlags})\nend\n" (builtins.elemAt pttParts 2))
            "Hyprland push-to-talk must register two callbacks in a do block with all four release flags";
          assert builtins.all
            ({ chord, command }:
              assert lib.assertMsg
                (builtins.any
                  (line:
                    lib.hasPrefix ''o.bind(${builtins.toJSON chord}, "Nixi: '' line
                    && lib.hasSuffix '', ${cmd command})'' line
                  )
                  (lines auto)) "nixarchy chord ${chord} must run nixi-companion ${command}";
              lib.assertMsg (builtins.elem (hyprBind chord command) (lines hyprland))
                "Hyprland chord ${chord} must run nixi-companion ${command}"
            )
            chords;
          assert builtins.all (cfg: builtins.elem (cancel "SUPER + SHIFT + ESCAPE") (lines cfg)) [ auto hyprland ];
          assert lines mirror == map (line: if line == cancel "SUPER + SHIFT + ESCAPE" then cancel "SUPER + F12" else line) (lines auto);
          assert lines noAutostart == builtins.filter (line: line != show) (lines hyprland);
          assert lines noListen == builtins.filter (line: line != hyprBind "SUPER + ALT + SHIFT + S" "listen") (lines hyprland);
          assert lines customToggle == map (line: if line == hyprBind "SUPER + ALT + H" "" then hyprBind "SUPER + N" "" else line) (lines hyprland);
          assert !(hasFile off);
          assert !(hasFile (plain { enable = false; }));
          assert failed "package" missingPackage && !(hasFile missingPackage);
          assert lib.subtractLists (builtins.attrNames off.xdg.configFile) (builtins.attrNames hyprland.xdg.configFile) == [ path ];
          assert builtins.all untouched [ hyprland off ];
          assert builtins.all
            (cfg:
              !(lib.hasInfix "nixi-companion stop" (text cfg)) && !(lib.hasInfix "o.rebind" (text cfg))
            ) [ auto nixarchy hyprland forcedHyprland mirror noAutostart noListen customToggle ];
          # Both modes must be valid Lua, not just the expected strings.
          pkgs.runCommand "nixi-hm-companion-binds"
            {
              nativeBuildInputs = [ pkgs.lua5_4 ];
              nixarchyLua = text auto;
              hyprlandLua = text customToggle;
              passAsFile = [ "nixarchyLua" "hyprlandLua" ];
            } ''
            luac -p "$nixarchyLuaPath" "$hyprlandLuaPath"
            lua - "$hyprlandLuaPath" <<'LUA'
            local binds, commands = {}, {}
            hl = {
              bind = function(key, fn, opts) table.insert(binds, { key = key, fn = fn, opts = opts }) end,
              exec_cmd = function(cmd) table.insert(commands, cmd) end,
              dsp = { exec_cmd = function(cmd) return cmd end },
              on = function() end,
            }
            dofile(arg[1])

            local press, release
            for _, bind in ipairs(binds) do
              if bind.key == ${builtins.toJSON ptt} and type(bind.fn) == "function" then
                if bind.opts and bind.opts.release then
                  release = bind.fn
                else
                  press = bind.fn
                end
              end
            end
            assert(press and release, "push-to-talk callbacks must be registered")

            release()
            assert(#commands == 0, "release alone must run no commands")

            press()
            release()
            assert(#commands == 2 and commands[1] == ${cmd "ptt-down"} and commands[2] == ${cmd "ptt-up"},
              "press, release must run ptt-down then ptt-up")

            commands = {}
            press()
            release()
            release()
            assert(#commands == 2 and commands[1] == ${cmd "ptt-down"} and commands[2] == ${cmd "ptt-up"},
              "press, release, release must run ptt-up once")
            LUA
            touch $out
          '';

        hm-companion-whatsapp =
          let
            eval = package: (nixpkgs.lib.evalModules {
              modules = [
                self.homeModules.default
                ({ lib, ... }: {
                  options = {
                    assertions = lib.mkOption { type = lib.types.listOf lib.types.raw; default = [ ]; };
                    home = lib.mkOption { type = lib.types.lazyAttrsOf lib.types.raw; default = { }; };
                    programs = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    systemd = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw)); default = { }; };
                    xdg = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.attrsOf lib.types.raw); default = { }; };
                  };
                  config._module.args.pkgs = pkgs;
                  config.services.nixi.enable = true;
                  config.services.nixi.companion.whatsapp = { enable = true; inherit package; };
                })
              ];
            }).config;
            ok = eval pkgs.hello;
            bad = eval null;
            unit = ok.systemd.user.services.nixi-whatsapp;
          in
          assert builtins.all (a: a.assertion) ok.assertions;
          assert builtins.any (a: !a.assertion && pkgs.lib.hasInfix "whatsapp.package" a.message) bad.assertions;
          assert unit.Unit.Description == "Nixi WhatsApp bridge";
          assert unit.Service.ExecStart == "${pkgs.hello}/bin/nixi-whatsapp-bridge --state %S/nixi-whatsapp --run %t/nixi-whatsapp";
          assert unit.Service.StateDirectory == "nixi-whatsapp" && unit.Service.StateDirectoryMode == "0700";
          assert unit.Service.RuntimeDirectory == "nixi-whatsapp" && unit.Service.RuntimeDirectoryMode == "0700";
          assert unit.Service.UMask == "0077" && unit.Service.Restart == "on-failure" && unit.Service.NoNewPrivileges;
          assert !(unit ? Install);
          assert builtins.fromJSON ok.xdg.configFile."nixi-companion/whatsapp.json".text == {
            bridge = true;
            unit = "nixi-whatsapp.service";
          };
          pkgs.runCommand "nixi-hm-companion-whatsapp" { } "touch $out";

        # Shared settings (#99): both files, from the options only.
        hm-companion-shared =
          let
            eval = extra: (nixpkgs.lib.evalModules {
              modules = [
                (self.homeModules.default)
                ({ lib, ... }: {
                  options = {
                    assertions = lib.mkOption { type = lib.types.listOf lib.types.raw; default = [ ]; };
                    home = lib.mkOption { type = lib.types.lazyAttrsOf lib.types.raw; default = { }; };
                    programs = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    systemd = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    xdg = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.attrsOf lib.types.raw); default = { }; };
                  };
                  config._module.args.pkgs = pkgs;
                  config.services.nixi = {
                    enable = true;
                    companion = { enable = true; package = pkgs.hello; } // (extra.companion or { });
                  } // (builtins.removeAttrs extra [ "companion" ]);
                })
              ];
            }).config;
            ok = eval {
              settings = { trust = "mechanic"; model = "opus"; };
              companion.settings = { voice.speed = 1.2; };
            };
            empty = eval { };
            bad = eval { settings.trust = "root"; };
          in
          assert builtins.fromJSON ok.xdg.configFile."omarchy/nixi-shared.json".text == { trust = "mechanic"; model = "opus"; };
          assert builtins.fromJSON ok.xdg.configFile."nixi-companion/shared.json".text == { voice.speed = 1.2; };
          assert !(empty.xdg.configFile ? "omarchy/nixi-shared.json");
          assert !(empty.xdg.configFile ? "nixi-companion/shared.json");
          assert !(builtins.tryEval (builtins.deepSeq bad.xdg.configFile."omarchy/nixi-shared.json".text true)).success;
          pkgs.runCommand "nixi-hm-companion-shared" { } "touch $out";

        hm-companion-echo-cancel =
          let
            eval = extra: (nixpkgs.lib.evalModules {
              modules = [
                (self.homeModules.default)
                ({ lib, ... }: {
                  options = {
                    assertions = lib.mkOption { type = lib.types.listOf lib.types.raw; default = [ ]; };
                    home = lib.mkOption { type = lib.types.lazyAttrsOf lib.types.raw; default = { }; };
                    programs = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    systemd = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.lazyAttrsOf lib.types.raw); default = { }; };
                    xdg = lib.mkOption { type = lib.types.lazyAttrsOf (lib.types.attrsOf lib.types.raw); default = { }; };
                  };
                  config._module.args.pkgs = pkgs;
                  config.services.nixi = {
                    enable = true;
                    companion = {
                      enable = true;
                      package = pkgs.hello;
                    } // extra;
                  };
                })
              ];
            }).config;
            off = eval { };
            on = eval { echoCancel.enable = true; };
            conf = "pipewire/pipewire.conf.d/61-nixi-echo-cancel.conf";
            text = on.xdg.configFile.${conf}.text;
          in
          assert !(off.xdg.configFile ? ${conf});
          assert pkgs.lib.hasInfix "nixi-echo-cancel-source" text;
          assert pkgs.lib.hasInfix "monitor.mode = true" text;
          assert pkgs.lib.hasInfix "nofail" text;
          pkgs.runCommand "nixi-hm-companion-echo-cancel" { } "touch $out";

      });

      formatter = forAllSystems (pkgs: pkgs.nixpkgs-fmt);
    };
}
