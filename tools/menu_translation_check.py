#!/usr/bin/env python3
"""Check the packaged MenuSearch.qml across live language changes (#2282)."""

import argparse
from collections import deque
import json
import os
from pathlib import Path
import re
import subprocess
import tempfile
import threading


FIXTURE = Path(__file__).resolve().parent / "fixtures/menu-translations"
OVERRIDE_LABEL = "My own menu label"
PREFIX = "NIXI_TRANSLATION "
SHELL = """
import QtQuick
import Quickshell
import "plugin" as Nixi

ShellRoot {
  Nixi.MenuSearch { id: menu; maxRows: 10000 }
  property var cases: CASES
  property int step: 0
  property double since: Date.now()
  Component.onCompleted: menu.query = cases[0].query

  Timer {
    interval: 100
    running: true
    repeat: true
    onTriggered: {
      const test = cases[step]
      if (!test) return
      const elapsed = Date.now() - since
      if (elapsed < menu.debounceMs) return
      const guardsReady = !menu.guardsPending && Object.keys(menu.items).every(id =>
        (!menu.items[id].when || Object.prototype.hasOwnProperty.call(menu.whenResults, id))
        && (!menu.items[id].checked || Object.prototype.hasOwnProperty.call(menu.checkedResults, id)))
      const rows = menu.rows.map(row => [row.id, row.label])
      rows.sort((a, b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)
      const seen = rows.map(row => JSON.stringify(row))
      const matches = guardsReady && (test.exact
        ? JSON.stringify(rows) === JSON.stringify(test.rows)
        : test.rows.every(row => seen.includes(JSON.stringify(row))))
      // FileViews and guard subprocesses settle asynchronously after each write.
      if (!matches && elapsed < 12000) return
      console.log("NIXI_TRANSLATION " + JSON.stringify({ index: step, rows, guardsReady }))
      step++
      if (!matches || step === cases.length) {
        Qt.quit()
        return
      }
      since = Date.now()
      menu.query = cases[step].query
    }
  }
}
"""


def load_menu(tree):
    raw = (tree / "default/omarchy/omarchy-menu.jsonc").read_text(encoding="utf-8")
    # The same JSONC rules as MenuModel.stripJsonc.
    raw = re.sub(r"^\s*//[^\n]*(\n|$)", "", raw, flags=re.M)
    menu = json.loads(re.sub(r",(\s*[}\]])", r"\1", raw))
    return menu.get("items", menu)


def scenario(tree, required):
    menu = load_menu(tree)
    catalog = json.loads((tree / "default/i18n/de/menu.json").read_text(encoding="utf-8"))
    english = {id: row.get("label") or id for id, row in menu.items() if isinstance(row, dict)}
    german = {
        id: catalog[id]["label"]
        for id, label in english.items()
        if catalog.get(id, {}).get("label") and catalog[id]["label"] != label
    }
    for id in required:
        if id not in german:
            raise SystemExit(f"phase b {id}: expected a default row with distinct English and German labels in {tree}")

    if tree == FIXTURE:
        translated = ["nixitest-alpha", "nixitest-beta"]
        override = "nixitest-gamma"
        query = "nixitest"
        # normalizeItem fills every field a user entry leaves out (action "",
        # label = id), so an override copies the row and changes its label.
        user = {override: {**menu[override], "label": OVERRIDE_LABEL}}
        search_cases = []
        target = translated[0]
        for name, word, label, other in (
            ("b German query", "fernrohr", german[target], english[target]),
            ("b English query", "telescope", english[target], german[target]),
        ):
            row = menu[target]
            other_fields = [target, other, row.get("description", "")]
            for terms in (row.get("aliases", []), row.get("searchTerms", [])):
                other_fields.extend([terms] if isinstance(terms, str) else terms)
            if word not in label.lower() or any(word in value.lower() for value in other_fields):
                raise SystemExit(f"phase {name} {target}: {word!r} must occur only in the queried label")
            search_cases.append((name, "de", word, {target: german[target]}))
    else:
        # A caller's tree (nixarchy's): no user rows, since any user entry is
        # normalized into a full row and would replace the label under test.
        # Each required row is searched by its own label, and only that row is
        # checked, because a real tree has neighbours that share label words.
        # The override (phase d) is the fixture's job.
        if not required:
            raise SystemExit("--require is needed with --tree")
        cases = []
        for name, language, label_of, want in (
            ("a English", None, english, english),
            ("b German", "de", german, german),
            ("b English query", "de", english, german),
            ("c missing catalog", "xx", english, english),
        ):
            for id in required:
                cases.append({"name": f"{name} {id}", "language": language, "exact": False,
                              "query": label_of[id].lower(), "rows": [[id, want[id]]]})
        return {}, cases

    visible = [*translated, override]
    for id in required:
        if id not in translated:
            raise SystemExit(f"phase b {id}: required row must remain available for translation")
    en_rows = {id: english[id] for id in visible}
    de_rows = {id: german[id] for id in visible}
    en_rows[override] = de_rows[override] = OVERRIDE_LABEL
    cases = [
        ("a English", None, query, en_rows),
        ("b German", "de", query, de_rows),
        *search_cases,
        ("c missing catalog", "xx", query, en_rows),
        ("d German with override", "de", query, de_rows),
    ]
    return user, [
        {"name": name, "language": language, "exact": True, "query": needle,
         "rows": sorted([id, label] for id, label in rows.items())}
        for name, language, needle, rows in cases
    ]


def run(work, plugin, tree, user, cases):
    (work / "plugin").symlink_to(plugin, target_is_directory=True)
    imports = work / "imports"
    commons = imports / "qs/Commons"
    commons.mkdir(parents=True)
    (commons / "qmldir").write_text("module qs.Commons\nsingleton Util 1.0 Util.qml\n", encoding="utf-8")
    (commons / "Util.qml").write_text("pragma Singleton\nimport QtQuick\nQtObject {}\n", encoding="utf-8")

    home = work / "home"
    extensions = home / ".config/omarchy/extensions"
    extensions.mkdir(parents=True)
    (extensions / "omarchy-menu.jsonc").write_text(json.dumps(user), encoding="utf-8")
    config = work / "xdg-config"
    language = config / "omarchy/language"
    language.parent.mkdir(parents=True)
    runtime = work / "runtime"
    runtime.mkdir(mode=0o700)
    shell = work / "shell.qml"
    shell.write_text(SHELL.replace("CASES", json.dumps(cases)), encoding="utf-8")

    env = {key: os.environ[key] for key in ("PATH", "QT_PLUGIN_PATH") if key in os.environ}
    import_paths = [str(imports), os.environ.get("QML2_IMPORT_PATH", "")]
    for key, name in (("XDG_DATA_HOME", "data"), ("XDG_STATE_HOME", "state"), ("XDG_CACHE_HOME", "cache")):
        (work / name).mkdir()
        env[key] = str(work / name)
    env.update(
        HOME=str(home), XDG_CONFIG_HOME=str(config), XDG_RUNTIME_DIR=str(runtime),
        OMARCHY_PATH=str(tree), LC_ALL="C.UTF-8", QT_QPA_PLATFORM="offscreen",
        QT_QPA_PLATFORMTHEME="generic", QT_QUICK_BACKEND="software",
        QML2_IMPORT_PATH=os.pathsep.join(filter(None, import_paths)),
    )

    index = 0
    problems = []
    log = deque(maxlen=30)
    with subprocess.Popen(
        ["quickshell", "-p", str(shell)], cwd=work, env=env, encoding="utf-8",
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
    ) as proc:
        killed = threading.Event()

        def kill():
            killed.set()
            proc.kill()

        watchdog = threading.Timer(90, kill)
        watchdog.start()
        try:
            for line in proc.stdout:
                _, marker, payload = line.partition(PREFIX)
                if not marker:
                    log.append(line)
                    continue
                result = json.loads(payload)
                if index == len(cases) or result["index"] != index:
                    problems.append(f"unexpected result index {result['index']}")
                    continue
                case = cases[index]
                want = dict(case["rows"])
                observed = result["rows"]
                got = dict(observed)
                if not result["guardsReady"]:
                    problems.append("menu guards did not settle")
                if len(got) != len(observed):
                    problems.append("duplicate row IDs")
                for id, label in want.items():
                    if id not in got:
                        problems.append(f"{id}: missing row (expected {label!r})")
                    elif got[id] != label:
                        problems.append(f"{id}: expected {label!r}, got {got[id]!r}")
                for id in sorted(got.keys() - want.keys()) if case["exact"] else ():
                    problems.append(f"{id}: unexpected row {got[id]!r}")
                if problems:
                    continue
                print(f"PASS phase {case['name']}", flush=True)
                index += 1
                if index < len(cases) and cases[index]["language"] != case["language"]:
                    language.write_text(cases[index]["language"] + "\n", encoding="utf-8")
            status = proc.wait()
        finally:
            watchdog.cancel()
            if proc.poll() is None:
                proc.kill()

    if killed.is_set():
        problems.append("quickshell watchdog killed the process after 90 seconds")
    elif status != 0:
        problems.append(f"quickshell exited with status {status}")
    if index < len(cases) or problems:
        phase = cases[min(index, len(cases) - 1)]["name"]
        if log:
            print("".join(log), end="")
        raise SystemExit(f"FAIL phase {phase}: " + " | ".join(problems or ["no settled search result"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--package", type=Path, required=True, help="nixi package output")
    parser.add_argument("--tree", type=Path, default=FIXTURE, help="Omarchy tree (defaults to the fixture)")
    parser.add_argument("--require", default="", help="comma-separated IDs that must have translated labels")
    args = parser.parse_args()
    plugin = args.package.resolve() / "share/omarchy/plugins/io.github.olafkfreund.nixi"
    if not (plugin / "MenuSearch.qml").is_file():
        parser.error(f"packaged MenuSearch.qml not found in {plugin}")
    tree = args.tree.resolve()
    required = list(dict.fromkeys(id.strip() for id in args.require.split(",") if id.strip()))
    user, cases = scenario(tree, required)
    with tempfile.TemporaryDirectory(prefix="nixi-menu-translations-") as temp:
        run(Path(temp), plugin, tree, user, cases)


if __name__ == "__main__":
    main()
