#!/usr/bin/env python3
"""One runnable check for the logic that would break silently.

    python3 tools/test_nixi.py

Covers the non-obvious parts, not the whole surface: the manual updater's
source-precedence rules, the offline search ranking, the learned-fact broker,
and the invariant that no runtime Omarchy integration point got renamed during
the fork. Everything runs offline against temp dirs -- no network, no systemd.
"""
import importlib.machinery
import importlib.util
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
# bin/ holds nixi_safeio.py, which the programs loaded below import by name: in
# every real layout it sits in their own directory, which is their sys.path[0].
# Loading them from here instead means saying where it is (#60).
sys.path.insert(0, os.path.join(ROOT, "bin"))

# Conversation.qml plus the parts split out of it (#121): the text checks below
# guard code by content, wherever in the card it now lives.
CARD_PARTS = ("Conversation.qml", "ScrollPhysics.qml", "WindowShortcuts.qml",
              "FilePreview.qml", "InlineResults.qml")


def card_source():
    return "\n".join(open(os.path.join(ROOT, f)).read() for f in CARD_PARTS)


def load(name, path):
    # Dropping the cached nixi_safeio makes the loaded program re-import it, so
    # its $HOME anchor is recomputed against the environment this call is made
    # in. Tests that install into a fake HOME rely on that, and used to get it
    # for free when every program carried its own copy of the helpers (#60).
    sys.modules.pop("nixi_safeio", None)
    spec = importlib.util.spec_from_loader(
        name, importlib.machinery.SourceFileLoader(name, os.path.join(ROOT, path)))
    m = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(m)
    return m


# Mentioning pacman/AUR to say they do NOT work here is correct and wanted;
# telling the user to reach for them is the regression worth catching.
ARCH_RECOMMENDATIONS = ("Install \u2192 AUR", "Install -> AUR", "pacman -S",
                        "yay -S", "from the AUR", "AUR for community")


def _recommends_arch(text):
    return [p for p in ARCH_RECOMMENDATIONS if p in text]


def test_updater_precedence():
    """nixarchy must own a slug; omarchy may only backfill. And only real
    manual pages count as pages."""
    up = load("up", "bin/nixi-update-manual")
    nix, oma = up.SOURCES
    assert nix["repo"] == "olafkfreund/nixarchy", "nixarchy must be fetched FIRST"
    assert oma["repo"] == "omacom/omarchy-site"

    # markdown source: docs/manual/<slug>.md, nothing deeper, nothing else
    s = up._slug_of
    assert s("docs/manual/gaming.md", "docs/manual", "md") == "gaming"
    assert s("docs/manual/img/x.md", "docs/manual", "md") is None, "no subdirs"
    assert s("docs/manual/_config.yml", "docs/manual", "md") is None
    # html source: manual/<slug>/index.html at exactly depth 1
    assert s("manual/hotkeys/index.html", "manual", "html") == "hotkeys"
    assert s("manual/a/b/index.html", "manual", "html") is None
    assert s("manual/hotkeys/other.html", "manual", "html") is None
    # slugs are constrained (they become filenames)
    assert s("docs/manual/../evil.md", "docs/manual", "md") is None
    assert s("docs/manual/UPPER.md", "docs/manual", "md") is None
    print("  ok  updater precedence + slug filtering")


def test_local_search():
    """The offline tier must find a bundled fact and must stay silent on
    nonsense rather than returning a bad match."""
    data = tempfile.mkdtemp()
    conf = tempfile.mkdtemp()
    try:
        shutil.copy(os.path.join(ROOT, "share/KNOWLEDGE.md"), conf)
        os.environ["NIXI_DATA"], os.environ["NIXI_DIR"] = data, conf
        # The overlay's grounding CLI.
        srv = load("srv", "bin/nixi-context")
        srv._keybinds = lambda: ""          # no subprocesses in a test

        hit = srv.local_answer("how do I install an app")
        assert hit and "nixarchy apply" in hit, hit
        # "there is no AUR" is the right thing to say; RECOMMENDING it is not.
        assert not _recommends_arch(hit), hit

        assert srv.local_answer("zzzz qqqq wwww") is None, "should not force a match"
        print("  ok  offline search finds NixOS install answer, stays silent otherwise")
    finally:
        shutil.rmtree(data, ignore_errors=True)
        shutil.rmtree(conf, ignore_errors=True)


def test_no_runtime_rename():
    """The fork renamed branding only. If any of these ever disappears, the
    widget silently stops talking to the desktop."""
    files = _tracked()
    # docs/FORK.md records the old names on purpose; this file spells them
    # out as search needles. Neither is shipped branding.
    SKIP = ("docs/FORK.md", "flake.lock", "tools/test_nixi.py", "intent/", "spec/", "plan/")
    blob = ""
    for f in files:
        if f.endswith((".png", ".gif", ".jpg")) or f.startswith(SKIP):
            continue
        try:
            blob += open(os.path.join(ROOT, f), encoding="utf-8", errors="replace").read()
        except OSError:
            pass
    # The config-editor launch and the theme file were the old widget's own
    # integration points and went with it (plan step 16); the card uses
    # Omarchy's theme through qs.Commons instead.
    for token in ("omarchy menu keybindings --print", "omarchy-launch-webapp",
                  "omarchy-launch-or-focus",
                  # the overlay's own: how nixi and the button reach the card,
                  # and where the menu model and data live
                  "omarchy-shell shell toggle", "omarchy-shell shell summon",
                  "share/omarchy/shell/plugins/menu/MenuModel.js", "OMARCHY_PATH",
                  "omarchy-notification-send", ".config/omarchy/defaults/agent",
                  ".config/omarchy/extensions/omarchy-menu.jsonc"):
        assert token in blob, "runtime integration point lost in the rename: " + token
    # Each entry point reaches the card itself; one file mentioning the call
    # must not cover for another that lost it.
    for f, calls in (("bin/nixi", ("omarchy-shell shell toggle", "omarchy-shell shell summon")),
                     ("button/BarWidget.qml", ("omarchy-shell shell toggle",))):
        text = open(os.path.join(ROOT, f)).read()
        for call in calls:
            assert call in text, "%s no longer calls %s" % (f, call)
    # ...and none of the old branding survived
    for stale in ("omarchy-help", "OMARCHY_HELP", "X-Archy-Token"):
        assert stale not in blob, "stale branding still present: " + stale
    print("  ok  omarchy runtime integration intact, old branding gone")


def test_units_have_a_nixos_path():
    """systemd user units start with a bare PATH. NixOS keeps essentially
    nothing in /usr/bin, so an Arch-shaped PATH makes the /usr/bin/env
    shebang fail with status 127 and the service never starts."""
    import glob
    for unit in glob.glob(os.path.join(ROOT, "systemd", "*.service")):
        text = open(unit).read()
        line = next((l for l in text.splitlines()
                     if l.startswith("Environment=PATH=")), None)
        assert line, os.path.basename(unit) + " sets no PATH"
        assert "/run/current-system/sw/bin" in line or "/etc/profiles" in line, \
            "%s has no NixOS path: %s" % (os.path.basename(unit), line)
    print("  ok  systemd units carry a NixOS-usable PATH")


def test_faq_schema():
    """The card's search rows render e.cat / e.q / e.a as strings."""
    faq = json.load(open(os.path.join(ROOT, "share/faq.json")))
    assert faq and all(
        set(e) == {"cat", "q", "a"} and all(isinstance(v, str) and v for v in e.values())
        for e in faq), "faq.json does not match what the card renders"
    joined = json.dumps(faq)
    assert "nixarchy apply" in joined
    assert not _recommends_arch(joined), "FAQ recommends Arch package management"
    print("  ok  faq schema + NixOS-correct install answer")


def test_tour_and_learning_data():
    """The overlay reads the tour and learning path from share/*.json. Every
    step must be a matcher Tour.qml understands, and none may wait for the old
    browser widget -- the overlay has no 127.0.0.1 window, so such a step would
    never complete."""
    tour = json.load(open(os.path.join(ROOT, "share", "tour.json")))
    learn = json.load(open(os.path.join(ROOT, "share", "learn.json")))
    raw = open(os.path.join(ROOT, "share", "tour.json")).read()
    assert "127.0.0.1" not in raw, "a tour step still waits for the browser widget"

    known = {"event", "check", "self", "classAny", "dataContainsAny"}
    for i, step in enumerate(tour["steps"]):
        assert isinstance(step.get("text"), str) and step["text"].strip(), f"step {i} has no text"
        assert isinstance(step.get("count"), int) and step["count"] >= 1, f"step {i} count"
        m = step.get("match") or {}
        assert set(m) <= known, f"step {i} uses an unknown matcher key: {set(m) - known}"
        assert len({"event", "check", "self"} & set(m)) == 1, f"step {i} needs exactly one of event/check/self"
        if "classAny" in m or "dataContainsAny" in m:
            assert "event" in m, f"step {i}: classAny/dataContainsAny only qualify an event"
        if "check" in m:
            assert m["check"] == "defaultAgent", f"step {i}: unknown check {m['check']}"
        if "self" in m:
            assert m["self"] == "opened", f"step {i}: unknown self matcher {m['self']}"
    assert tour["steps"][-1]["match"] == {"self": "opened"}, "the last step must complete on summon"

    # The card renders CommonMark: a lone \n is a space, and a plain line after
    # a bullet joins that bullet ("try it Bonus: ..."). Only a list item may
    # follow a single newline.
    for i, step in enumerate(tour["steps"]):
        assert not re.search(r"(?<!\n)\n(?!\n|- )", step["text"]), \
            f"step {i}: a single newline collapses in the card; use a blank line"

    # Google Chrome is p620's default browser; the old matcher missed it.
    browser = next(s["match"] for s in tour["steps"] if "dataContainsAny" in s["match"])
    assert "chrome" in browser["dataContainsAny"], "the browser step cannot complete in Chrome"

    ids = [t["id"] for t in learn["topics"]]
    assert len(ids) == len(set(ids)), "duplicate learning topic ids"
    print("  ok  tour and learning data are valid and never wait for the old widget")


def _tracked():
    return subprocess.run(["git", "ls-files"], cwd=ROOT, capture_output=True,
                          text=True, check=True).stdout.split()


def test_rebrand_is_complete():
    """omarchy-ask's own names must not survive the rebrand (plan step 3).
    docs/FORK.md and LICENSE record the origin; intent/spec/plan discuss it."""
    allowed = ("docs/FORK.md", "LICENSE", "intent/", "spec/", "plan/", "tools/test_nixi.py")
    pattern = re.compile(r"[Oo]marchy [Aa]sk|clickety-clacks\.ask|ask\.json|\bASK_")
    for f in _tracked():
        if f.startswith(allowed) or f.endswith((".png", ".gif", ".jpg")):
            continue
        text = open(os.path.join(ROOT, f), encoding="utf-8", errors="replace").read()
        m = pattern.search(text)
        assert not m, "omarchy-ask branding survives in %s: %r" % (f, m.group(0))
    print("  ok  no omarchy-ask branding outside the fork record")


def test_qml_is_portable():
    """The card must run from any plugin directory -- a store path, a test id
    -- and on NixOS (plan step 4)."""
    for f in [f for f in _tracked() if f.endswith(".qml")]:
        text = open(os.path.join(ROOT, f)).read()
        assert "/usr/share/omarchy" not in text, f + " reads Arch's /usr/share/omarchy"
        assert not re.search(r"plugins/io\.github\.olafkfreund\.nixi[^\"]*/bridge", text), \
            f + " hard-codes the bridge under one plugin id; use bridgeScript()"
    menu = open(os.path.join(ROOT, "MenuSearch.qml")).read()
    assert 'Quickshell.env("OMARCHY_PATH")' in menu, "menu data no longer comes from OMARCHY_PATH"
    print("  ok  QML has no Arch paths and no hard-coded plugin location")


def test_lock_bundles_no_adapter():
    """Adapters come from the user's system, never node_modules: upstream's
    npm copies ship non-free SDK binaries past Nix's license check (step 5)."""
    lock = json.load(open(os.path.join(ROOT, "bridge", "package-lock.json")))
    for name in lock.get("packages", {}):
        for banned in ("@anthropic-ai/", "@openai/", "claude-agent-acp", "codex-acp"):
            assert banned not in name, "bridge lock bundles %s (%s)" % (banned, name)
    print("  ok  the bridge lock bundles no agent adapter")


def test_old_widget_stays_gone():
    """The browser widget, its server and voice input were removed (plan step
    16). Only the fork record and the intent/spec/plan prose may name them.

    This is a dead-feature drift guard, not migration code: seven of its seven
    patterns are the removed voice and browser-widget surface, and this is one of
    only two invariants of its class in the tree
    (spec/2026-09-24-56-drift-traps.md). The `ui.html` alternative dropped out
    with #35, which removed the last code allowed to name it."""
    allowed = ("docs/FORK.md", "intent/", "spec/", "plan/", "tools/test_nixi.py")
    pattern = re.compile(r"/voice|/listen/|pw-record|whisper|NIXI_WHISPER|8642|X-Nixi-Token")
    for f in _tracked():
        if f.startswith(allowed) or f.endswith((".png", ".gif", ".jpg")):
            continue
        text = open(os.path.join(ROOT, f), encoding="utf-8", errors="replace").read()
        m = pattern.search(text)
        assert not m, "the old widget is back in %s: %r" % (f, m.group(0))
    print("  ok  the old widget, server and voice input stay gone")


def test_menu_icon_migration():
    """The icon change has to reach machines that already have a Help entry.
    merge_menu leaves an existing entry alone, so it would otherwise only ever
    land on fresh installs -- but nixi's own pre-0.11 icon is migrated, and a
    matching glyph on somebody else's row is not."""
    OLD, NEW = "\U000f0625", "\U000f0674"
    root = tempfile.mkdtemp()
    home = os.environ.get("HOME")
    try:
        # install.py anchors every write at $HOME and refuses paths outside it,
        # so the fake home has to be in place before the module is loaded.
        os.environ["HOME"] = root
        nixi_install = load("nixi_install", "install.py")
        ext = os.path.join(root, ".config", "omarchy", "extensions")
        os.makedirs(ext, mode=0o700, exist_ok=True)

        class Jail:
            def __init__(self):
                self.written = {}

            def place(self, _d, name, data):
                self.written[name] = data.decode()

        def run(text):
            open(os.path.join(ext, "omarchy-menu.jsonc"), "w").write(text)
            j = Jail()
            nixi_install.merge_menu(j)
            return j.written.get("omarchy-menu.jsonc")

        out = run('{\n  "help": {"icon": "%s", "label": "Help", "action": "nixi"}\n}\n' % OLD)
        assert out and NEW in out and OLD not in out, "an existing Help entry kept the old icon"

        out = run('{\n  "help": {"icon": "%s", "label": "Ayuda", "action": "nixi"}\n}\n' % OLD)
        assert "Ayuda" in out, "a user's own label was discarded by the migration"

        out = run('{\n  "help": {"icon": "%s", "label": "Help"},\n  "docs": {"icon": "%s"}\n}\n' % (OLD, OLD))
        assert out.count(NEW) == 1 and out.count(OLD) == 1, "a glyph outside the help entry was rewritten"

        assert run('{\n  "help": {"icon": "X", "label": "Help"}\n}\n') is None, \
            "an entry nixi did not write was rewritten"
        print("  ok  an existing Help entry is migrated to sparkles, and only it")
    finally:
        if home is not None:
            os.environ["HOME"] = home
        shutil.rmtree(root, ignore_errors=True)


def test_enable_card():
    """The card is enabled once per home (nixarchy#709), without ever costing
    the user their bar: a user shell.json REPLACES Omarchy's defaults, so the
    file is only ever extended, or created whole from the defaults."""
    script = os.path.join(ROOT, "nix", "enable-card.py")
    card, button = "io.github.olafkfreund.nixi", "io.github.olafkfreund.nixi-button"
    root = tempfile.mkdtemp()
    try:
        defaults = os.path.join(root, "defaults.json")
        json.dump({"version": 1, "idle": {"x": 1}, "bar": {"layout": {"left": [{"id": "a"}], "center": [{"id": "b"}], "right": []}}, "plugins": []},
                  open(defaults, "w"))

        def case(name, config=None, raw=None, marker=False, with_defaults=True):
            d = os.path.join(root, name)
            os.makedirs(d)
            path, mark = os.path.join(d, "shell.json"), os.path.join(d, "state", "enabled-once")
            if raw is not None:
                open(path, "w").write(raw)
            elif config is not None:
                json.dump(config, open(path, "w"), indent=2)
            if marker:
                os.makedirs(os.path.dirname(mark))
                open(mark, "w").write("x")
            before = open(path).read() if os.path.exists(path) else None
            out = subprocess.run([sys.executable, script, path, mark, card, button]
                                 + ([defaults] if with_defaults else []),
                                 capture_output=True, text=True, check=True).stdout
            after = json.load(open(path)) if os.path.exists(path) and raw is None or (raw is not None and before != open(path).read()) else None
            return path, mark, before, after, out

        user = {"version": 1, "idle": {"keep": True}, "bar": {"layout": {"left": [], "center": [{"id": "clock"}], "right": []}}, "plugins": [{"id": "vimarchy"}]}

        path, mark, _, after, _ = case("nowhere", json.loads(json.dumps(user)))
        assert {"id": card} in after["plugins"] and {"id": "vimarchy"} in after["plugins"], after
        assert after["idle"] == {"keep": True} and {"id": "clock"} in after["bar"]["layout"]["center"], "other keys lost"
        assert {"id": button} in after["bar"]["layout"]["center"] and os.path.exists(mark)

        old = json.loads(json.dumps(user)); old["bar"]["layout"]["right"] = [{"id": card}]
        _, _, _, after, out = case("in-bar", old)
        assert {"id": card} in after["plugins"] and {"id": card} not in after["bar"]["layout"]["right"], "0.9 bar slot not moved"
        assert "moved" in out

        done = json.loads(json.dumps(user)); done["plugins"].append({"id": card}); done["bar"]["layout"]["center"].append({"id": button})
        path, mark, before, _, _ = case("already", done)
        assert open(path).read() == before and os.path.exists(mark), "an enabled card was rewritten"

        turned_off = json.loads(json.dumps(user))
        path, mark, before, _, _ = case("marker", turned_off, marker=True)
        assert open(path).read() == before, "a card the user turned off was re-enabled"

        path, mark, _, after, _ = case("missing")
        assert after["idle"] == {"x": 1} and after["bar"]["layout"]["left"] == [{"id": "a"}], "not created from the defaults"
        assert {"id": card} in after["plugins"] and after["version"] == 1

        path, mark, _, _, out = case("missing-no-defaults", with_defaults=False)
        assert not os.path.exists(path) and not os.path.exists(mark) and "Setup > Plugins" in out, "a bare shell.json would replace the whole bar"

        for name, raw in (("broken", "{not json"), ("unversioned", json.dumps({"plugins": []}))):
            path, mark, before, _, out = case(name, raw=raw)
            assert open(path).read() == before and not os.path.exists(mark), name + " file was edited"

        # ---- #55 -------------------------------------------------------
        # A malformed Omarchy defaults file is not the user's doing and must
        # never fail their rebuild: return 0, write nothing, say what to do.
        bad = os.path.join(root, "bad-defaults.json")
        open(bad, "w").write("{not json")
        d = os.path.join(root, "bad-src"); os.makedirs(d)
        path, mark = os.path.join(d, "shell.json"), os.path.join(d, "state", "m")
        run = subprocess.run([sys.executable, script, path, mark, card, button, bad],
                             capture_output=True, text=True)
        assert run.returncode == 0, "a malformed defaults file failed the activation"
        assert not os.path.exists(path) and "Setup > Plugins" in run.stdout, run.stdout

        # An unreadable argv, a missing argument, anything at all: still 0.
        run = subprocess.run([sys.executable, script], capture_output=True, text=True)
        assert run.returncode == 0 and "could not enable the card" in run.stdout, run.stdout

        # barWidget.enable off, then on: the button must appear the second time.
        # It was one-shot -- the marker was checked before the ids were looked at.
        d = os.path.join(root, "button-later"); os.makedirs(d)
        path, mark = os.path.join(d, "shell.json"), os.path.join(d, "state", "m")
        json.dump(json.loads(json.dumps(user)), open(path, "w"), indent=2)
        base = [sys.executable, script, path, mark, card]
        subprocess.run(base + [""], check=True, capture_output=True)
        after = json.load(open(path))
        assert {"id": card} in after["plugins"] and {"id": button} not in after["bar"]["layout"]["center"]
        subprocess.run(base + [button], check=True, capture_output=True)
        after = json.load(open(path))
        assert {"id": button} in after["bar"]["layout"]["center"], "barWidget.enable is still one-shot"

        # The backup holds the bytes from BEFORE nixi first wrote, and is
        # written once -- not overwritten with a copy nixi itself produced.
        backup = path + ".bak-nixi"
        assert os.path.exists(backup), "no backup was written"
        assert json.loads(open(backup).read()) == user, "backup is not the original"

        # A legacy marker means the card was handled. It must NOT be read as
        # "nothing done": that would re-enable a card the user turned off.
        d = os.path.join(root, "legacy-off"); os.makedirs(d)
        path, mark = os.path.join(d, "shell.json"), os.path.join(d, "state", "m")
        off = json.loads(json.dumps(user))
        json.dump(off, open(path, "w"), indent=2)
        os.makedirs(os.path.dirname(mark))
        open(mark, "w").write("enabled once; delete to let nixi enable the card again\n")
        before = open(path).read()
        subprocess.run([sys.executable, script, path, mark, card, button], check=True, capture_output=True)
        assert open(path).read() == before, "a legacy marker re-enabled a card the user turned off"

        # ...but with the card still ON, a legacy marker plus a newly requested
        # button does add the button. That is the #55 fix for existing machines.
        d = os.path.join(root, "legacy-on"); os.makedirs(d)
        path, mark = os.path.join(d, "shell.json"), os.path.join(d, "state", "m")
        on = json.loads(json.dumps(user)); on["plugins"].append({"id": card})
        json.dump(on, open(path, "w"), indent=2)
        os.makedirs(os.path.dirname(mark))
        open(mark, "w").write("enabled once; delete to let nixi enable the card again\n")
        subprocess.run([sys.executable, script, path, mark, card, button], check=True, capture_output=True)
        assert {"id": button} in json.load(open(path))["bar"]["layout"]["center"], \
            "a legacy marker blocked the button for a card that is on"

        # NOT covered by a test: the mtime re-check before atomic_write. It
        # needs a write landing between two syscalls inside the script, which a
        # subprocess test cannot interleave. Verified by reading the code only.

        d = os.path.join(root, "linked"); os.makedirs(d)
        real = os.path.join(root, "real.json"); json.dump(user, open(real, "w"))
        os.symlink(real, os.path.join(d, "shell.json"))
        subprocess.run([sys.executable, script, os.path.join(d, "shell.json"), os.path.join(d, "m"), card, button], check=True, capture_output=True)
        assert json.load(open(real)) == user, "wrote through a symlinked shell.json"
        assert os.path.islink(os.path.join(d, "shell.json")), "replaced a symlinked (dotfile-managed) shell.json with a file"
        print("  ok  the card is enabled once, and shell.json is only ever extended")
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_nixi_launcher():
    """`nixi` must never silently do nothing: the shell accepts a toggle for a
    plugin that is not enabled and returns 0 (nixarchy#709)."""
    card = "io.github.olafkfreund.nixi"
    root = tempfile.mkdtemp()
    try:
        def run(plugins_json, answers=True, args=()):
            d = tempfile.mkdtemp(dir=root)
            log = os.path.join(d, "calls")
            open(os.path.join(d, "omarchy-shell"), "w").write(
                "#!/bin/sh\n"
                'echo "shell $*" >> "%s"\n' % log
                + ('[ "$2" = listPlugins ] && { cat <<\'EOF\'\n%s\nEOF\n exit 0; }\n' % plugins_json if answers
                   else '[ "$2" = listPlugins ] && { echo "omarchy-shell is not responding" >&2; exit 1; }\n')
                + "exit 0\n")
            open(os.path.join(d, "omarchy-notification-send"), "w").write(
                '#!/bin/sh\necho "notify $*" >> "%s"\n' % log)
            for f in ("omarchy-shell", "omarchy-notification-send"):
                os.chmod(os.path.join(d, f), 0o755)
            # Stubs first, then the inherited PATH: a fixed host PATH has no bash
            # inside the Nix build sandbox (flake check).
            r = subprocess.run(["bash", os.path.join(ROOT, "bin", "nixi"), *args], capture_output=True, text=True,
                               env={"PATH": d + ":" + os.environ.get("PATH", ""), "HOME": d})
            calls = open(log).read() if os.path.exists(log) else ""
            return r, calls

        on = '[{"id":"%s","name":"Nixi","kinds":["overlay"],"enabled":true,"active":false}]' % card
        off = '[{"id":"%s","name":"Nixi","kinds":["overlay"],"enabled":false,"active":false},' \
              '{"id":"%s-button","name":"Nixi button","kinds":["bar-widget"],"enabled":true}]' % (card, card)
        missing = '[{"id":"vimarchy","enabled":true}]'

        r, calls = run(on)
        assert r.returncode == 0 and "shell toggle %s" % card in calls and "notify" not in calls, (r, calls)
        r, calls = run(on, args=("--tour",))
        assert r.returncode == 0 and "shell summon %s" % card in calls, calls
        for name, payload in (("disabled", off), ("missing", missing)):
            r, calls = run(payload)
            assert r.returncode == 1, name
            assert "toggle" not in calls, name + ": toggled a card that is off"
            assert "notify" in calls and "Setup > Plugins" in r.stderr, name + ": failed silently"
        r, calls = run(on, answers=False)
        assert r.returncode == 1 and "toggle" not in calls and "not answering" in r.stderr, (r.stderr, calls)
        # --ask summons (never toggles) with the question as JSON the card can
        # parse back exactly, quotes, backslash, newline and tab included (nixi#37).
        question = 'say "hi" \\ back\nnow\tthen'
        r, calls = run(on, args=("--ask", question))
        marker = "shell summon %s " % card
        summons = [l.partition(marker)[2] for l in calls.splitlines() if marker in l]
        assert r.returncode == 0 and len(summons) == 1 and "toggle" not in calls, (r, calls)
        assert json.loads(summons[0]) == {"action": "ask", "prompt": question}, summons[0]
        r, calls = run(off, args=("--ask", "x"))
        assert r.returncode == 1 and "summon" not in calls, (r, calls)
        r, calls = run(on, args=("--ask",))
        assert r.returncode == 64 and "summon" not in calls, (r, calls)
        print("  ok  nixi explains a card that is off instead of doing nothing")
        print("  ok  nixi --ask hands the card a question as exact JSON")
    finally:
        shutil.rmtree(root, ignore_errors=True)


def test_nixi_rows_are_searchable():
    """The FAQ, the tour and the learning path are reachable from the card's
    search, not only as typed commands -- and an FAQ answer is shown in the
    card rather than launching something."""
    menu = open(os.path.join(ROOT, "MenuSearch.qml")).read()
    card = card_source()
    assert "share/faq.json" in menu, "the FAQ is not loaded into the search"
    for flag in ("isNixiFaq", "isNixiAction"):
        assert flag in menu, "search has no %s row" % flag
    assert "lastRunKeepsOpen = true" in menu.split("if (row.isNixiFaq)")[1][:400], \
        "answering an FAQ closes the card"
    assert "onFaqAnswered" in card and "onNixiActionRequested" in card, \
        "the card ignores its own search rows"
    # Called the old way on quattro, matchesQuery matches nothing and the menu
    # rows vanish from the search without an error.
    assert 'MenuModel.matchesQuery(root.items, entry, text, visible, "root")' in menu \
        and "MenuModel.matchesQuery(entry, text, visible)" in menu, \
        "the search calls matchesQuery with one Omarchy's arguments only"
    # A model declared by id is not a property of root: `root.<id>` is
    # undefined at runtime, and the handler throws (#19). Split-out parts
    # reach root as `conversation` (#121).
    for model in re.findall(r"ListModel\s*\{\s*id:\s*(\w+)", card):
        for via in ("root", "conversation"):
            assert "%s.%s" % (via, model) not in card, \
                "the card reaches ListModel %r as %s.%s, which is undefined" % (model, via, model)
    print("  ok  FAQ, tour and learn are searchable from the card")


def test_prefers_nixarchy_plugins():
    """Nixi leads with nixarchy's own panels for the five jobs they exist for,
    and checks each is on before recommending it (#23)."""
    ids = ("nixarchy.pkg", "nixarchy.devenv", "nixarchy.microvm",
           "nixarchy.podman", "nixarchy.distrobox")
    knowledge = open(os.path.join(ROOT, "share/KNOWLEDGE.md")).read()
    missing = [i for i in ids if i not in knowledge]
    assert not missing, f"KNOWLEDGE.md does not name {missing}"
    assert "nixarchy-plugin --enabled" in knowledge, "KNOWLEDGE.md has no live check"

    skill = open(os.path.join(ROOT, "skills/nixi/SKILL.md")).read()
    assert "Prefer nixarchy's own tools" in skill, "the skill has no prefer-the-panel step"
    assert "nixarchy-plugin" in skill, "the skill never checks a plugin"
    assert "nixarchy-plugin --enabled" in open(os.path.join(ROOT, "share/CLAUDE.md")).read()

    faq = {e["q"]: e["a"] for e in json.load(open(os.path.join(ROOT, "share/faq.json")))}
    for q in ("Run a container", "Software that only ships for Ubuntu or Arch",
              "Try something in a throwaway VM"):
        assert q in faq, f"FAQ has no entry {q!r}"
    vm = faq["Try something in a throwaway VM"]
    # Phrases that tie each setting to its effect, so opposite advice fails (#238 review).
    for fact in ("--share", "read-only by default", "temporary layer", "vanish when it stops",
                 ":rw at the end (…:/work:rw) to write through", "Up to four shares",
                 "your home directory itself", "are refused", "set readOnly = false on any share its VM must write through",
                 "~/.ssh", "~/.gnupg", "~/.config/op", "~/.password-store", "/run/agenix", "/etc/ssh", "/root",
                 "removing the VM does not undo them"):
        assert fact in vm, f"the VM answer does not say {fact!r} (sharing a folder, #238)"
    assert "are allowed" not in vm and "nothing is left behind." not in vm, "the VM answer overpromises (#238)"
    # A static answer cannot check the machine, so each one that sends people
    # to a panel must also say what to do when that panel is off.
    for q, a in faq.items():
        if any(p in a for p in ("Install → Packages", "Dev environments", "Apps → Podman",
                                "Trigger → Boxes", "Trigger → Sandbox")):
            assert "Setup → Plugins" in a, f"FAQ {q!r} names a panel but not how to turn it on"
    install = faq["Install an app"]
    assert "Packages" in install and install.index("Packages") < install.index("nixarchy apply"), \
        "the install answer does not lead with the package manager panel"

    learn = {t["id"]: t["question"] for t in
             json.load(open(os.path.join(ROOT, "share/learn.json")))["topics"]}
    assert "package manager" in learn["install"] and "NixOS will not run" in learn["install"]
    assert "containers" in learn["devenv"] and "VMs" in learn["devenv"]
    print("  ok  Nixi prefers nixarchy's own panels, after checking them")


def _block(src, start):
    """The text of the brace block that opens at or after `start`."""
    i = src.index("{", start)
    depth = 0
    for j in range(i, len(src)):
        depth += {"{": 1, "}": -1}.get(src[j], 0)
        if depth == 0:
            return src[i:j + 1]
    raise AssertionError("unbalanced braces")


def test_lookups_use_file_tools():
    # #27: in Mechanic every shell command needs a yes, so lookups done with
    # grep/ls/cat in a shell flood the card with prompts. The skill and both
    # briefs send the agent to its file tools instead.
    skill = open(os.path.join(ROOT, "skills/nixi/SKILL.md")).read()
    for path in ("skills/nixi/SKILL.md", "share/CLAUDE.md", "share/AGENTS.md"):
        assert "file tools" in open(os.path.join(ROOT, path)).read(), path
    for piped in ("| grep", "ls /usr", "test -d"):
        assert piped not in skill, f"the skill still teaches a shell lookup: {piped}"


def test_settings_keep_bridge_keys():
    """The UI and the bridge both write nixi.json. The UI must write its keys on
    top of what it read, or a font-size change deletes trust and
    askBeforeReading, which only the bridge writes (#27 review)."""
    ask = open(os.path.join(ROOT, "Ask.qml")).read()
    flush = _block(ask, ask.index("function flushSettings"))
    assert "settingsFile.reload()" in flush and "setText" not in flush, \
        "flushSettings writes the stale copy instead of re-reading first (#103)"
    write = _block(ask, ask.index("function writeSettings"))
    assert "for (var key in changedSettings) data[key] = owned[key]" in write, \
        "the write persists keys the user did not change"
    assert "loadSettings" not in write, "the flush re-read applies disk values to the card (#103)"
    owned = _block(ask, ask.index("function cardOwnedSettings"))
    assert "permissionMode" not in owned and "trust" not in owned, "the card writes a bridge-owned key (#103)"
    assert "if (root.flushPending) root.writeSettings(text())" in ask, "onLoaded ignores a pending flush"
    assert "else if (!settingsSaveTimer.running) root.loadSettings(text())" in ask, \
        "a reload during the save debounce puts old values back over a pending card change (#103)"
    assert 'error === FileViewError.FileNotFound) root.writeSettings("{}")' in ask, "first run no longer writes"
    assert "try { data = JSON.parse(raw) } catch (error) { return }" in write, \
        "an unparsable or empty nixi.json is overwritten without the bridge's keys"
    shared = ask[ask.index("id: sharedSettingsFile"):ask.index("onFileChanged: reload()", ask.index("id: sharedSettingsFile"))]
    assert "nixi-shared.json" in ask and "watchChanges: true" in shared, \
        "the card does not follow the shared settings file"
    load = _block(ask, ask.index("function loadSettings"))
    for key in ("agent", "model", "reasoningEffort"):
        assert f"data.{key} !== undefined ? data.{key} : sharedSettings.{key}" in load, \
            f"{key} has no shared default with a local override"
    assert "if (nextAgent !== root.selectedAgent) root.changedSettings.agent = true" in ask and "changedSettings.fontScale = true" in ask, \
        "card edits do not mark their keys as changed"
    for fn in ("function open(", "function toggle("):
        assert "refreshSharedSettings()" in _block(ask, ask.index(fn)), \
            f"{fn[9:-1]} misses a deployed shared file (symlink swap) until the shell restarts"
        blk = _block(ask, ask.index(fn))
        assert blk.index("refreshSharedSettings()") < blk.index("createConversation("), \
            f"{fn[9:-1]} creates the conversation before the shared settings are re-read"
    shared_view = ask[ask.index("id: sharedSettingsFile"):ask.index("onLoaded", ask.index("id: sharedSettingsFile"))]
    assert "blockAllReads: true" in shared_view, "the refresh reads the shared file before it has loaded"
    print("  ok  a UI settings write keeps the bridge's own keys")


def test_permission_keys_guard():
    """Y and N answer a permission prompt from the composer too, but only while
    it is empty, and Return does not send while the prompt is up (#20)."""
    card = card_source()
    handler = _block(card, card.index("Keys.onPressed", card.index("id: prompt\n")))
    assert "pendingPermission.id" in handler, "the composer ignores a permission prompt"
    guard = _block(handler, handler.index("pendingPermission.id"))
    for token in ("text.length === 0", "Qt.Key_Y", "Qt.Key_N", "Qt.Key_Return"):
        assert token in guard, f"the composer's permission branch has no {token}"
    # One pair, in WindowShortcuts, shared by the overlay and the pinned window.
    shortcuts = [s for s in re.findall(r"Shortcut\s*\{[^}]*\}", card)
                 if re.search(r'sequence:\s*"[YN]"', s)]
    assert len(shortcuts) == 2, f"expected 2 Y/N shortcuts, found {len(shortcuts)}"
    for s in shortcuts:
        assert "conversation.permissionKeysLive" in s, "a Y/N shortcut ignores the typed-text guard"
    live = re.search(r"property bool permissionKeysLive:(.*)", card).group(1)
    assert "text.length === 0" in live, "a Y/N shortcut fires over typed text"
    # The composer answers with an OPTION ID. #58 changed answerPermission's
    # signature and left this caller passing a boolean, which found no option
    # and returned -- after event.accepted had already eaten the key (#50).
    assert "answerPermission(event.key === Qt.Key_Y)" not in guard, \
        "the composer answers with a boolean; answerPermission takes an option id"
    assert "optionIdForKind" in guard, "the composer does not answer with an option id"
    print("  ok  Y and N answer a prompt, and never over typed text")


def test_click_only_card_ignores_y():
    """A send (confirm: "click") can't be answered with Y by either route (#219)."""
    card = card_source()
    handler = _block(card, card.index("Keys.onPressed", card.index("id: prompt\n")))
    guard = handler[handler.index("pendingPermission.id"):]
    assert guard.index('pendingPermission.confirm === "click"') < guard.index("optionIdForKind"), "the composer answers Y before checking confirm"
    shortcuts = [s for s in re.findall(r"Shortcut\s*\{[^}]*\}", card) if re.search(r'sequence:\s*"Y"', s)]
    assert len(shortcuts) == 1 and 'confirm !== "click"' in shortcuts[0], "the Y shortcut ignores confirm"
    assert "a send can't be answered by a key" in card, "no click-only hint"
    print("  ok  a click-only card ignores Y")


def test_permission_settle_window():
    """A permission request cannot be answered before it has been on screen long
    enough to read: a held key answers once, and the next request in the queue
    is unanswerable for 400 ms however it is aimed at (#50).

    These are source assertions. The 400 ms itself is compositor-facing and can
    only be judged on a real desktop -- what is checked here is that every gate
    the design depends on is still in the file, so removing one fails CI. Each
    was confirmed to fail when its gate was deleted.
    """
    card = card_source()

    # The agent's options have to reach the card at all: the Repeater renders one
    # button per option and the keys resolve through them, so an enqueue that
    # drops them leaves a card with no buttons and dead Y/N (#58 did exactly
    # that). Without this the settle window guards nothing.
    enqueue = _block(card, card.index("function enqueuePermission"))
    assert "options" in enqueue, "enqueuePermission drops the agent's options"
    call = re.search(r"enqueuePermission\(event\.[^)]*\)", card).group(0)
    assert "event.options" in call, "the permission event's options are not passed on"

    # One flag, cleared when a request is shown, set by one timer.
    assert "property bool permissionSettled" in card, "no settle flag"
    live = re.search(r"property bool permissionKeysLive:(.*)", card).group(1)
    assert "permissionSettled" in live, "Y and N are live before the card settles"
    show = _block(card, card.index("function showNextPermission"))
    assert "permissionSettled = false" in show, "showing the next request leaves it answerable"
    assert "permissionSettle.restart()" in show, "the settle window is never started"
    timer = card[card.index("id: permissionSettle"):]
    timer = timer[:timer.index("}")]
    assert "interval: 400" in timer, "the settle window is not 400 ms"

    # The gate itself, in the one function all three answer paths route through.
    answer = _block(card, card.index("function answerPermission"))
    assert "!permissionSettled" in answer, "answerPermission does not check the settle window"

    # A held key answers once, whatever the compositor's repeat_delay is.
    shortcuts = [s for s in re.findall(r"Shortcut\s*\{[^}]*\}", card)
                 if re.search(r'sequence:\s*"[YN]"', s)]
    assert len(shortcuts) == 2, f"expected 2 Y/N shortcuts, found {len(shortcuts)}"
    for s in shortcuts:
        assert "autoRepeat: false" in s, "a held Y or N repeats into the next request"
    handler = _block(card, card.index("Keys.onPressed", card.index("id: prompt\n")))
    assert "isAutoRepeat" in handler, "the composer answers on autorepeat"

    # The mouse too: after #53 a click can grant STANDING approval, so the
    # button is the path that most needs the window, and a greyed button is the
    # visible signal that this is a new question.
    buttons = card.split("id: permissionLayer")[1].split("id: cardFade")[0]
    buttons = buttons[buttons.index("Repeater {"):]
    assert "enabled: root.permissionSettled" in buttons, \
        "the permission buttons are clickable before the card settles"
    # qs.Ui.Button paints no disabled state, so `enabled` alone is invisible.
    assert "opacity: root.permissionSettled" in buttons, \
        "a settling permission button looks exactly like a clickable one"
    print("  ok  a request cannot be answered before it has been seen")


def test_permission_detail_is_plain():
    """The permission card shows what is being approved as plain text: an
    agent-supplied title or detail cannot restyle or hide part of itself, and a
    long detail scrolls inside the card instead of being cut short (#21)."""
    qml = card_source()
    card = qml.split("id: permissionLayer")[1].split("id: cardFade")[0]
    title = card.split("text: root.pendingPermission.title")[1].split("}")[0]
    assert "textFormat: Text.PlainText" in title, "the permission title is not PlainText"
    assert "Flickable {" in card, "the permission detail does not scroll"
    detail = card.split("Flickable {")[1].split("ScrollBar.vertical")[0]
    assert "TextEdit {" in detail and "root.pendingPermission.detail" in detail, \
        "the permission detail is not in the Flickable"
    assert "textFormat: TextEdit.PlainText" in detail, "the permission detail is not PlainText"
    assert "readOnly: true" in detail, "the permission detail is editable"
    # Conversation {} is created with no size, so root.height is 0 and a
    # detail capped by it collapses to nothing (#21, seen on razer).
    assert "root.height" not in card.split("Flickable {")[1].split("TextEdit {")[0], \
        "the permission detail is sized from root, which has no height"
    print("  ok  the permission card shows its detail as plain, scrolling text")


def _legacy_local_answer(c, q):
    """bin/nixi-context's local_answer() as it was before #31, kept to prove
    that questions no tool matches still get exactly the same excerpt."""
    qt = c._tokens(q)
    if not qt:
        return None
    qset = set(qt)
    best, score = None, 0.0
    for head, body, tag in c._sections():
        ht, bt = c._tokens(head), c._tokens(body)
        if not bt:
            continue
        hmatch = len(qset & set(ht))
        s = 3.0 * hmatch                            # title/filename hits: undamped
        if hmatch and ht:
            s += 1.5 * hmatch / len(set(ht))        # focused titles beat long ones
        freq = sum(min(bt.count(w), 3) for w in qset)   # repeated terms matter
        s += freq / (1 + 0.02 * len(bt))
        if s > score:
            best, score = (head, body, tag), s
    # keybinding questions: grep the live bindings too
    kb_hit = ""
    if any(w in qset for w in ("key", "keys", "shortcut", "keybinding", "bind",
                               "super", "press", "hotkey")):
        kb = c._keybinds()
        hits = [l for l in kb.splitlines()
                if any(w in l.lower() for w in qt)][:4]
        kb_hit = "\n".join(hits)
    if score < 3.8 and not kb_hit:
        return None
    parts = []
    if best:
        body = best[1]
        body = body if len(body) <= 700 else body[:700].rsplit(" ", 1)[0] + " …"
        parts.append(f"From the {'manual' if best[2] == 'manual' else 'notes'} — {best[0]}:\n{body}")
    if kb_hit:
        parts.append("Your live keybindings say:\n" + kb_hit)
    return "\n\n".join(parts)



TOOL_QUESTIONS = {
    "how do I install btop?": "nixarchy.pkg",
    "how do I install an app?": "nixarchy.pkg",
    "how do I remove an app": "nixarchy.pkg",
    "I need a Python environment for one project": "nixarchy.devenv",
    "can I try something in a throwaway VM?": "nixarchy.microvm",
    "how do I run a container?": "nixarchy.podman",
    "this app only ships a .deb": "nixarchy.distrobox",
}


def test_tools_route():
    """For the five jobs nixarchy has a panel for, the grounding excerpt leads
    with that panel's row from KNOWLEDGE.md, and a weak, unrelated manual
    section no longer rides along; everything else is unchanged (#31)."""
    data, conf = tempfile.mkdtemp(), tempfile.mkdtemp()
    try:
        shutil.copytree(os.path.join(ROOT, "tools", "fixtures", "manual-grounding"),
                        os.path.join(data, "manual"))
        shutil.copy(os.path.join(ROOT, "share/KNOWLEDGE.md"), conf)
        os.environ["NIXI_DATA"], os.environ["NIXI_DIR"] = data, conf
        c = load("ctx31", "bin/nixi-context")
        c._keybinds = lambda: ""
        for q, tool in TOOL_QUESTIONS.items():
            hit = c.local_answer(q) or ""
            ids = re.findall(r"nixarchy\.(?:pkg|devenv|microvm|podman|distrobox)", hit)
            assert ids and ids[0] == tool, f"{q!r} leads with {ids[:1]}, not {tool}"
        absent = {"how do I install btop?": "Dual boot",
                  "can I try something in a throwaway VM?": "Using it",
                  "how do I run a container?": "Or: add it to NixOS",
                  "this app only ships a .deb": "I picked an app in Install"}
        for q, section in absent.items():
            assert section not in c.local_answer(q), f"{q!r} still carries {section!r}"
        present = {"how do I install an app?": "I picked an app in Install",
                   "I need a Python environment for one project": "Per-project environments"}
        for q, section in present.items():
            assert section in c.local_answer(q), f"{q!r} lost {section!r}"
        for q in ("how do I close an app", "open a terminal app",
                  "what is the scratchpad", "change the theme"):
            assert c.local_answer(q) == _legacy_local_answer(c, q), f"{q!r} changed"
        print("  ok  the five jobs lead with nixarchy's own tool; other questions unchanged")
    finally:
        shutil.rmtree(data, ignore_errors=True)
        shutil.rmtree(conf, ignore_errors=True)


def test_unit_parity():
    """CONTRIBUTING.md:52 makes install.py and nix/hm-module.nix parity a rule
    and asks for a job that checks it. This is that check, in the place CI
    already runs (checks.selfcheck) rather than a new job.

    ExecStart and PATH are deliberately NOT compared: one path installs to
    ~/.local/bin and the other to a store path, and no parity rule should
    collapse that. What must match is ordering and restart policy -- the fields
    that decide whether the unit works, and the ones that had drifted (#56)."""
    units = os.path.join(ROOT, "systemd")
    module = open(os.path.join(ROOT, "nix", "hm-module.nix")).read()

    def field(text, key):
        m = re.search(r"^%s=(.*)$" % re.escape(key), text, re.M)
        return m.group(1).strip() if m else None

    watch = open(os.path.join(units, "nixi-watch.service")).read()
    # The file version started at default.target, so the watcher ran before the
    # shell existed, failed, and burned its start limit -- dead for the session.
    for key, want in (("PartOf", "graphical-session.target"),
                      ("After", "graphical-session.target"),
                      ("WantedBy", "graphical-session.target"),
                      ("Restart", "on-failure"),
                      ("RestartSec", "2"),
                      ("Type", "exec")):
        got = field(watch, key)
        assert got == want, "nixi-watch.service %s=%s, expected %s" % (key, got, want)
        assert want in module, "nix/hm-module.nix lost %s=%s" % (key, want)

    timer = open(os.path.join(units, "nixi-manual.timer")).read()
    for key, want in (("Persistent", "true"), ("RandomizedDelaySec", "6h"),
                      ("WantedBy", "timers.target")):
        got = field(timer, key)
        assert got == want, "nixi-manual.timer %s=%s, expected %s" % (key, got, want)
        assert want in module, "nix/hm-module.nix lost %s=%s" % (key, want)

    manual = open(os.path.join(units, "nixi-manual.service")).read()
    assert field(manual, "Type") == "oneshot" and '"oneshot"' in module

    # The button's version is hand-maintained beside the package's single
    # source; nix/package.nix asserts they match at build time, and this catches
    # it before a build is even attempted.
    top = json.load(open(os.path.join(ROOT, "manifest.json")))
    button = json.load(open(os.path.join(ROOT, "button", "manifest.json")))
    assert top["version"] == button["version"], \
        "button/manifest.json is %s, manifest.json is %s" % (button["version"], top["version"])

    # A comment describing an assertion that does not exist is worse than none.
    flake = open(os.path.join(ROOT, "flake.nix")).read()
    assert "assets non-empty" not in flake, "flake.nix claims an assertion that is not there"

    print("  ok  the two unit definitions agree, and the versions do too")


def test_safeio_is_shared():
    """The safe-IO floor is the best-audited code here -- descriptor-bound
    $HOME-anchored walks, per-component uid/mode checks, O_EXCL temp plus
    renameat -- and it used to exist three times, byte-identically, in
    install.py, bin/nixi-watch and bin/nixi-update-manual (#60). Three copies is
    not redundancy: the next fix lands in one and rots in the other two, and the
    one-file diff looks complete.

    So this asserts there is exactly ONE definition of each helper, that it is
    in bin/nixi_safeio.py, and that everyone else imports it. Paste any helper
    back into a second file and this fails."""
    helpers = ("_group_exclusive", "_dir_ok", "_dirfd", "_write")
    consumers = ("install.py", "bin/nixi-watch", "bin/nixi-update-manual")
    home = "bin/nixi_safeio.py"

    sources = {rel: open(os.path.join(ROOT, rel)).read()
               for rel in consumers + (home,)}
    for h in helpers:
        where = [rel for rel, text in sources.items()
                 if re.search(r"^def %s\(" % h, text, re.M)]
        assert where == [home], "%s is defined in %s, want only %s" % (h, where, home)
    where = [rel for rel, text in sources.items()
             if re.search(r"^_UID = os\.getuid\(\)", text, re.M)]
    assert where == [home], "_UID is defined in %s, want only %s" % (where, home)

    for rel in consumers:
        assert re.search(r"^from nixi_safeio import ", sources[rel], re.M), \
            "%s no longer imports the shared safe-IO module" % rel
        # A local grp/pwd import is the tell-tale of a pasted-back copy.
        assert "import grp" not in sources[rel], "%s looks like it grew a copy again" % rel

    # CONTRIBUTING.md:52 -- both install paths must place it, in the same
    # directory as the suffix-less programs that import it by name.
    assert 'j.place(BIN, "nixi_safeio.py"' in sources["install.py"], \
        "install.py does not place nixi_safeio.py in ~/.local/bin"
    package = open(os.path.join(ROOT, "nix", "package.nix")).read()
    assert "install -Dm644 bin/nixi_safeio.py $out/bin/nixi_safeio.py" in package, \
        "nix/package.nix does not place nixi_safeio.py in the store bin/"
    assert "import nixi_safeio" in package, \
        "nix/package.nix does not prove the module is importable from $out/bin"

    print("  ok  the safe-IO helpers live in exactly one file, placed by both paths")


def test_card_grows_with_content():
    """#38: the card widens for content that needs it, and the ceiling follows
    the screen -- without the width ever depending on a measured height.

    That last part is the whole risk. Binding width to how tall the content
    measures creates a loop: wider wraps less, so the card shortens, so it
    narrows, so it lengthens again. CI does not run QML, so a loop would ship
    green and show up as a card that visibly flickers."""
    card = card_source()

    trigger = _block(card, card.index("function noteContentWidth"))
    for forbidden in ("height", "width", "implicit", "parent.", "stack."):
        assert forbidden not in trigger, \
            "noteContentWidth reads %r -- the width trigger must not touch geometry" % forbidden

    # The expression wraps across two lines; take both.
    width = re.search(r"^\s*width: root\.pinned.*\n.*$", card, re.M).group(0)
    assert "contentWantsRoom" in width, "the card width ignores the content"
    for forbidden in ("stack.height", "implicitHeight", "maxHeight"):
        assert forbidden not in width, \
            "card width depends on %s -- that is a layout feedback loop" % forbidden

    # The ceiling follows the panel rather than a fixed 560 (#38).
    maxh = re.search(r"^\s*readonly property int maxHeight:.*$", card, re.M).group(0)
    assert "parent.height" in maxh and "560" not in maxh, \
        "maxHeight is still a fixed ceiling: " + maxh.strip()

    # Every place a user message enters the model must feed the trigger, or a
    # long prompt silently fails to widen the card.
    for m in re.finditer(r'messages\.append\(\{ role: "You".*\n(.*)', card):
        assert "noteContentWidth" in m.group(1), \
            "a You message is appended without noting its width: " + m.group(1).strip()

    assert "contentWantsRoom = false" in _block(card, card.index("function close")), \
        "contentWantsRoom survives close(), so a new conversation starts wide"

    print("  ok  the card grows with its content, with no layout feedback loop")


def test_yolo_keeps_click_confirm_cards():
    """#95: the bridge keeps a herdr write pending when YOLO is switched on, so the
    card must keep it too, and a secret path (#279). It drops only what permission_end names. CI does not run QML, so this reads the source."""
    card = card_source()
    assert "event.options, event.confirm)" in card, "the permission event's confirm is dropped"
    ack = card[card.index('of === "permission_mode"'):][:400]
    assert "clear" not in ack.lower(), "switching to YOLO clears cards the bridge still waits for"
    ended = card[card.index('event.type === "permission_end"'):][:120]
    assert "dismissPermission(" in ended, "a request the bridge answered keeps its card"
    print("  ok  YOLO keeps cards that need a click")


def test_one_ack_shape():
    """#44: the card keeps ONE piece of in-flight state, so a reset cannot
    clear one request kind and miss another -- which is exactly how #40
    happened. CI does not run QML, so this is the only thing guarding it."""
    card = card_source()

    assert "property var pendingAck" in card, "the single ack state is gone"
    for name in ("steeringPending", "trustPending", "permissionModePending"):
        assert re.search(r"readonly property bool %s: pendingAck\." % name, card), \
            "%s is no longer derived from pendingAck -- the state has split again" % name
        assert not re.search(r"^\s+%s = " % name, card, re.M), \
            "%s is assigned directly; it must go through beginAck/settleAck" % name

    # restartSession is where #40 bit. It must clear EVERY kind, not a list.
    restart = _block(card, card.index("function restartSession"))
    assert "clearAcks()" in restart, "restartSession does not clear the ack state"
    for name in ("trustPending", "permissionModePending", "steeringPending"):
        assert name not in restart, \
            "restartSession still names %s -- a per-kind reset is what #44 removes" % name

    # One branch, not five.
    for dead in ('event.type === "trust"', 'event.type === "trust_error"',
                 'event.type === "steered"', 'event.type === "steering_error"',
                 'event.type === "permission_mode_error"'):
        assert dead not in card, "a per-kind branch survives: " + dead
    assert 'event.type === "ack"' in card, "the card no longer handles the ack event"

    bridge = open(os.path.join(ROOT, "bridge", "bridge.js")).read()
    for dead in ('type: "trust"', 'type: "trust_error"', 'type: "steered"',
                 'type: "steering_error"', 'type: "permission_mode_error"'):
        assert dead not in bridge, "the bridge still emits " + dead

    print("  ok  one ack shape, one place to clear it")


def test_bridge_command_is_pinned():
    """#77: the environment cannot choose what runs the bridge.

    The bridge is where trust-policy.js is applied and where Guide cancels
    permissions, so substituting its interpreter does not change what is
    enforced -- it removes the enforcement while the card keeps showing the
    trust badge. CI never executes QML, so this string check is the only guard
    there is.
    """
    card = card_source()

    command = re.search(r"^\s*readonly property var bridgeCommand:.*?\]$",
                        card, re.M | re.S).group(0)

    # --replace-fail in nix/package.nix needs this literal to substitute. If it
    # moves, the build fails rather than silently shipping an unpinned card.
    assert '"node"' in command, \
        "bridgeCommand lost its bare node literal -- nix/package.nix cannot pin it"

    for forbidden in ("NIXI_BRIDGE_COMMAND", "Quickshell.env", "JSON.parse"):
        assert forbidden not in command, \
            "bridgeCommand reads %r -- the environment must not choose the interpreter" % forbidden

    # Ignoring it silently would make a deployment's behaviour change a mystery,
    # so the card has to say so. The variable is named in the notice and in the
    # read-only property that feeds it; what matters is that it is stated
    # somewhere and reaches no command.
    assert "NIXI_BRIDGE_COMMAND" in card, \
        "nothing mentions NIXI_BRIDGE_COMMAND -- an ignored override must be stated, not forgotten"
    assert "ignoredBridgeOverride" in card, \
        "the card no longer reports an ignored NIXI_BRIDGE_COMMAND"

    print("  ok  the bridge command is pinned by the build")

def test_no_huginn_marker():
    """#79: a marker nobody reads is worse than no marker.

    HUGINN_INTERNAL was set on every bridge launch and propagated into the
    agent's environment, and from there into every process the agent spawned,
    with no reader anywhere -- not in this repo, not in omarchy-4.0.4 (1489
    files), not in the resolved shell tree quickshell runs (1407 files).

    It is asserted gone rather than left to review because it READ as
    load-bearing: while fixing #77 the marker was very nearly used to gate a
    security decision, which would have gated it on nothing. CI cannot execute
    QML at all, so a string check is the only guard the card has.
    """
    for name, body in (("Conversation.qml", card_source()),
                       ("bridge.js", open(os.path.join(ROOT, "bridge", "bridge.js")).read())):
        assert "HUGINN" not in body, \
            "%s reinstates HUGINN_INTERNAL -- a marker with no reader (#79)" % name

    print("  ok  no unread HUGINN marker on the agent's process tree")

def test_guide_switch_clears_cards():
    """The bridge cancels pending cards when it receives a switch to Guide, so
    the card must drop them too, or Allow shows "Working…" for nothing (#106)."""
    card = card_source()
    trust = _block(card, card.index("function setTrust"))
    assert 'if (level !== "mechanic") clearPermissions()' in trust, \
        "setTrust keeps cards the bridge cancelled on a switch to Guide"
    assert trust.index("clearPermissions()") < trust.index("agent.write"), "cards cleared after the switch is sent"
    print("  ok  a switch to Guide clears the card's permission queue")


def test_local_components_are_packaged():
    """A QML file the card instantiates by name (ScrollPhysics { … }) loads only
    if Nix installs it beside the card; a missing one is a blank card on the
    desktop, which CI cannot see because it cannot run QML (#121)."""
    nix = open(os.path.join(ROOT, "nix", "package.nix")).read()
    install = re.search(r"for q in ([^;]+); do", nix).group(1).split()
    checked = re.search(r"for f in (manifest\.json[^;]+); do", nix).group(1).split()
    local = {f[:-4] for f in os.listdir(ROOT) if f.endswith(".qml")}
    for name in sorted(local):
        src = open(os.path.join(ROOT, name + ".qml")).read()
        for used in set(re.findall(r"\b([A-Z]\w*)\s*\{", src)) & local:
            assert used + ".qml" in install, "%s.qml uses %s, which package.nix does not install" % (name, used)
            assert used + ".qml" in checked, "%s.qml uses %s, which the install check does not list" % (name, used)
    print("  ok  every local QML component the card uses is installed and checked")


def test_command_done_hook():
    """The shell hook behind services.nixi.companion.commandDone (#133): it parses
    in bash and zsh, is packaged and wired by the module, and what reaches
    notify-send is the command's first word and its duration, never the line."""
    snippet = os.path.join(ROOT, "share", "command-done.sh")
    assert "command-done.sh" in open(os.path.join(ROOT, "nix", "package.nix")).read(), "the hook is not packaged"
    mod = open(os.path.join(ROOT, "nix", "hm-module.nix")).read()
    assert "programs.bash.initExtra" in mod and "programs.zsh.initContent" in mod and "command-done.sh" in mod
    shells = {"bash": shutil.which("bash"), "zsh": shutil.which("zsh")}
    for name, exe in shells.items():
        if exe:
            r = subprocess.run([exe, "-n", snippet], capture_output=True, text=True)
            assert r.returncode == 0, "%s -n: %s" % (name, r.stderr)
    tmp = tempfile.mkdtemp(prefix="nixi-hook-")
    try:
        fake = os.path.join(tmp, "bin")
        os.mkdir(fake)
        log = os.path.join(tmp, "sent")
        with open(os.path.join(fake, "notify-send"), "w") as f:
            f.write('#!/bin/sh\nprintf "%s|" "$@" >> ' + log + '\necho >> ' + log + '\n')
        os.chmod(os.path.join(fake, "notify-send"), 0o755)
        env = {"HOME": tmp, "PATH": fake + os.pathsep + os.environ["PATH"], "TERM": "dumb",
               "NIXI_JOB_SECONDS": "2", "HISTFILE": os.path.join(tmp, "hist")}

        def bash(*lines):
            # A real interactive bash (PS0 and PROMPT_COMMAND only run interactively), fed line by line.
            open(log, "w").close()
            subprocess.run([shells["bash"], "--norc", "-i"], input="\n".join(lines) + "\n", env=env,
                           capture_output=True, text=True, timeout=60)
            return open(log).read()

        src = '. "%s"' % snippet
        done = r"-a\|nixi-job\|--\|Done in [3-4]s\|%s\|\n"
        # the command's first word, never the rest of the line
        assert re.fullmatch(done % "sleep", bash(src, "sleep 3 # secret-arg", "true")), "plain command"
        # an assignment before it and a path are never sent: the basename only
        sent = bash(src, "TOKEN=hunter2 sleep 3", "true", "FOO=1 ./secret-dir/run-it 2>/dev/null; sleep 3", "true")
        assert "hunter2" not in sent and "secret-dir" not in sent and "TOKEN" not in sent, sent
        assert re.fullmatch((done % "sleep") + (done % "run-it"), sent), sent
        # a subshell is a command too
        assert re.fullmatch(done % "sleep", bash(src, "( sleep 3 )", "true")), "subshell"
        # idle time at the prompt is not counted (SECONDS is whole seconds: 0.3 s stays under a 2 s threshold), even with another prompt hook after this one
        assert bash("z(){ :; }", src, 'PROMPT_COMMAND+="; z"', "sleep 0.3", "true") == "", "idle time was counted"
        # another tool's DEBUG trap stays, and $_ is untouched by the hook
        tdir = os.path.join(tmp, "t")
        bash("trap ': mine' DEBUG", src, "trap -p DEBUG > %s/trap" % tmp, 'mkdir -p %s && echo "$_" > %s/u' % (tdir, tmp))
        assert ": mine" in open(os.path.join(tmp, "trap")).read(), "an existing DEBUG trap was replaced"
        bash(src, 'mkdir -p %s && echo "$_" > %s/u' % (tdir, tmp))
        assert open(os.path.join(tmp, "u")).read().strip() == tdir, "$_ was clobbered"
        # below the threshold nothing; a failure names its first word too
        env["NIXI_JOB_SECONDS"] = "30"
        assert bash(src, "sleep 1", "true") == "", "a short command was reported"   # (30 s threshold)
        env["NIXI_JOB_SECONDS"] = "2"
        sent = bash(src, "sleep 3; false", "true")
        assert re.fullmatch(r"-a\|nixi-job\|--\|Failed after [3-4]s \(exit 1\)\|sleep\|\n", sent), repr(sent)
        # zsh fires preexec/precmd around each prompt; call them as the shell would (no prompt without a tty)
        if shells["zsh"]:
            open(log, "w").close()
            subprocess.run([shells["zsh"], "-f", "-c",
                            'notify-send(){ print -r -- "${(j:|:)@}|" >> %s; }\n'   # (NixOS's /etc/zshenv resets PATH: a function, not the fake)
                            '. "%s"\n__nixi_job_preexec "TOKEN=x sleep 3 # secret"\nsleep 3\n__nixi_job_precmd\n' % (log, snippet)],
                           env=env, capture_output=True, text=True, timeout=30)
            sent = open(log).read()
            assert re.fullmatch(done % "sleep", sent) and "secret" not in sent, "zsh sent %r" % sent
    finally:
        shutil.rmtree(tmp, ignore_errors=True)
    print("  ok  the command-done hook parses, is packaged, and sends only the first word and the duration")


WATCH_KINDS = ("layer", "window_class", "window_title", "workspace", "monitor", "layout", "element")
WATCH_RESULTS = ("confirmed", "not_confirmed", "unavailable", "cancelled", "observation_denied")


def _watch_env():
    """A fresh HOME and XDG_RUNTIME_DIR (#266), set in os.environ too, since nixi_safeio anchors at import.
    Returns (env, saved) where saved restores the real values."""
    home, runtime = tempfile.mkdtemp(), tempfile.mkdtemp()
    os.chmod(runtime, 0o700)
    saved = {k: os.environ.get(k) for k in ("HOME", "XDG_RUNTIME_DIR")}
    os.environ.update(HOME=home, XDG_RUNTIME_DIR=runtime)
    return {"HOME": home, "XDG_RUNTIME_DIR": runtime, "PATH": os.environ.get("PATH", "")}, saved


def _watch_restore(env, saved):
    for k, v in saved.items():
        if v is None:
            os.environ.pop(k, None)
        else:
            os.environ[k] = v
    shutil.rmtree(env["HOME"], ignore_errors=True)
    shutil.rmtree(env["XDG_RUNTIME_DIR"], ignore_errors=True)


def _watch_script(path, body):
    with open(path, "w") as f:
        f.write("#!/bin/sh\n" + body + "\n")
    os.chmod(path, 0o755)
    return path


def test_watch_attention_read():
    """#266 step 1: the helper's gate, its descriptor-bound read of ai-mirror's watch.json, record validation
    and the closed notification table. Nothing here touches the live runtime dir or a real ai-mirror."""
    import io
    marker = "MARKER-7f3e"
    ended = {"id": "a" * 24, "phase": "ended", "kind": "window_title", "label": marker, "absent": False,
             "started_at": 100.0, "expires_at": 700.0, "deadline": 5.0, "result": "confirmed",
             "ended_at": 200.0, "last": None}
    env, saved = _watch_env()
    bins = tempfile.mkdtemp()
    try:
        m = load("nixi_watch_attention", "bin/nixi-watch-attention")
        home, runtime = env["HOME"], env["XDG_RUNTIME_DIR"]
        cfg = os.path.join(home, ".config", "omarchy")
        os.makedirs(os.path.join(cfg, "defaults"))
        mirror_dir = os.path.join(runtime, "ai-mirror")
        os.mkdir(mirror_dir, 0o700)
        watch = os.path.join(mirror_dir, "watch.json")
        state_dir = os.path.join(home, ".local", "state", "nixi")
        os.makedirs(state_dir)
        state = os.path.join(state_dir, "watch-seen.json")
        good = _watch_script(os.path.join(bins, "mirror"), '[ "$1 $2" = "watch --help" ] && exit 0\nexit 2')
        old = _watch_script(os.path.join(bins, "old-mirror"), "exit 2")
        quiet = _watch_script(os.path.join(bins, "notify"), "exit 0")   # never the real notify-send
        fifo = os.path.join(bins, "settings.fifo")
        os.mkfifo(fifo)
        local_path = os.path.join(cfg, "nixi.json")
        shared_path = os.path.join(cfg, "nixi-shared.json")
        default_path = os.path.join(cfg, "defaults", "agent")

        def clear(path):
            if os.path.islink(path) or os.path.exists(path):
                os.unlink(path)

        def put(path, obj):
            clear(path)
            with open(path, "w") as f:
                f.write(obj if isinstance(obj, str) else json.dumps(obj))

        def setup(local=None, shared=None, default=None, mirror=good, local_link=None):
            """Write exactly this case's settings; return its environment."""
            for p in (local_path, shared_path, default_path):
                clear(p)
            if local_link is not None:
                os.symlink(local_link, local_path)
            elif local is not None:
                put(local_path, local)
            if shared is not None:
                # Home Manager writes the shared file as a symlink into the store.
                target = os.path.join(bins, "shared-target.json")
                put(target, shared)
                os.symlink(target, shared_path)
            if default is not None:
                put(default_path, default + "\n")
            e = dict(env, NIXI_NOTIFY_COMMAND=json.dumps([quiet]))
            if mirror is not None:
                e["NIXI_AI_MIRROR_COMMAND"] = mirror if not mirror.startswith("/") else json.dumps([mirror, "mcp"])
            return e

        def recording(fn):
            """Run fn with os.open wrapped; return (result, opens under the runtime dir)."""
            seen, real = [], os.open

            def rec(path, *a, **kw):
                p = os.fsdecode(path)
                if p.startswith(runtime) or (kw.get("dir_fd") is not None and p in ("ai-mirror", "watch.json")):
                    seen.append(p)
                return real(path, *a, **kw)
            os.open = rec
            try:
                return fn(), seen
            finally:
                os.open = real

        on = {"trust": "mechanic", "agent": "claude"}

        def big(trust):
            return json.dumps({"trust": trust, "agent": "claude", "pad": "x" * (70 * 1024)})

        put(watch, ended)
        put(state, '{"seeded": true, "seen": [], "stale": []}\n')
        state_before = open(state).read()

        # Gate off: "off", exit 0, nothing opened under the runtime dir, state unchanged.
        off_cases = [
            ("trust guide", dict(local={"trust": "guide", "agent": "claude"})),
            ("trust missing", dict(local={"agent": "claude"})),
            ("trust malformed", dict(local={"trust": 5, "agent": "claude"})),
            ("local guide over shared mechanic", dict(local={"trust": "guide", "agent": "claude"},
                                                      shared={"trust": "mechanic"})),
            ("local null over shared mechanic", dict(local={"trust": None, "agent": "claude"},
                                                     shared={"trust": "mechanic"})),
            ("agent codex local", dict(local={"trust": "mechanic", "agent": "codex"})),
            ("agent opencode local", dict(local={"trust": "mechanic", "agent": "opencode"})),
            ("agent codex shared", dict(local={"trust": "mechanic"}, shared={"agent": "codex"})),
            ("agent codex default", dict(local={"trust": "mechanic"}, default="codex")),
            ("agent opencode default", dict(local={"trust": "mechanic"}, default="opencode")),
            ("local empty agent hides shared claude", dict(local={"trust": "mechanic", "agent": ""},
                                                           shared={"agent": "claude"}, default="codex")),
            ("local null agent hides shared claude", dict(local={"trust": "mechanic", "agent": None},
                                                          shared={"agent": "claude"}, default="codex")),
            ("empty agent, no default", dict(local={"trust": "mechanic"})),
            ("unknown agent", dict(local={"trust": "mechanic", "agent": "unknown-agent"})),
            ("desktopAgents []", dict(local=dict(on, desktopAgents=[]))),
            ("desktopAgents string", dict(local=dict(on, desktopAgents="ai-mirror"))),
            ("desktopAgents null", dict(local=dict(on, desktopAgents=None))),
            ("no mirror command", dict(local=on, mirror=None)),
            ("malformed mirror command", dict(local=on, mirror="not json")),
            ("empty mirror array", dict(local=on, mirror="[]")),
            ("empty mirror string", dict(local=on, mirror='[""]')),
            ("old ai-mirror without watch", dict(local=on, mirror=old)),
            ("oversized local guide over shared mechanic", dict(local=big("guide"),
                                                                shared={"trust": "mechanic", "agent": "claude"})),
            ("settings FIFO", dict(local_link=fifo, shared={"trust": "mechanic", "agent": "claude"})),
            ("settings device", dict(local_link="/dev/zero", shared={"trust": "mechanic", "agent": "claude"})),
        ]
        for label, case in off_cases:
            e = setup(**case)
            out = io.StringIO()
            code, opened = recording(lambda e=e, out=out: m.main([], e, out))
            assert code == 0, (label, code)
            assert [json.loads(x) for x in out.getvalue().splitlines()] == [{"type": "off"}], (label, out.getvalue())
            assert not opened, (label, opened)
            assert open(state).read() == state_before, label
            g = io.StringIO()
            assert m.main(["--gate"], e, g) == 0 and g.getvalue().strip() == "false", (label, g.getvalue())

        # Positive controls: the recorder does see the open when the gate is on.
        on_cases = [
            ("local mechanic + claude", dict(local=on)),
            ("shared-only mechanic through the Home Manager symlink", dict(local={"agent": "claude"},
                                                                           shared={"trust": "mechanic"})),
            ("desktopAgents [] only in the shared file is ignored", dict(local=on, shared={"desktopAgents": []})),
            ("Omarchy default claude", dict(local={"trust": "mechanic"}, default="claude")),
        ]
        for label, case in on_cases:
            e = setup(**case)
            out = io.StringIO()
            on_now, opened = recording(lambda e=e, out=out: m.gate(e) and (m.Tracker(e, out).poll() or True))
            assert on_now is True and "watch.json" in opened, (label, opened)
            g = io.StringIO()
            assert m.main(["--gate"], e, g) == 0 and g.getvalue().strip() == "true", (label, g.getvalue())

        # No record, and no exception, for anything but a regular file we own under a 0700 runtime dir.
        def no_record(label):
            assert m.read_watch(runtime) is None, label
        os.unlink(watch)
        no_record("missing file")
        put(os.path.join(bins, "elsewhere.json"), ended)
        os.symlink(os.path.join(bins, "elsewhere.json"), watch)
        no_record("symlinked watch.json")
        os.unlink(watch)
        os.mkfifo(watch)
        no_record("FIFO")
        os.unlink(watch)
        put(watch, json.dumps(dict(ended, pad="x" * (1024 * 1024))))
        no_record("1 MiB file")
        put(watch, "{not json")
        no_record("invalid JSON")
        # A symlinked ai-mirror directory.
        real_dir = os.path.join(bins, "real-mirror")
        os.mkdir(real_dir, 0o700)
        put(os.path.join(real_dir, "watch.json"), ended)
        os.unlink(watch)
        os.rmdir(mirror_dir)
        os.symlink(real_dir, mirror_dir)
        no_record("symlinked ai-mirror directory")
        os.unlink(mirror_dir)
        os.mkdir(mirror_dir, 0o700)
        # A file that grows past the cap during the read.
        put(watch, json.dumps(dict(ended, pad="x" * (10 * 1024))))
        real_read, grown = os.read, []

        def growing(fd, n):
            data = real_read(fd, n)
            if not grown:
                grown.append(1)
                with open(watch, "a") as f:
                    f.write(" " * (20 * 1024))
            return data
        os.read = growing
        try:
            no_record("grown past the cap during the read")
        finally:
            os.read = real_read
        assert grown, "the growth recorder never ran"
        put(watch, ended)
        assert m.read_watch(runtime) is not None, "a plain ended record must read"
        os.chmod(runtime, 0o755)
        no_record("runtime dir not 0700")
        os.chmod(runtime, 0o700)
        os.chmod(mirror_dir, 0o777)
        no_record("world-writable ai-mirror directory")
        os.chmod(mirror_dir, 0o700)

        # Validation, phase by phase: a bad field drops that record and never raises.
        top, last = m.parse_record(ended)
        assert top is not None and last is None
        bad = {
            "bad id": dict(ended, id="A" * 24),
            "short id": dict(ended, id="a" * 23),
            "long id": dict(ended, id="a" * 25),
            "unknown kind": dict(ended, kind="text"),
            "unknown result": dict(ended, result="maybe"),
            "watching with a result": dict(ended, phase="watching", result="confirmed", ended_at=None),
            "ended without ended_at": dict(ended, ended_at=None),
            "string time": dict(ended, ended_at="200"),
            "bool time": dict(ended, ended_at=True),
            "watching without expires_at": dict(ended, phase="watching", result=None, ended_at=None,
                                                expires_at=None),
            "unknown phase": dict(ended, phase="done"),
        }
        for label, raw in bad.items():
            assert m.parse_record(raw)[0] is None, label
        for raw in (None, [], "x", 5):
            assert m.parse_record(raw) == (None, None), raw
        watching = dict(ended, phase="watching", result=None, ended_at=None)
        assert m.parse_record(watching)[0] is not None
        good_last = {"id": "b" * 24, "kind": "layer", "result": "not_confirmed", "ended_at": 50.0}
        assert m.parse_record(dict(ended, last=good_last))[1] is not None
        assert m.parse_record(dict(ended, last=dict(good_last, result=None)))[1] is None
        assert m.parse_record(dict(ended, id="bad", last=good_last))[1] is not None, "last stands alone"

        # Markers in every unread field never reach the notify argv or stdout.
        tainted = dict(ended, label=marker, absent=marker, deadline=marker, extra=marker,
                       last=dict(good_last, label=marker, extra=marker))
        top, last = m.parse_record(tainted)
        assert marker not in json.dumps([top, last]), "parse_record copies only the fields it validates"
        for rec in (top, last):
            summary, body = m.notification_for(rec["kind"], rec["result"])
            argv = m.notify_argv(["notify-send"], summary, body)
            assert marker not in json.dumps(argv), argv
        assert marker not in json.dumps(m.status(m.parse_record(dict(watching, label=marker))[0], 150.0))

        # The closed table.
        phrases = set()
        for kind in WATCH_KINDS:
            for result in WATCH_RESULTS:
                got = m.notification_for(kind, result)
                if result == "cancelled":
                    assert got is None
                    continue
                summary, body = got
                assert summary and body and marker not in summary + body
                if result == "confirmed":
                    assert summary.startswith("Watch: ") and summary.endswith(" \u2014 condition met"), summary
                    phrases.add(summary[len("Watch: "):-len(" \u2014 condition met")])
                elif result == "not_confirmed":
                    assert summary.startswith("Watch: ") and summary.endswith(
                        " \u2014 not met before the time limit"), summary
                elif result == "observation_denied":
                    assert summary == "Watch stopped: screen reading is paused", summary
                else:
                    assert summary == "Watch stopped: the desktop could not be read", summary
        assert len(phrases) == len(WATCH_KINDS), phrases
        assert m.notification_for("text", "confirmed") is None and m.notification_for("layer", "maybe") is None
        assert m.notify_argv(["/x/notify-send"], "S", "B") == ["/x/notify-send", "-a", "nixi-mirror-watch", "--", "S", "B"]
    finally:
        _watch_restore(env, saved)
        shutil.rmtree(bins, ignore_errors=True)
    print("  ok  the watch helper's gate stays shut outside Mechanic+Claude+watch-capable ai-mirror, "
          "and it reads, validates and words records safely")


WATCH_HELPER = os.path.join(ROOT, "bin", "nixi-watch-attention")

# The kill-before-success harness (#266 step 2). It runs in its own process, made a child subreaper, so the fake
# notify that a SIGKILLed helper leaves behind is reparented here and can be reaped. A plain test process cannot.
WATCH_KILL_HARNESS = r'''
import ctypes, os, signal, subprocess, sys, time
libc = ctypes.CDLL(None, use_errno=True)
assert libc.prctl(36, 1, 0, 0, 0) == 0, "PR_SET_CHILD_SUBREAPER"
helper, rig = sys.argv[1], sys.argv[2]
pidf, calls = os.path.join(rig, "pid"), os.path.join(rig, "calls")

def start():
    return subprocess.Popen([sys.executable, helper], stdin=subprocess.PIPE, stdout=subprocess.DEVNULL)

def wait_pid():
    for _ in range(200):
        try:
            text = open(pidf).read().strip()
            if text:
                return int(text)
        except FileNotFoundError:
            pass
        time.sleep(0.05)
    sys.exit("the fake notify never started")

first = start()
fake = wait_pid()
# Only the helper is killed, as a shell restart or crash would: its blocked notifier must not outlive it.
first.kill()
first.wait()
alive = True
for _ in range(60):
    if os.waitpid(fake, os.WNOHANG)[0] == fake:
        alive = False
        break
    time.sleep(0.05)
os.unlink(pidf)
os.unlink(os.path.join(rig, "block"))
second = start()
for _ in range(120):
    if os.path.exists(calls):
        break
    time.sleep(0.05)
time.sleep(2.5)
if alive:
    # The orphaned notifier survived: let it finish, as a slow notification daemon eventually would.
    with open(os.path.join(rig, "fifo"), "w") as f:
        f.write("go\n")
    os.waitpid(fake, 0)
second.stdin.close()
second.wait(timeout=5)
print(len(open(calls).read().splitlines()) if os.path.exists(calls) else 0)
'''


def _watch_rig():
    """A fresh HOME and runtime dir with Mechanic + Claude settings, a fake ai-mirror and a fake notify-send that
    record their argv into the rig directory. Returns (env, saved, rig)."""
    env, saved = _watch_env()
    home, runtime = env["HOME"], env["XDG_RUNTIME_DIR"]
    rig = tempfile.mkdtemp()
    cfg = os.path.join(home, ".config", "omarchy")
    os.makedirs(cfg)
    with open(os.path.join(cfg, "nixi.json"), "w") as f:
        json.dump({"trust": "mechanic", "agent": "claude"}, f)
    os.mkdir(os.path.join(runtime, "ai-mirror"), 0o700)
    mirror = _watch_script(os.path.join(rig, "mirror"), (
        'case "$1 $2" in\n'
        '  "watch --help") exit 0 ;;\n'
        '  "watch cancel") printf "%s %s\\n" "$0" "$*" >> "@RIG@/cancel"; exit 0 ;;\n'
        'esac\nexit 2').replace("@RIG@", rig))
    # Shell builtins only: a killed fake must leave no grandchild behind.
    notify = _watch_script(os.path.join(rig, "notify"), (
        'echo $$ > "@RIG@/pid"\n'
        'if [ -e "@RIG@/block" ]; then read x < "@RIG@/fifo"; fi\n'
        'if [ -e "@RIG@/fail" ]; then exit 1; fi\n'
        'printf "%s\\n" "$*" >> "@RIG@/calls"').replace("@RIG@", rig))
    env["NIXI_AI_MIRROR_COMMAND"] = json.dumps([mirror, "mcp"])
    env["NIXI_NOTIFY_COMMAND"] = json.dumps([notify])
    return env, saved, rig


def _watch_state_path(env):
    return os.path.join(env["HOME"], ".local", "state", "nixi", "watch-seen.json")


def _watch_seed(env, seen=()):
    path = _watch_state_path(env)
    os.makedirs(os.path.dirname(path), mode=0o700, exist_ok=True)
    with open(path, "w") as f:
        json.dump({"seeded": True, "seen": list(seen), "stale": []}, f)
    os.chmod(path, 0o600)


def _watch_put(env, record):
    """Write watch.json atomically, as ai-mirror does; None removes it."""
    path = os.path.join(env["XDG_RUNTIME_DIR"], "ai-mirror", "watch.json")
    if record is None:
        if os.path.exists(path):
            os.unlink(path)
        return
    tmp = path + ".tmp"
    with open(tmp, "w") as f:
        json.dump(record, f)
    os.chmod(tmp, 0o600)
    os.replace(tmp, path)


def _wid(n):
    return "%024x" % n


def _ended(n, result, ended_at=200.0, kind="layer", last=None):
    return {"id": _wid(n), "phase": "ended", "kind": kind, "result": result, "started_at": 100.0,
            "expires_at": 700.0, "ended_at": ended_at, "deadline": 1.0, "label": "x", "absent": False,
            "last": last}


def _watching(n, expires_at=10 ** 10, kind="layer", last=None):
    return {"id": _wid(n), "phase": "watching", "kind": kind, "result": None, "started_at": 100.0,
            "expires_at": expires_at, "ended_at": None, "deadline": 1.0, "label": "x", "absent": False,
            "last": last}


def _as_last(rec):
    return {k: rec[k] for k in ("id", "kind", "result", "ended_at")}


def _watch_lines(rig, name="calls"):
    try:
        return open(os.path.join(rig, name)).read().splitlines()
    except FileNotFoundError:
        return []


def _watch_wait(pred, timeout=6.0):
    import time
    end = time.monotonic() + timeout
    while time.monotonic() < end:
        if pred():
            return True
        time.sleep(0.05)
    return pred()


def _watch_start(env, rig, tag):
    out = open(os.path.join(rig, "out-" + tag), "w")
    try:
        return subprocess.Popen([sys.executable, WATCH_HELPER], stdin=subprocess.PIPE, stdout=out,
                                stderr=subprocess.DEVNULL, env=env)
    finally:
        out.close()


def _watch_stop(proc):
    """Close stdin and require the helper to exit within 2 s."""
    import time
    if proc.poll() is not None:
        return
    proc.stdin.close()
    t0 = time.monotonic()
    try:
        proc.wait(timeout=5)
    except subprocess.TimeoutExpired:
        proc.kill()
        proc.wait()
        raise AssertionError("the helper ignored EOF on stdin") from None
    assert time.monotonic() - t0 < 2.0, "EOF on stdin exits within 2 s"


def _watch_rig_done(env, saved, rig, procs=()):
    for p in procs:
        if p.poll() is None:
            p.kill()
            p.wait()
    _watch_restore(env, saved)
    shutil.rmtree(rig, ignore_errors=True)


def test_watch_attention_record():
    """#266 step 2: the once-per-id record, the first-run seed, stale records, the 1 s loop, cancel and the closing
    notice. Real processes for every concurrency case; an injected clock for the rest."""
    import io
    import signal
    import stat
    import time
    summaries = {"confirmed": "Watch: a layer \u2014 condition met",
                 "not_confirmed": "Watch: a layer \u2014 not met before the time limit",
                 "unavailable": "Watch stopped: the desktop could not be read",
                 "observation_denied": "Watch stopped: screen reading is paused"}
    body = "An ai-mirror watch ended."

    def settle():
        time.sleep(2.5)                          # more than two polls

    # --- One call per notifying result, from a real helper on a seeded record. ---
    env, saved, rig = _watch_rig()
    procs = []
    try:
        _watch_seed(env)
        procs.append(_watch_start(env, rig, "a"))
        prev = None
        for n, result in enumerate(("confirmed", "not_confirmed", "unavailable", "observation_denied"), 1):
            rec = _ended(n, result, last=prev and _as_last(prev))
            _watch_put(env, rec)
            _watch_wait(lambda n=n: len(_watch_lines(rig)) >= n)
            got = _watch_lines(rig)
            assert len(got) == n, "one call per notifying result: %r after %s" % (got, result)
            assert got[-1] == "-a nixi-mirror-watch -- %s %s" % (summaries[result], body), got[-1]
            prev = rec
        _watch_put(env, _ended(5, "cancelled", last=_as_last(prev)))
        settle()
        assert len(_watch_lines(rig)) == 4, "cancelled gives no call"
        # An id seen only in last.
        _watch_put(env, _watching(6, last=_as_last(_ended(7, "confirmed"))))
        _watch_wait(lambda: len(_watch_lines(rig)) >= 5)
        settle()
        assert len(_watch_lines(rig)) == 5, "an id seen only in last gives one call: %r" % _watch_lines(rig)
        out = [json.loads(x) for x in open(os.path.join(rig, "out-a")).read().splitlines()]
        assert {"type": "watch", "running": True, "kind": "layer", "expiresAt": 10 ** 10} in out, out
        _watch_stop(procs[0])
        # A restart gives no second call.
        procs.append(_watch_start(env, rig, "b"))
        settle()
        assert len(_watch_lines(rig)) == 5, "a helper restart gives no second call"
        # cancel spawns exactly [<fake>, "watch", "cancel"] and reports its code.
        procs[1].stdin.write(b'{"type":"cancel"}\n')
        procs[1].stdin.flush()
        _watch_wait(lambda: '"cancelled"' in open(os.path.join(rig, "out-b")).read())
        assert _watch_lines(rig, "cancel") == [os.path.join(rig, "mirror") + " watch cancel"], \
            _watch_lines(rig, "cancel")
        out = [json.loads(x) for x in open(os.path.join(rig, "out-b")).read().splitlines()]
        assert {"type": "cancelled", "code": 0} in out, out
        _watch_stop(procs[1])
    finally:
        _watch_rig_done(env, saved, rig, procs)

    # --- Two helpers on a seeded record, then one new result: one call in total. ---
    env, saved, rig = _watch_rig()
    procs = []
    try:
        _watch_seed(env)
        procs += [_watch_start(env, rig, "a"), _watch_start(env, rig, "b")]
        time.sleep(0.5)
        _watch_put(env, _ended(1, "confirmed"))
        _watch_wait(lambda: _watch_lines(rig))
        settle()
        assert len(_watch_lines(rig)) == 1, "two helpers notify once: %r" % _watch_lines(rig)
    finally:
        _watch_rig_done(env, saved, rig, procs)

    # --- A fresh HOME with an ended record and two helpers together: the first run seeds, zero calls. ---
    env, saved, rig = _watch_rig()
    procs = []
    try:
        _watch_put(env, _ended(1, "confirmed", last=_as_last(_ended(2, "not_confirmed"))))
        procs += [_watch_start(env, rig, "a"), _watch_start(env, rig, "b")]
        _watch_wait(lambda: os.path.exists(_watch_state_path(env)))
        settle()
        assert _watch_lines(rig) == [], "the first run seeds silently: %r" % _watch_lines(rig)
        assert stat.S_IMODE(os.stat(_watch_state_path(env)).st_mode) == 0o600
    finally:
        _watch_rig_done(env, saved, rig, procs)

    # --- A fresh HOME with no watch.json, then a result: one call. ---
    env, saved, rig = _watch_rig()
    procs = []
    try:
        procs.append(_watch_start(env, rig, "a"))
        assert _watch_wait(lambda: os.path.exists(_watch_state_path(env))), "the empty first run sets seeded"
        _watch_put(env, _ended(1, "confirmed"))
        _watch_wait(lambda: _watch_lines(rig))
        settle()
        assert len(_watch_lines(rig)) == 1, "a result after an empty first run notifies: %r" % _watch_lines(rig)
    finally:
        _watch_rig_done(env, saved, rig, procs)

    # --- Kill before success, in the subreaper harness: exactly one completed call. ---
    env, saved, rig = _watch_rig()
    try:
        _watch_seed(env)
        _watch_put(env, _ended(1, "confirmed"))
        os.mkfifo(os.path.join(rig, "fifo"))
        open(os.path.join(rig, "block"), "w").close()
        r = subprocess.run([sys.executable, "-c", WATCH_KILL_HARNESS, WATCH_HELPER, rig], env=env,
                           capture_output=True, text=True, timeout=60)
        assert r.returncode == 0, r.stderr[-800:]
        assert r.stdout.strip() == "1", "kill before success: %r %r" % (r.stdout, _watch_lines(rig))
    finally:
        _watch_rig_done(env, saved, rig)

    # --- Lock recovery: a holder that dies releases the lock; the next helper notifies once. ---
    env, saved, rig = _watch_rig()
    procs = []
    try:
        _watch_seed(env)
        lock = _watch_state_path(env) + ".lock"
        holder = subprocess.Popen([sys.executable, "-c",
                                   "import fcntl, os, sys\n"
                                   "fd = os.open(sys.argv[1], os.O_RDWR | os.O_CREAT, 0o600)\n"
                                   "fcntl.flock(fd, fcntl.LOCK_EX)\n"
                                   "print('locked', flush=True)\n"
                                   "sys.stdin.read()\n", lock],
                                  stdin=subprocess.PIPE, stdout=subprocess.PIPE, text=True)
        procs.append(holder)
        assert holder.stdout.readline().strip() == "locked"
        holder.send_signal(signal.SIGKILL)
        holder.wait()
        _watch_put(env, _ended(1, "confirmed"))
        procs.append(_watch_start(env, rig, "a"))
        _watch_wait(lambda: _watch_lines(rig))
        settle()
        assert len(_watch_lines(rig)) == 1, "lock recovery: %r" % _watch_lines(rig)
    finally:
        _watch_rig_done(env, saved, rig, procs)

    # --- In-process cases, on an injected clock. ---
    env, saved, rig = _watch_rig()
    try:
        m = load("nixi_watch_attention", "bin/nixi-watch-attention")
        clock = [1000.0]

        def tracker(results=None, sent=None):
            sent = [] if sent is None else sent
            results = [] if results is None else results

            def notify(argv):
                sent.append(argv)
                return results.pop(0) if results else True
            out = io.StringIO()
            return m.Tracker(env, out, now=lambda: clock[0], notify=notify), sent, out

        def lines(out):
            return [json.loads(x) for x in out.getvalue().splitlines()]

        def fresh(seen=()):
            _watch_put(env, None)
            _watch_seed(env, seen)

        # A failed notify then a success: one recorded call.
        fresh()
        _watch_put(env, _ended(1, "confirmed"))
        t, sent, out = tracker([False, True])
        t.poll()
        t.poll()
        t.poll()
        assert len(sent) == 2, sent
        assert _wid(1) in json.load(open(_watch_state_path(env)))["seen"]
        # Three failures: a diagnostic and no fourth try.
        fresh()
        _watch_put(env, _ended(2, "confirmed"))
        t, sent, out = tracker([False, False, False, False])
        for _ in range(5):
            t.poll()
        assert len(sent) == 3, sent
        assert [x for x in lines(out) if x["type"] == "diagnostic"], lines(out)
        assert _wid(2) in json.load(open(_watch_state_path(env)))["seen"]

        # An unreadable or invalid state file: a silent seed.
        for junk in ("{not json", json.dumps({"seeded": "yes", "seen": 5}), "x" * (128 * 1024)):
            _watch_put(env, _ended(3, "confirmed"))
            with open(_watch_state_path(env), "w") as f:
                f.write(junk)
            t, sent, out = tracker()
            t.poll()
            t.poll()
            assert sent == [], (junk[:20], sent)
            st = json.load(open(_watch_state_path(env)))
            assert st["seeded"] is True and _wid(3) in st["seen"], st

        # A state write that fails once after a successful send is retried, not resent (r1 F5).
        fresh()
        _watch_put(env, _ended(4, "confirmed"))
        real_save, all_sent, failures = m.save_state, [], [1]

        def flaky(dfd, state):
            if failures and _wid(4) in state["seen"]:      # the write that records the send
                failures.pop()
                raise OSError("disk full")
            return real_save(dfd, state)
        m.save_state = flaky
        try:
            t, _, out = tracker(sent=all_sent)
            t.poll()
            t.poll()
        finally:
            m.save_state = real_save
        assert _wid(4) in json.load(open(_watch_state_path(env)))["seen"], "the failed write was retried"
        t, _, out = tracker(sent=all_sent)
        t.poll()
        t.poll()
        assert len(all_sent) == 1, "a transient write failure must not repeat the notification: %d" % len(all_sent)

        # Stale: running turns false at expires_at; no call through +10; past +10 silent, also later in last.
        fresh()
        _watch_put(env, _watching(5, expires_at=1000.0))
        clock[0] = 999.0
        t, sent, out = tracker()
        t.poll()
        assert lines(out)[-1] == {"type": "watch", "running": True, "kind": "layer", "expiresAt": 1000.0}
        clock[0] = 1000.0
        t.poll()
        assert lines(out)[-1]["running"] is False, lines(out)
        for c in (1005.0, 1010.0, 1011.0):
            clock[0] = c
            t.poll()
        assert sent == [], sent
        assert lines(out)[-1]["running"] is False
        _watch_put(env, _watching(6, last=_as_last(_ended(5, "not_confirmed", ended_at=1000.0))))
        t.poll()
        assert sent == [], "a stale id later only in last stays silent: %r" % sent
        t2, sent2, _ = tracker()
        t2.poll()
        assert sent2 == [], "and a restarted helper agrees (stale is recorded): %r" % sent2
        # A stale id that later ends at the top level notifies.
        fresh()
        _watch_put(env, _watching(7, expires_at=1000.0))
        clock[0] = 1020.0
        t, sent, out = tracker()
        t.poll()
        _watch_put(env, _ended(7, "not_confirmed", ended_at=1021.0))
        t.poll()
        assert len(sent) == 1, "a stale id ended at the top level notifies: %r" % sent
        # Ended not_confirmed at the top level within +10: one call.
        fresh()
        _watch_put(env, _watching(8, expires_at=1000.0))
        clock[0] = 1004.0
        t, sent, out = tracker()
        t.poll()
        clock[0] = 1008.0
        _watch_put(env, _ended(8, "not_confirmed", ended_at=1005.0))
        t.poll()
        t.poll()
        assert len(sent) == 1 and summaries["not_confirmed"] in sent[0], sent

        # The closing notice.
        closing = "Watch ended: its conversation closed"

        def closing_case(steps):
            """steps: (clock, record or None to keep, action): 'poll', 'exited', or None to only write."""
            fresh()
            t, sent, out = tracker()
            for c, rec, action in steps:
                clock[0] = c
                if rec is not None:
                    _watch_put(env, rec)
                if action == "exited":
                    t.command({"type": "exited"})
                elif action == "poll":
                    t.poll()
            return [a for a in sent if closing in a], sent

        A = 11
        got, _ = closing_case([(100.0, _watching(A), "poll"), (101.0, None, "exited"),
                               (103.0, _ended(A, "cancelled", ended_at=102.5), "poll")])
        assert len(got) == 1, "cancelled after T within 5 s: one closing notice"
        assert got[0] == m.notify_argv(json.loads(env["NIXI_NOTIFY_COMMAND"]), closing, body), got
        got, _ = closing_case([(100.0, _watching(A), "poll"), (101.0, _ended(A, "cancelled", ended_at=100.0), "exited")])
        assert len(got) == 1, "already cancelled at T with ended_at = T - 1: one closing notice"
        got, _ = closing_case([(100.0, _watching(A), "poll"), (101.0, _ended(A, "cancelled", ended_at=100.5), "poll"),
                               (102.5, None, "exited")])
        assert len(got) == 1, "a poll saw it ended before exited: one closing notice"
        got, _ = closing_case([(100.0, _ended(1, "confirmed"), "poll"), (100.5, _ended(A, "cancelled", ended_at=100.4,
                                                                                  last=_as_last(_ended(1, "confirmed"))), None),
                               (100.6, None, "poll"), (101.0, None, "exited"), (102.0, None, "poll")])
        assert got == [], "a watch that starts and ends between polls gets no notice (the stated limit)"
        got, _ = closing_case([(100.0, _watching(A), "poll"), (101.0, None, "exited"),
                               (107.0, _ended(A, "cancelled", ended_at=107.0), "poll")])
        assert got == [], "ended_at after T + 5: no notice"
        got, _ = closing_case([(100.0, _watching(A), "poll"), (101.0, _ended(A, "cancelled", ended_at=98.5), "exited")])
        assert got == [], "ended_at before T - 2: no notice"
        got, _ = closing_case([(100.0, _watching(A), "poll"), (101.0, _ended(12, "cancelled", ended_at=101.0), "exited")])
        assert got == [], "another id: no notice"
        got, _ = closing_case([(100.0, None, "poll"), (101.0, None, "exited"),
                               (102.0, _ended(A, "cancelled", ended_at=101.5), "poll")])
        assert got == [], "nothing running: no notice"
        got, _ = closing_case([(100.0, _watching(A), "poll"), (104.5, None, "exited"),
                               (105.0, _ended(A, "cancelled", ended_at=104.6), "poll")])
        assert got == [], "seen watching more than 3 s before T: no candidate"
        # The stall path sends the same exited; a second one adds nothing.
        got, _ = closing_case([(100.0, _watching(A), "poll"), (101.0, _ended(A, "cancelled", ended_at=100.8), "exited"),
                               (101.5, None, "exited"), (102.0, None, "poll")])
        assert len(got) == 1, "a bridge exit after the close adds no second notice: %r" % got
        # PR #268 review: a validated closing notice whose send failed (the notifier may take 10 s) is retried
        # after the 7 s window has passed.
        fresh()
        t, sent, out = tracker(results=[False])
        clock[0] = 100.0
        _watch_put(env, _watching(A))
        t.poll()
        clock[0] = 101.0
        _watch_put(env, _ended(A, "cancelled", ended_at=100.8))
        t.command({"type": "exited"})
        clock[0] = 111.0
        t.poll()
        got = [a for a in sent if closing in a]
        assert len(got) == 2, "a failed closing notice is retried after its window: %r" % got
    finally:
        _watch_rig_done(env, saved, rig)
    print("  ok  the watch helper notifies once per id across restarts, helpers and kills, seeds silently, "
          "ignores stale records, cancels, and gives the closing notice")



def test_watch_attention_card():
    """#266 step 4: Ask.qml runs one watch helper per shell and tells it when a conversation goes away; the card
    shows the running watch and can cancel it. Text checks only: no CI test runs the QML."""
    ask = open(os.path.join(ROOT, "Ask.qml")).read()
    card = open(os.path.join(ROOT, "Conversation.qml")).read()
    assert ask.count('"nixi-watch-attention"') == 1, "exactly one helper literal (package.nix pins it)"
    lit = ask.index('"nixi-watch-attention"')
    proc = _block(ask, ask.rindex("Process {", 0, lit))
    assert '"nixi-watch-attention"' in proc and "stdinEnabled: true" in proc and "SplitParser" in proc, proc
    for prop in ("watchRunning", "watchKind", "watchExpiresAt"):
        assert re.search(r"property \w+ " + prop + r":", ask), prop
    exited = _block(ask, ask.index("function conversationExited"))
    assert '"exited"' in exited, exited
    assert '"cancel"' in _block(ask, ask.index("function cancelWatch"))
    assert "conversationExited()" in _block(ask, ask.index("function removeConversation")), \
        "removeConversation sends exited"
    settings = _block(ask, ask.index("id: settingsFile") - 20)
    failed = settings[settings.index("onLoadFailed"):]
    assert "restartWatch()" in _block(failed, 0), "a restart from onLoadFailed"
    assert "restartWatch()" in _block(settings, settings.index("onLoaded")), "a restart from onLoaded"
    assert "watchManager = root" in _block(ask, ask.index("function createConversation"))
    # The Omarchy default agent is a gate input too (diff review r1 F3): its changes restart the helper.
    assert "id: defaultAgentFile" in ask, "the Omarchy default agent is not watched"
    agent_file = _block(ask, ask.index("id: defaultAgentFile") - 20)
    assert "/.config/omarchy/defaults/agent" in agent_file and "watchChanges: true" in agent_file, agent_file
    for handler in ("onLoaded", "onLoadFailed"):
        assert "restartWatch()" in agent_file[agent_file.index(handler):].split("\n")[0], handler
    # The card: the manager hears about an agent exit even when the card is closed.
    agent = _block(card, card.index("id: agent") - 20)
    on_exit = _block(agent, agent.index("onExited"))
    assert "conversationExited()" in on_exit, on_exit
    assert on_exit.index("conversationExited()") < on_exit.index("if (!root.opened) return"), on_exit
    assert re.search(r'text:\s*"Cancel"\s*\n\s*onClicked:[^\n]*cancelWatch\(\)', card), "a Cancel that calls cancelWatch"
    assert "Watching for" in card and "min left" in card
    print("  ok  the card runs one watch helper, sends exited, restarts on settings, and shows Cancel")


def test_watch_attention_packaged():
    """#266 step 5: both install paths ship the helper, the store copy is wrapped and compiled, the built Ask.qml
    names it by store path, and CI lints it."""
    nix = open(os.path.join(ROOT, "nix", "package.nix")).read()
    loop = re.search(r"for p in ([^;]*); do", nix)
    assert loop and "nixi-watch-attention" in loop.group(1).split(), "the helper is not in package.nix's Python loop"
    check = nix[nix.index("installCheckPhase"):]
    assert "$out/bin/.nixi-watch-attention-wrapped" in check[:check.index("nixi_safeio.py")], \
        "the wrapped helper is not py_compiled in installCheck"
    at = nix.find("wrapProgram $out/bin/nixi-watch-attention")
    assert at >= 0, "the helper is not wrapped"
    wrap = nix[at:nix.index("\n\n", at)]
    assert "--set NIXI_NOTIFY_COMMAND" in wrap and "libnotify}/bin/notify-send" in wrap, wrap
    assert "${mirrorFlag}" in wrap and "mirrorFlag" in nix[nix.index("adapterFlags ="):nix.index("in\nstdenvNoCC")], \
        "one mirrorFlag, used by the bridge and the helper"
    assert re.search(r"substituteInPlace \$plugin/Ask\.qml\s*\\\s*--replace-fail '\"nixi-watch-attention\"'", nix), \
        "the built Ask.qml does not pin the helper"
    install = open(os.path.join(ROOT, "install.py")).read()
    tup = re.search(r'for b in \(([^)]*)\):\n\s*j\.place\(BIN, b', install)
    assert tup and '"nixi-watch-attention"' in tup.group(1), "install.py does not install the helper"
    ci = open(os.path.join(ROOT, ".github", "workflows", "ci.yml")).read()
    ruff = re.search(r"for f in (bin/[^;]*); do\n\s*cp", ci)
    assert ruff and "bin/nixi-watch-attention" in ruff.group(1).split(), "CI's ruff loop skips the helper"
    print("  ok  the watch helper is packaged, wrapped, compiled, pinned in Ask.qml, installed and linted")


def test_watch_attention_docs():
    """#266 step 6: both briefs teach one bounded watch and how to stop it; the README says what notifies."""
    for name in ("share/CLAUDE.md", "share/AGENTS.md"):
        brief = open(os.path.join(ROOT, name)).read()
        for part in ("mcp__ai-mirror__watch", "action: start", "one predicate", "1800", "Cancel", "kill switch",
                     "never retry"):
            assert part in brief, "%s lacks %r" % (name, part)
    readme = open(os.path.join(ROOT, "README.md")).read()
    assert "**Watching for something.**" in readme, "README lacks the paragraph"
    para = readme[readme.index("**Watching for something.**"):].split("\n\n")[0]
    for part in ("30 minutes", "Cancel", "Guide"):
        assert part in para, "README's paragraph lacks %r" % part
    print("  ok  the briefs and README describe the watch, its limit and how to stop it")


def test_result_check_brief():
    """#277 step 1: both briefs have one Checking the result paragraph: expect, look once, confirm or say so."""
    for name in ("share/CLAUDE.md", "share/AGENTS.md"):
        brief = open(os.path.join(ROOT, name)).read()
        assert brief.count("Checking the result:") == 1, "%s needs exactly one Checking the result paragraph" % name
        para = " ".join(brief[brief.index("Checking the result:"):].split("\n\n")[0].split())
        for part in ("state the end state you expect", "After the last action, check it once with a separate observation",
                     "prefer a wait predicate, `a11y_find`, the window list or a browser read over a screenshot",
                     "Say the task is done only if that observation shows the end state", "I couldn't confirm it"):
            assert part in para, "%s's paragraph lacks %r" % (name, part)
    print("  ok  the briefs say to check the task's result once before saying it is done")


def test_point_brief():
    """#265 step 1: both briefs, in their Pointing paragraph, say when to call point, what a miss means and the fallback."""
    paras = []
    for name in ("share/CLAUDE.md", "share/AGENTS.md"):
        brief = open(os.path.join(ROOT, name)).read()
        assert brief.count("Pointing:") == 1, "%s needs exactly one Pointing paragraph" % name
        para = " ".join(brief[brief.index("Pointing:"):].split("\n\n")[0].split())
        paras.append(para)
        for part in ("where something is on the desktop and `mcp__ai-mirror__point` is available, call it instead of "
                     "taking control",
                     "sends no input and needs no control grant",
                     "If the tool is not available, describe where it is from the local manual and KNOWLEDGE.md, "
                     "without asking for more access",
                     "`found: false` means the control is absent or withheld: say so, and never ask for control "
                     "just to find it",
                     "If no marker appears, describe where it is in words",
                     "Only if `ai-mirror doctor` reports `\"point\": \"unsupported\"`, suggest `omarchy-restart-shell`; "
                     "never run it yourself"):
            assert part in para, "%s's Pointing paragraph lacks %r" % (name, part)
    assert paras[0] == paras[1], "the two Pointing paragraphs differ"
    print("  ok  the briefs' Pointing paragraph is conditional, handles a miss and suggests, never runs, the restart")


def test_watch_attention_review_r1():
    """#266 diff review r1: each case fails on the helper as committed in 7293840."""
    import io
    env, saved, rig = _watch_rig()
    procs = []
    try:
        m = load("nixi_watch_attention", "bin/nixi-watch-attention")
        cfg = os.path.join(env["HOME"], ".config", "omarchy")
        os.makedirs(os.path.join(cfg, "defaults"), exist_ok=True)
        local, default = os.path.join(cfg, "nixi.json"), os.path.join(cfg, "defaults", "agent")

        def settings(raw, agent=None):
            with open(local, "wb") as f:
                f.write(raw if isinstance(raw, bytes) else raw.encode())
            if agent is None:
                if os.path.exists(default):
                    os.unlink(default)
            else:
                with open(default, "w") as f:
                    f.write(agent + "\n")

        # F1: the bridge's JSON.parse rejects a BOM and NaN, so its local settings are {} and trust is Guide.
        settings(b'\xef\xbb\xbf{"trust": "mechanic"}', "claude")
        assert m.gate(env) is False, "F1: a BOM-prefixed local file must not open the gate"
        settings('{"trust": "mechanic", "agent": "claude", "pad": NaN}')
        assert m.gate(env) is False, "F1: NaN is not JSON to the bridge"
        # Ask.qml's QML text decoding may read past a BOM that Node rejects, and pick a local agent the bridge
        # never saw: a BOM fails closed even where shared trust and the default would open the gate.
        shared = os.path.join(cfg, "nixi-shared.json")
        with open(shared, "w") as f:
            f.write('{"trust": "mechanic"}')
        settings(b'\xef\xbb\xbf{"agent": "codex"}', "claude")
        try:
            assert m.gate(env) is False, "F1: a BOM-prefixed local file fails closed"
        finally:
            os.unlink(shared)
        # F2: Ask.qml turns agent true into "true", which resolveHarness rejects.
        for value in ("true", "5", '{"a": 1}'):
            settings('{"trust": "mechanic", "agent": %s}' % value, "claude")
            assert m.gate(env) is False, "F2: agent %s must not fall back to the default" % value
        for value in ("false", "0", '""', "null"):
            settings('{"trust": "mechanic", "agent": %s}' % value, "claude")
            assert m.gate(env) is True, "F2: a falsy agent %s still means the default" % value

        # F9: a nesting error from the parser gives no record, no gate and a first run, never an exception.
        real_loads = m.json.loads

        def deep(*a, **kw):
            raise RecursionError("maximum recursion depth exceeded")
        _watch_put(env, _ended(1, "confirmed"))
        settings('{"trust": "mechanic", "agent": "claude"}')
        m.json.loads = deep
        try:
            got = []
            for fn in (lambda: m.read_watch(env["XDG_RUNTIME_DIR"]), lambda: m.gate(env)):
                try:
                    got.append(fn())
                except RecursionError:
                    got.append("raised")
        finally:
            m.json.loads = real_loads
        assert got == [None, False], "F9: %r" % got
        # F10: an integer too large for a float is a bad time, not a crash.
        try:
            top, _ = m.parse_record(_ended(1, "confirmed", ended_at=10 ** 400))
        except OverflowError:
            top = "raised"
        assert top is None, "F10: %r" % top

        clock = [1000.0]

        def tracker(results, sent):
            def notify(argv):
                sent.append(argv)
                return results.pop(0) if results else True
            return m.Tracker(env, io.StringIO(), now=lambda: clock[0], notify=notify)

        def fresh():
            _watch_put(env, None)
            _watch_seed(env)

        # F4: a result first seen in last whose send fails is retried after last moves on.
        fresh()
        _watch_put(env, _watching(9, last=_as_last(_ended(1, "confirmed"))))
        sent = []
        t = tracker([False], sent)
        t.poll()
        _watch_put(env, _watching(9, last=_as_last(_ended(2, "not_confirmed"))))
        t.poll()
        t.poll()
        seen = json.load(open(_watch_state_path(env)))["seen"]
        assert len(sent) == 3 and _wid(1) in seen and _wid(2) in seen, "F4: %d sends, seen %r" % (len(sent), seen)

        # F7: three attempts in all, across helpers and restarts.
        fresh()
        _watch_put(env, _ended(3, "confirmed"))
        sent = []
        a, b = tracker([False] * 9, sent), tracker([False] * 9, sent)
        for t in (a, b, a, b, a, tracker([False] * 9, sent)):
            t.poll()
        assert len(sent) == 3, "F7: %d attempts" % len(sent)
        assert _wid(3) in json.load(open(_watch_state_path(env)))["seen"]

        # F8: a watch already stale on the first run is recorded, so its made-up ending stays silent.
        _watch_put(env, _watching(4, expires_at=1000.0))
        os.unlink(_watch_state_path(env))
        clock[0] = 1020.0
        sent = []
        t = tracker([], sent)
        t.poll()
        _watch_put(env, _watching(5, last=_as_last(_ended(4, "not_confirmed", ended_at=1000.0))))
        tracker([], sent).poll()
        assert sent == [], "F8: %r" % sent

        # F3: the Omarchy default agent changes under a running helper: it turns off by itself.
        _watch_put(env, None)
        _watch_seed(env)
        settings('{"trust": "mechanic"}', "claude")
        procs.append(_watch_start(env, rig, "f3"))
        out = os.path.join(rig, "out-f3")
        assert _watch_wait(lambda: '"watch"' in open(out).read()), "F3: the helper did not start"
        with open(default, "w") as f:
            f.write("codex\n")
        assert _watch_wait(lambda: procs[0].poll() is not None, 5.0), "F3: the helper kept running under codex"
        assert {"type": "off"} in [json.loads(x) for x in open(out).read().splitlines()]
    finally:
        _watch_rig_done(env, saved, rig, procs)
    print("  ok  diff review r1: bridge JSON and agent semantics, retained retries, a shared attempt budget, "
          "first-run stale, parser errors, huge times, and a gate re-checked while running")


def test_watch_attention_review_r2():
    """#266 diff review r2: each case fails on the helper as it stood after the r1 fixes."""
    import io
    env, saved, rig = _watch_rig()
    try:
        m = load("nixi_watch_attention", "bin/nixi-watch-attention")
        cfg = os.path.join(env["HOME"], ".config", "omarchy")
        os.makedirs(os.path.join(cfg, "defaults"), exist_ok=True)
        local, shared = os.path.join(cfg, "nixi.json"), os.path.join(cfg, "nixi-shared.json")

        def settings(raw, agent="claude", shared_raw=None):
            with open(local, "w") as f:
                f.write(raw)
            with open(os.path.join(cfg, "defaults", "agent"), "w") as f:
                f.write(agent + "\n")
            if shared_raw is None:
                if os.path.exists(shared):
                    os.unlink(shared)
            else:
                with open(shared, "w") as f:
                    f.write(shared_raw)

        # F2: a valid huge integer keeps the local file, and its Guide, as Node keeps it.
        settings('{"trust": "guide", "pad": %s}' % ("9" * 5000), shared_raw='{"trust": "mechanic", "agent": "claude"}')
        assert m.settings_gate(env) is False, "F2: a huge integer dropped the local trust: guide"
        # F7: Ask.qml's String(array) joins the elements.
        for value, default, want in (('["claude"]', "codex", True), ('[["claude"]]', "codex", True),
                                     ("[]", "claude", True), ("[null]", "claude", True),
                                     ('["codex"]', "claude", False), ('["claude", "x"]', "claude", False)):
            settings('{"trust": "mechanic", "agent": %s}' % value, default)
            assert m.settings_gate(env) is want, "F7: agent %s with default %s" % (value, default)
        settings('{"trust": "mechanic", "agent": "claude"}')

        # F8: a refused prctl stops the notifier before exec.
        real_libc, parent = m._LIBC, os.getpid()
        m._LIBC = type("Denied", (), {"prctl": staticmethod(lambda *a: -1)})()
        try:
            child = os.fork()
            if child == 0:
                try:
                    m._die_with(parent)()
                    os._exit(0)
                except BaseException:
                    os._exit(2)
            code = os.waitstatus_to_exitcode(os.waitpid(child, 0)[1])
        finally:
            m._LIBC = real_libc
        assert code == 1, "F8: the notifier went on after prctl failed (exit %d)" % code

        # F1: a command that arrives after the gate closed, before the next tick, is not acted on.
        settings('{"trust": "mechanic"}', "codex")
        r, w = os.pipe()
        os.write(w, b'{"type": "cancel"}\n{"type": "exited"}\n')
        os.close(w)
        out = io.StringIO()
        try:
            m.run(env, out, fd=r, interval=3600)
        finally:
            os.close(r)
        lines = [json.loads(x) for x in out.getvalue().splitlines()]
        assert not os.path.exists(os.path.join(rig, "cancel")) and {"type": "off"} in lines, "F1: %r" % lines
        settings('{"trust": "mechanic", "agent": "claude"}')

        clock = [1000.0]

        def tracker(results, sent):
            def notify(argv):
                sent.append(argv)
                return results.pop(0) if results else True
            out = io.StringIO()
            return m.Tracker(env, out, now=lambda: clock[0], notify=notify), out

        def fresh():
            _watch_put(env, None)
            _watch_seed(env)

        real_save = m.save_state

        # F3: no attempt without a recorded reservation: a failing record write never becomes unlimited sends.
        fresh()
        _watch_put(env, _ended(1, "confirmed"))
        sent = []
        m.save_state = lambda dfd, state: (_ for _ in ()).throw(OSError("read-only"))
        try:
            t, _ = tracker([False] * 9, sent)
            for _ in range(5):
                t.poll()
        finally:
            m.save_state = real_save
        assert sent == [], "F3: %d attempts with no reservation on record" % len(sent)

        # F4: a budget used up by a helper that died before settling is honoured by its replacement.
        fresh()
        with open(_watch_state_path(env), "w") as f:
            json.dump({"seeded": True, "seen": [], "stale": [], "tries": {_wid(2): 3}}, f)
        _watch_put(env, _ended(2, "confirmed"))
        sent = []
        t, out = tracker([], sent)
        t.poll()
        assert sent == [] and _wid(2) in json.load(open(_watch_state_path(env)))["seen"], "F4: %r" % sent
        assert "could not be sent" in out.getvalue()

        # F5: a replacement helper cannot rebuild a half-tried result the file no longer shows: it says so once
        # and settles it, so a failed send is never silently dropped. One still in the file is retried.
        fresh()
        with open(_watch_state_path(env), "w") as f:
            json.dump({"seeded": True, "seen": [], "stale": [], "tries": {_wid(5): 1, _wid(6): 1}}, f)
        _watch_put(env, _ended(6, "confirmed"))
        sent = []
        t, out = tracker([], sent)
        t.poll()
        st = json.load(open(_watch_state_path(env)))
        assert out.getvalue().count("could not be sent") == 1, "F5: %r" % out.getvalue()
        assert len(sent) == 1 and _wid(5) in st["seen"] and _wid(6) in st["seen"] and st["tries"] == {}, \
            "F5: %d sends, state %r" % (len(sent), st)

        # F6: the closing notice's record write is retried like any other.
        fresh()
        _watch_put(env, _watching(3))
        sent, failures = [], [1]

        def flaky(dfd, state):
            if failures and _wid(3) in state["seen"]:
                failures.pop()
                raise OSError("disk full")
            return real_save(dfd, state)
        t, _ = tracker([], sent)
        t.poll()
        _watch_put(env, _ended(3, "cancelled", ended_at=clock[0]))
        m.save_state = flaky
        try:
            t.command({"type": "exited"})
            t.poll()
        finally:
            m.save_state = real_save
        seen = json.load(open(_watch_state_path(env)))["seen"]
        assert len(sent) == 1 and _wid(3) in seen, "F6: %d sends, seen %r" % (len(sent), seen)
    finally:
        _watch_rig_done(env, saved, rig, [])
    print("  ok  diff review r2: commands behind the gate, huge integers, array agents, prctl refused, "
          "no send without a reservation, a used-up budget, and the closing notice's record write")


def test_watch_attention_review_r3():
    """#266 diff review r3: each case fails on the helper as committed in a82b803."""
    import io
    env, saved, rig = _watch_rig()
    try:
        m = load("nixi_watch_attention", "bin/nixi-watch-attention")
        cfg = os.path.join(env["HOME"], ".config", "omarchy")
        os.makedirs(os.path.join(cfg, "defaults"), exist_ok=True)
        local = os.path.join(cfg, "nixi.json")

        def settings(agent_json, default="claude"):
            with open(local, "w") as f:
                f.write('{"trust": "mechanic", "agent": %s}' % agent_json)
            with open(os.path.join(cfg, "defaults", "agent"), "w") as f:
                f.write(default + "\n")

        def gate():
            try:
                return m.settings_gate(env)
            except RecursionError:
                return "raised"

        # r3 F1: JavaScript's trim(), not Python's strip(): U+0085 is not whitespace to resolveHarness.
        for value, default, want in (('"\\u0085claude"', "codex", False), ('["\\u0085claude"]', "codex", False),
                                     ('"\\u00a0claude\\u3000"', "codex", True), ('""', "\u0085claude", False)):
            settings(value, default)
            assert gate() is want, "r3 F1: agent %s, default %r" % (value, default)
        assert m.mirror_command({"NIXI_AI_MIRROR_COMMAND": "\u0085" + json.dumps(["/x", "mcp"])}) is None, \
            "r3 F1: JSON.parse rejects a U+0085 the helper stripped"
        # r3 F6: a deeply nested agent list is a decision (off), never a crash.
        settings("[" * 2000 + '"claude"' + "]" * 2000, "codex")
        assert gate() is False, "r3 F6: %r" % gate()
        settings('"claude"')

        # r3 F2: the gate is re-checked before each command, not once per read.
        calls, real_command = [], m.Tracker.command

        def command(self, msg):
            calls.append(msg)
            settings('"codex"', "codex")        # the owner switches away while the first command runs
        m.Tracker.command = command
        r, w = os.pipe()
        os.write(w, b'{"type": "cancel"}\n{"type": "cancel"}\n')
        os.close(w)
        out = io.StringIO()
        try:
            m.run(env, out, fd=r, interval=3600)
        finally:
            m.Tracker.command = real_command
            os.close(r)
        assert len(calls) == 1 and '"off"' in out.getvalue(), "r3 F2: %d commands ran" % len(calls)
        settings('"claude"')

        clock = [1000.0]

        def tracker(results, sent):
            def notify(argv):
                sent.append(argv)
                return results.pop(0) if results else True
            out = io.StringIO()
            return m.Tracker(env, out, now=lambda: clock[0], notify=notify), out

        def state(**kw):
            _watch_put(env, None)
            _watch_seed(env)
            with open(_watch_state_path(env), "w") as f:
                json.dump({"seeded": True, "seen": [], "stale": [], "tries": {}, **kw}, f)

        def stored():
            return json.load(open(_watch_state_path(env)))
        real_save = m.save_state

        # r3 F7: one diagnostic per lost id.
        state(tries={_wid(5): 1, _wid(7): 1})
        t, out = tracker([], [])
        t.poll()
        assert out.getvalue().count("could not be sent") == 2, "r3 F7: %r" % out.getvalue()

        # r3 F5: a failed startup write is retried, and the diagnostic is not repeated.
        state(tries={_wid(5): 1})
        failures = [1]

        def flaky(dfd, st):
            if failures:
                failures.pop()
                raise OSError("disk full")
            return real_save(dfd, st)
        m.save_state = flaky
        try:
            t, out = tracker([], [])
            t.poll()
            t.poll()
        finally:
            m.save_state = real_save
        assert _wid(5) in stored()["seen"] and out.getvalue().count("could not be sent") == 1, \
            "r3 F5: %r, %r" % (stored(), out.getvalue())

        # r3 F4: a reservation whose write failed is not carried into the next id's write.
        state(tries={_wid(8): 1})
        _watch_put(env, _ended(9, "confirmed", last=_as_last(_ended(8, "confirmed"))))
        failures = [1]

        def flaky8(dfd, st):
            if failures and st["tries"].get(_wid(8)) == 2:
                failures.pop()
                raise OSError("disk full")
            return real_save(dfd, st)
        m.save_state = flaky8
        try:
            t, _ = tracker([False] * 9, [])
            t.poll()
        finally:
            m.save_state = real_save
        assert stored()["tries"].get(_wid(8)) == 1, "r3 F4: %r" % stored()["tries"]
    finally:
        _watch_rig_done(env, saved, rig, [])
    print("  ok  diff review r3: JavaScript trim, a nesting limit, the gate per command, a diagnostic per lost id, "
          "a retried startup write, and no leaked reservation")


if __name__ == "__main__":
    for name, fn in list(globals().items()):
        if name.startswith("test_") and callable(fn):
            fn()
    print("\nall checks passed")
