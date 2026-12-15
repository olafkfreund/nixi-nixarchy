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
          in
          assert builtins.fromJSON json == {
            peers = [ ((builtins.head peers) // { port = 9188; }) (builtins.elemAt peers 1) ];
            token_file = "/run/agenix/tok";
          };
          assert builtins.all (a: a.assertion) ok.assertions;
          # peers without a token file must fail, and for that reason
          assert builtins.any (a: !a.assertion && pkgs.lib.hasInfix "peerTokenFile" a.message) bad.assertions;
          # no peers (every user's default): no peer assertion, no peers.json
          assert builtins.all (a: a.assertion) empty.assertions;
          assert !(empty.xdg.configFile ? "nixi-companion/peers.json");
          # a token file in the store would be world-readable: refused by the type
          assert !(builtins.tryEval (builtins.deepSeq inStore.xdg.configFile."nixi-companion/peers.json".text true)).success;
          pkgs.runCommand "nixi-hm-companion-peers" { } "touch $out";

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
