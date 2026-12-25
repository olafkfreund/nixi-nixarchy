// What the card does with the bridge's `settings` event (#279), kept Qt-free so it can be unit tested under
// node (bridge/settings-model.test.js) -- the same shape as TourModel.js. CommonJS on purpose.
//
// The event says the level changed somewhere else: another conversation, the companion, a hand edit. The
// bridge has already answered its waiting requests, so the card drops the same cards its own switch drops:
// all of them at Guide, all but the click-only ones when YOLO comes on.

function follow(event, trust, permissionMode) {
  var nextTrust = event && event.trust === "mechanic" ? "mechanic" : "guide"
  var nextMode = event && event.permissionMode === "yolo" ? "yolo" : "permission"
  var wasYolo = trust === "mechanic" && permissionMode === "yolo"
  return {
    trust: nextTrust,
    permissionMode: nextMode,
    cards: nextTrust === "guide" ? "clear" : (nextMode === "yolo" && !wasYolo ? "unconfirmed" : "keep")
  }
}

if (typeof module !== "undefined") {
  module.exports = {
      follow: follow
  }
}
