// What the card does with the bridge's `settings` and `permission_end` events (#279), kept Qt-free so it
// can be unit tested under node (bridge/settings-model.test.js) -- the same shape as TourModel.js. CommonJS
// on purpose.
//
// `settings` says the level changed somewhere else: another conversation, the companion, a hand edit. At Guide
// the bridge cancelled every waiting request, so the card clears them all. When YOLO comes on, the bridge may
// leave secret-path and click-only requests open, so cards are kept until `permission_end` names the ones the
// bridge really answered.

function follow(event, trust, permissionMode) {
  var nextTrust = event && event.trust === "mechanic" ? "mechanic" : "guide"
  var nextMode = event && event.permissionMode === "yolo" ? "yolo" : "permission"
  return {
    trust: nextTrust,
    permissionMode: nextMode,
    cards: nextTrust === "guide" ? "clear" : "keep"
  }
}

function dismiss(pending, queue, id, empty) {
  var key = String(id || "")
  if (key === "") return { pending: pending, queue: queue, changed: false }
  var list = Array.isArray(queue) ? queue : []
  var nextQueue = list.filter(function(r) { return r && r.id !== key })
  if (pending && pending.id === key) {
    return {
      pending: nextQueue.length > 0 ? nextQueue[0] : empty,
      queue: nextQueue.slice(1),
      changed: true
    }
  }
  return { pending: pending, queue: nextQueue, changed: nextQueue.length !== list.length }
}

if (typeof module !== "undefined") {
  module.exports = {
      follow: follow,
      dismiss: dismiss
  }
}
