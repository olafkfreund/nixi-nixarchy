---
status: approved
issue: 248
intent: intent/2026-12-16-248-remember-in-nixi-mode.md
---

# Spec: "Remember that…" works in Nixi mode

## Design

The companion's existing `MEM_ADD` phrase path goes on to the bridge's learned-facts store:
`/api/memory` → `BRIDGE.send` → `bridge.js` → `appendLearned` → `LEARNED.md`. It reuses the bridge's `ack`
protocol and adds no dependency.

### 1. nixi-nixarchy `bridge/learned.js` (`learned.js:15-19, 72-88`)

**Normalise each fact inside `appendLearned`:**
- collapse whitespace and newlines to single spaces, and trim;
- cut to `MAX_FACT` (300 characters);
- drop empty facts.

That way no caller can add extra markdown lines or oversized entries.

**Serialise the writes** through a module-level promise queue, like `settingsQueue` (`bridge/bridge.js:223-252`).
Two writes can then never race on read-modify-write.

**Return a result.**
- `appendLearned` returns `true` when it wrote, and `false` when nothing was written: the fact was empty after
  normalising, or `LEARNED.md` is a symlink (`learned.js:77`).
- The existing caller, `finishLearned` (`bridge.js:747`), ignores the result.

**Unchanged guarantees:** `mkdir(..., 0o700)`, the `lstat` symlink check, `MAX_FILE`/`KEEP_TAIL` bounding,
`writeFile(..., { mode: 0o600, flag: "wx" })`, and the atomic `rename`.

### 2. nixi-nixarchy `bridge/bridge.js` (`bridge.js:1001-1098`)

**A new `remember` message.**
- Add a `message.type === "remember"` branch in `input.on("line", ...)`, beside `always` (`bridge.js:1010`) and
  before `if (codexRefused)`.
- That way it works at Guide and at Mechanic, and needs no running turn or ACP session.

**What it does.**
- It calls `appendLearned([String(message.text || "")], learnedDir)`.
- It answers `ack("remember", true)` when written.
- It answers `ack("remember", false, { message })` when not written or on an error (`bridge.js:901-903`).

**Unchanged:** `finishLearned()` (`bridge.js:735-755`) keeps its `effectiveTrust() === "guide"` guard (line 745),
so the agent's own `LEARNED:` lines stay blocked at Guide.

### 3. nixoarchy-snowflake `app/server.py` (`server.py:11088-11111, 12478-12489`)

**`bridge_remember(text)`,** beside `bridge_trust`, using the same pattern:
- `BRIDGE.start()`, then `BRIDGE.send({"type": "remember", "text": text})`.
- Read `p.stdout`, with a 10 s `threading.Timer(10, p.kill)`, until `ack` with `of == "remember"`, `fatal`, or
  EOF.
- Return `(ok, error_message)`.

**`/api/memory` when `BRIDGED`.**
- `op == "add"`:
  - If the text is empty, return 400 with `{"added": False, "error": "nothing to remember"}`.
  - Take `ST.lock` without blocking, as `bridge_trust` does (`server.py:12690-12691`): `ST.lock` owns `p.stdout`.
  - If the lock is busy, return 409 with `{"added": False, "error": "still working on the last one"}`.
  - Otherwise call `bridge_remember`, release the lock, and return `{"added": ok}` plus the error when it failed.
  - `memory.json` is never touched.
- Any other op (`del`, `clear`, `list`) returns 403 `off in nixi mode`, like `/api/projects`, `/api/history` and
  `/api/compact` (`server.py:12373, 12491, 12516`).

**Not bridged:** `/api/memory` behaves exactly as today.

### 4. nixoarchy-snowflake `app/static/index.html` (`index.html:4855-4864`)

**The guard.** Remove `!info.bridge` from the `MEM_ADD` guard (line 4859). Keep `!question` (line 4855), so `?`,
"remember what…" and "do you…" still go to `/api/ask`.

**The reply** (line 4861):
- Update `info.memory_count` only when `Array.isArray(r.items)`, which is the standalone case.
- On `r.error`, say `r.error` with `poke('sad', 1300)`, instead of claiming "I already had that one!".
- Otherwise keep today's reply: "Got it — I'll remember that." or "I already had that one!", with a wink.

**Out of scope** (the intent's open question): `MEM_DEL` (line 4862) keeps its `!info.bridge`, and `MEM_SHOW`
(line 4872) is unchanged. Both need structured read and delete over free-form bullets, which is a follow-up.

## Alternatives rejected

- **Writing `LEARNED.md` from `server.py`.** That duplicates `learned.js`'s path, format, size cap, symlink check
  and locking across two repos, and races with `finishLearned()`. The bridge stays the only writer.
- **Sending it as a prompt that asks for a `LEARNED:` line.** That is a slow, full model turn, the model may leave
  the line out, and it is blocked at Guide.
- **Re-enabling `memory.json` in Nixi mode.** The intent rules out a second store, and `nixi-context` wouldn't see
  it.
- **Doing "forget…" and "what do you remember" now.** They need structured read and delete; that is a follow-up.

## Risks

- **First use after launch.** `BRIDGE.start()` waits up to 30 s for `ready` (`server.py:7601`) and starts the ACP
  session, even though `remember` needs no turn.
- **Mid-turn.** `ST.lock` is held for a whole turn (`server.py:12701`), so a remember sent mid-turn gets 409 "still
  working on the last one".
- **Version skew.** An older `bridge.js` ignores `remember`, so `bridge_remember` times out after 10 s and closes
  the bridge. Deploy nixi-nixarchy first, or together.
- **Unverified:** how `nixi-context` reads `LEARNED.md`. It is known only from the comments at `learned.js:1-4` and
  `bridge.js:739-741`.
- **Hosts:** p620 first, then razer via p620. p510 needs the owner's OK.

## Verification

- **O1.**
  - Node test in nixi-nixarchy: send `{"type":"remember","text":"I use Thunderbird"}` at Guide and at Mechanic,
    and with `codexRefused`. Expect `{type:"ack", of:"remember", ok:true}` and the bullet in `LEARNED.md`.
  - Python test in snowflake (`nixi_env`, never the real HOME): mock `BRIDGE` in bridged mode, then POST
    `/api/memory` with add. Expect the `remember` message sent, `{"added": True}` returned, and no `memory.json`.
  - Desk check on p620: say "Remember that I use Thunderbird". He confirms, and `LEARNED.md` gains the line.
- **O2.** Desk check on p620: in a new Nixi chat, ask "What mail client do I use?". He answers Thunderbird.
- **O3.** Page test: "Remember what I use?" and "Remember that I use Thunderbird?" never hit `/api/memory`; they
  go to `/api/ask`.
- **O4.**
  - Node test on `appendLearned`:
    - 0700 directory and 0600 file modes;
    - newline flattening and the 300-character cut;
    - `MAX_FILE` truncation to `KEEP_TAIL`;
    - `false` on a symlinked `LEARNED.md`;
    - no leftover `.tmp` file.
  - The existing Guide test still holds: an agent `LEARNED:` line doesn't write at Guide.
  - The standalone `/api/memory` tests still pass.
