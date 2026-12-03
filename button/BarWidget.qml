import QtQuick
import Quickshell
import Quickshell.Hyprland
import qs.Commons
import qs.Ui

// Nixi's doorway: sparkles in the bar (Material Design's `creation`, at
// U+F0674 in the Nerd Fonts private use area). A glyph rather than a painted
// canvas, so BarIconButton handles optical centring and theme colour for us —
// the same way omarchy's own bar indicators draw.
BarWidget {
  id: root
  moduleName: "io.github.olafkfreund.nixi-button"

  implicitWidth: button.implicitWidth
  implicitHeight: button.implicitHeight

  // The overlay this button summons: this plugin's own id without "-button".
  // Derived rather than hard-coded so a test copy under another id toggles
  // itself instead of the installed Nixi.
  readonly property string overlayId: root.moduleName.replace(/-button$/, "")

  Connections {
    target: Hyprland
    function onRawEvent(event) {
      // A newly mapped toplevel can have a Wayland handle before its IPC PID.
      if (event.name === "openwindow") Hyprland.refreshToplevels()
    }
  }

  readonly property var pendingWindows: {
    const entries = []
    const toplevels = Hyprland.toplevels.values
    for (let i = 0; i < toplevels.length; i++) {
      const toplevel = toplevels[i]
      const name = root.pendingName(toplevel)
      if (name) entries.push({window: toplevel.wayland, name: name})
    }
    return entries
  }
  readonly property int pendingCount: pendingWindows.length
  readonly property string buttonLabel: pendingCount === 0 ? "Nixi — your nixarchy guide"
    : pendingCount === 1 ? "Nixi · 1 conversation needs input"
    : "Nixi · " + pendingCount + " conversations need input"
  property var selectedWindow: null
  readonly property int selectedIndex: pendingWindows.findIndex(entry => entry.window === selectedWindow)

  onPendingWindowsChanged: {
    if (!pendingWindows.length) root.close()
    else if (!pendingWindows.some(entry => entry.window === selectedWindow)) selectedWindow = null
  }

  function pendingName(toplevel) {
    if (!toplevel.wayland || toplevel.lastIpcObject.pid !== Quickshell.processId) return ""
    const marker = /^(Nixi #[1-9][0-9]*) · Needs you$/.exec(toplevel.wayland.title)
    return marker ? marker[1] : ""
  }

  function launch() {
    if (root.bar)
      root.bar.run("omarchy-shell shell toggle " + root.overlayId + " '{}'")
  }

  function close() {
    if (panel) panel.open = false
    selectedWindow = null
  }

  function openPending(window) {
    if (!window) return
    const toplevels = Hyprland.toplevels.values
    for (let i = 0; i < toplevels.length; i++) {
      const toplevel = toplevels[i]
      if (toplevel.wayland !== window || !root.pendingName(toplevel)) continue
      const address = /^(?:0x)?([0-9a-f]+)$/i.exec(toplevel.address)
      if (!address) break
      const target = 'window = "address:0x' + address[1] + '"'
      if (toplevel.workspace?.name === "special:minimized") {
        const workspace = Hyprland.focusedMonitor?.activeWorkspace?.id
        if (!(workspace >= 1)) break
        Hyprland.dispatch('hl.dsp.window.move({ workspace = "' + workspace + '", ' + target + ' })')
      }
      root.close()
      Hyprland.dispatch('hl.dsp.focus({ ' + target + ' })')
      Hyprland.dispatch('hl.dsp.window.alter_zorder({ mode = "top", ' + target + ' })')
      return
    }
    selectedWindow = null
  }

  function handlePress() {
    if (panel.open) root.close()
    else if (pendingCount === 0) root.launch()
    else if (pendingCount === 1) root.openPending(pendingWindows[0].window)
    else if (root.bar) {
      selectedWindow = pendingWindows[0].window
      panel.open = true
    }
  }

  function moveSelection(direction) {
    if (!panel.open || !pendingCount || !direction) return
    const next = selectedIndex < 0 ? (direction > 0 ? 0 : pendingCount - 1)
      : (selectedIndex + direction + pendingCount) % pendingCount
    selectedWindow = pendingWindows[next].window
  }

  BarIconButton {
    id: button
    anchors.fill: parent
    bar: root.bar
    text: "󰙴"
    slotSize: Style.bar.statusSlot
    labelText: root.pendingCount ? String(root.pendingCount) : ""
    tooltipText: root.buttonLabel
    Accessible.role: Accessible.Button
    Accessible.name: root.buttonLabel
    Accessible.onPressAction: root.handlePress()
    onPressed: root.handlePress()
  }

  KeyboardPanel {
    id: panel
    anchorItem: button
    owner: root
    bar: root.bar
    focusTarget: loadedContent
    contentWidth: fittedContentWidth(Style.space(220))
    contentHeight: fittedContentHeight(Style.spacing.popupRowHeight * Math.min(root.pendingCount, 8))

    content: PanelKeyCatcher {
      anchors.fill: parent
      onMoveRequested: (dx, dy) => root.moveSelection(dy)
      onActivateRequested: if (panel.open) root.openPending(root.selectedWindow)
      onCloseRequested: root.close()

      ListView {
        id: list
        anchors.fill: parent
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        model: root.pendingWindows
        currentIndex: root.selectedIndex
        onCurrentIndexChanged: if (currentIndex >= 0) positionViewAtIndex(currentIndex, ListView.Contain)

        delegate: PopupMenuRow {
          id: row
          required property var modelData
          width: list.width
          text: modelData.name
          highlighted: modelData.window === root.selectedWindow
          Accessible.role: Accessible.Button
          Accessible.name: text
          Accessible.onPressAction: row.triggered()
          onTriggered: if (panel.open) root.openPending(modelData.window)
        }
      }
    }
  }
}
