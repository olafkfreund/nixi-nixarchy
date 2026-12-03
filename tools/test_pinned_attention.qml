import QtQuick
import Quickshell
import Quickshell.Hyprland
import Quickshell.Io
import Quickshell.Wayland
import qs.Commons as Commons
import "nixi-source" as Nixi
import "nixi-source/button" as NixiBar

ShellRoot {
  id: root

  property var test: null
  property var check: null
  property double deadline: 0
  property string result: "ready"
  property var urgency: []

  Nixi.Conversation { id: first; windowTitle: "Nixi #1"; opened: true; pinned: true }
  Nixi.Conversation { id: second; windowTitle: "Nixi #2"; opened: true; pinned: true }
  FloatingWindow {
    id: baseline
    title: "Nixi attention focus target"
    implicitWidth: 300
    implicitHeight: 100
  }
  PanelWindow {
    anchors { top: true; left: true; right: true }
    implicitHeight: barHost.barSize
    WlrLayershell.namespace: "nixi-attention-test-bar"
    color: Commons.Color.bar.background

    NixiBar.BarWidget {
      id: widget
      bar: barHost
      moduleName: "nixi-attention-test-button"
      anchors.centerIn: parent
    }
  }

  QtObject {
    id: barHost
    readonly property string position: "top"
    readonly property bool vertical: false
    readonly property int barSize: Commons.Style.bar.sizeHorizontal
    readonly property string fontFamily: Commons.Style.font.family
    readonly property color barForeground: Commons.Color.bar.text
    readonly property color urgent: Commons.Color.urgent
    readonly property bool foregroundAnimationEnabled: false
    property var activePopout: null
    property string command: ""
    function run(commandLine) { command = commandLine }
    function requestPopout(owner) { activePopout = owner }
    function releasePopout(owner) { if (activePopout === owner) activePopout = null }
    function showTooltip() {}
    function hideTooltip() {}
  }

  Connections {
    target: Hyprland
    function onRawEvent(event) {
      if (event.name === "urgent") root.urgency = root.urgency.concat(root.address(event.data))
    }
  }

  function address(value) { return String(value || "").replace(/^0x/, "") }
  function activeAddress() { return address(Hyprland.activeToplevel?.address) }
  function byTitle(title) { return Hyprland.toplevels.values.find(window => window.wayland?.title === title) }
  function focus(window) { Hyprland.dispatch('hl.dsp.focus({ window = "address:0x' + address(window.address) + '" })') }
  function send(card, event) { card.handleAgentLine(JSON.stringify(event)) }
  function request(card, requestId) {
    send(card, {type: "permission", id: requestId, title: "Test permission " + requestId,
                options: [{id: "allow", kind: "allow_once", name: "Yes"},
                          {id: "deny", kind: "reject_once", name: "No"}]})
  }
  function cancel(card) { send(card, {type: "ack", of: "trust", ok: true, trust: "guide"}) }
  function pair() {
    for (const card of [first, second]) {
      card.pinned = true
      card.opened = true
      request(card, card.windowTitle)
    }
  }

  function state() {
    return JSON.stringify({
      result: result, count: widget.pendingCount, label: widget.buttonLabel,
      rows: widget.pendingWindows.map(row => row.name), selected: widget.selectedIndex,
      popup: barHost.activePopout === widget, activeAddress: activeAddress(),
      activeTitle: Hyprland.activeToplevel?.wayland?.title || "",
      windows: Hyprland.toplevels.values.filter(window => window.wayland?.title.startsWith("Nixi"))
        .map(window => ({title: window.wayland.title, address: address(window.address), pid: window.lastIpcObject.pid})),
      urgency: urgency, toggle: barHost.command
    })
  }

  IpcHandler {
    target: "nixi-attention"
    function run(): string {
      if (root.result !== "ready") return root.result
      root.result = "running"
      root.test = root.verify()
      timer.start()
      return root.result
    }
    function state(): string { return root.state() }
    function pair(): void { root.pair() }
    function press(): void { widget.handlePress() }
    function focusTarget(): void { root.focus(root.byTitle(baseline.title)) }
    function complete(number: int): void {
      root.send(number === 1 ? first : second, {type: "done", stopReason: "end_turn"})
    }
    function clearSelected(): void {
      const selected = widget.pendingWindows[widget.selectedIndex]
      if (selected) root.cancel(selected.name === first.windowTitle ? first : second)
    }
  }

  Timer {
    id: timer
    interval: 25
    repeat: true
    onTriggered: {
      try {
        if (root.check) {
          if (!root.check[1]()) {
            if (Date.now() > root.deadline) throw new Error(root.check[0])
            return
          }
          console.log("PASS " + root.check[0])
        }
        const step = root.test.next()
        if (step.done) {
          root.result = "PASS pinned attention"
          console.log(root.result)
          stop()
        } else {
          root.check = step.value
          root.deadline = Date.now() + 6000
        }
      } catch (error) {
        root.result = "FAIL " + error.message
        console.error(root.state())
        stop()
      }
    }
  }

  function* verify() {
    const foreignTitle = "Nixi #99 · Needs you"
    yield ["mapped test windows and foreign PID", () =>
      [first.windowTitle, second.windowTitle, baseline.title].every(title => byTitle(title)?.lastIpcObject.pid === Quickshell.processId)
      && byTitle(foreignTitle)?.lastIpcObject.pid > 0
      && byTitle(foreignTitle).lastIpcObject.pid !== Quickshell.processId]
    focus(byTitle(baseline.title))
    const focusTarget = address(byTitle(baseline.title).address)
    yield ["foreign title excluded", () => widget.pendingCount === 0 && activeAddress() === focusTarget]
    widget.handlePress()
    yield ["zero count toggles clone overlay", () =>
      barHost.command === "omarchy-shell shell toggle nixi-attention-test '{}'"]
    barHost.command = ""

    // Use the actual Process handlers with a passive child that discards stdin.
    const bridge = Array.from(first.resources).find(item => item.stdinEnabled && item.command?.length)
    if (!bridge) throw new Error("Conversation bridge Process missing")
    bridge.exec(["sh", "-c", "cat >/dev/null"])
    yield ["test bridge running", () => bridge.processId > 0]

    request(first, "first")
    const marker = first.windowTitle + " · Needs you"
    const firstAddress = address(byTitle(first.windowTitle)?.address || byTitle(marker)?.address)
    yield ["pending title and count without focus or urgency", () =>
      byTitle(marker) && widget.pendingCount === 1 && activeAddress() === focusTarget && !urgency.length]
    request(first, "queued")
    yield ["one row for two queued permissions", () => first.permissionQueue.length === 1 && widget.pendingCount === 1 && first.permissionSettled]
    Hyprland.dispatch('hl.dsp.window.move({ workspace = "special:minimized", follow = false, window = "address:0x' + firstAddress + '" })')
    yield ["minimized request remains in the bar", () =>
      byTitle(marker)?.workspace?.name === "special:minimized" && widget.pendingCount === 1 && activeAddress() === focusTarget]
    widget.handlePress()
    yield ["first press restores and focuses the lone pending address", () =>
      byTitle(marker)?.workspace?.id === Hyprland.focusedMonitor?.activeWorkspace?.id
      && activeAddress() === firstAddress && !barHost.activePopout && !barHost.command]
    first.answerPermission("allow")
    yield ["next permission keeps the marker", () =>
      first.pendingPermission.id === "queued" && byTitle(marker) && widget.pendingCount === 1 && first.permissionSettled]
    first.answerPermission("deny")
    yield ["last answer restores original title", () => byTitle(first.windowTitle) && widget.pendingCount === 0]
    request(first, "focused")
    yield ["a focused conversation stays focused without a popup or urgency", () =>
      widget.pendingCount === 1 && activeAddress() === firstAddress && !barHost.activePopout && !urgency.length]
    cancel(first)
    focus(byTitle(baseline.title))
    yield ["focus away before completion", () => activeAddress() === focusTarget]
    send(first, {type: "done", stopReason: "end_turn"})
    yield ["completion raises native urgency without taking focus", () =>
      urgency.includes(firstAddress) && activeAddress() === focusTarget]

    pair()
    yield ["two distinct pending rows", () =>
      widget.pendingCount === 2 && [first.windowTitle, second.windowTitle].every(title =>
        byTitle(title + " · Needs you") && widget.pendingWindows.some(row => row.name === title))]
    focus(byTitle(baseline.title))
    yield ["focus set before opening popout", () => activeAddress() === focusTarget]
    widget.handlePress()
    yield ["popout selects a pending row", () => barHost.activePopout === widget && widget.selectedIndex === 0]
    const stale = widget.selectedWindow
    const selected = widget.pendingWindows[0].name === first.windowTitle ? first : second
    cancel(selected)
    yield ["cancel clears the highlighted row and leaves the popout open", () =>
      byTitle(selected.windowTitle) && widget.pendingCount === 1 && barHost.activePopout === widget && widget.selectedIndex === -1]
    const beforeStale = activeAddress()
    widget.openPending(stale)
    yield ["stale activation does not select or toggle", () =>
      widget.selectedIndex === -1 && barHost.activePopout === widget && !barHost.command && activeAddress() === beforeStale]
    widget.moveSelection(1)
    const remaining = widget.pendingWindows[0].name + " · Needs you"
    const remainingAddress = address(byTitle(remaining).address)
    widget.openPending(widget.selectedWindow)
    yield ["explicit reselection focuses the remaining address", () =>
      activeAddress() === remainingAddress && !barHost.activePopout]

    request(first, "exit")
    yield ["bridge exit begins with a live marker", () => byTitle(marker) && widget.pendingCount > 0]
    bridge.signal(15)
    yield ["bridge exit clears its marker", () => first.sessionLost && byTitle(first.windowTitle)]
    request(first, "unpin")
    yield ["re-pending window before unpin", () => byTitle(marker) && widget.pendingWindows.some(row => row.name === first.windowTitle)]
    first.pinned = false
    yield ["unpin removes its bar row", () => !byTitle(marker) && !widget.pendingWindows.some(row => row.name === first.windowTitle)]
    first.close()
    request(second, "close")
    yield ["pending row before close", () => widget.pendingCount === 1]
    second.close()
    yield ["close removes last row", () => widget.pendingCount === 0 && !barHost.activePopout]
  }
}
