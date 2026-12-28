#!/usr/bin/env node
// A minimal ACP agent for bridge tests. It speaks the real protocol over stdio,
// so a test asserts on what the bridge actually SENT, not on what it meant to.
// Every request is appended as one JSON line to $FAKE_AGENT_LOG.
//
// Lives in bridge/testing/, outside the bridge/*.js the package ships.
import { createHash } from "node:crypto";
import { appendFileSync, writeFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { AgentSideConnection, ndJsonStream, PROTOCOL_VERSION, RequestError } from "@agentclientprotocol/sdk";

const log = (entry) => appendFileSync(process.env.FAKE_AGENT_LOG, JSON.stringify(entry) + "\n");

// setSessionMode calls so far; FAKE_AGENT_HANG=mode uses it to spare the
// one at session start. See setSessionMode below.
let modeCalls = 0;
let lastMode = "";
let modeReports = 0;
let modeCallsAll = 0;
let stopTurn = () => {};
let steeringTurnRunning = false;
const steeringOutcome = process.env.FAKE_AGENT_STEERING;

// FAKE_AGENT_OPTIONS=always: also offer the persistent choices, the way
// claude-agent-acp and codex-acp both do. Behind a flag so the existing
// tests' two-option expectations are untouched (#53).
const permissionOptions = () => process.env.FAKE_AGENT_OPTIONS === "always-only" ? [
  { optionId: "allow-all", name: "Allow always", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
] : process.env.FAKE_AGENT_OPTIONS === "always" ? [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "allow-all", name: "Allow always", kind: "allow_always" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
  { optionId: "reject-all", name: "Never allow", kind: "reject_always" },
] : [
  { optionId: "allow", name: "Allow", kind: "allow_once" },
  { optionId: "reject", name: "Reject", kind: "reject_once" },
];

new AgentSideConnection((conn) => ({
  async initialize() {
    // FAKE_AGENT_IMAGES=1: say pictures may come in a prompt (#244).
    return { protocolVersion: PROTOCOL_VERSION,
      ...(steeringOutcome ? { _meta: { steering: { supported: true } } } : {}),
      agentCapabilities: process.env.FAKE_AGENT_IMAGES === "1" ? { promptCapabilities: { image: true } } : {} };
  },
  async extMethod(method, params) {
    if (method !== "_session/steering") throw RequestError.methodNotFound(method);
    const text = params.prompt.map((block) => block.text || "").join("");
    const meta = params._meta ?? null;
    log({ method: "steer", text, meta });
    if (steeringOutcome === "none") return {};
    if (steeringOutcome === "reject") throw new RequestError(-32603, "Fake steering rejected");
    if (steeringOutcome === "injected" && !steeringTurnRunning) {
      if (meta?.steering?.idleBehavior === "promptRequired") return { outcome: "promptRequired" };
      log({ method: "newTurn" });
      return { outcome: "startedNewTurn" };
    }
    return { outcome: steeringOutcome };
  },
  async newSession(params) {
    log({ method: "newSession", cwd: params.cwd, mcpServers: params.mcpServers ?? [], meta: params._meta ?? null,
      opencodeConfig: process.env.OPENCODE_CONFIG_CONTENT ?? null,
      disableProjectConfig: process.env.OPENCODE_DISABLE_PROJECT_CONFIG ?? null });
    // FAKE_AGENT_SLOW_SESSION=<ms>: a session that takes a while to start, so a test
    // can send the bridge a message between its policy snapshot and its ready.
    if (process.env.FAKE_AGENT_SLOW_SESSION)
      await new Promise((r) => setTimeout(r, Number(process.env.FAKE_AGENT_SLOW_SESSION)));
    // FAKE_AGENT_MODES={json}: that mode catalog, as given (#279: a renamed mode, Claude's start in auto).
    if ((process.env.FAKE_AGENT_MODES || "").startsWith("{"))
      return { sessionId: "fake-session", modes: JSON.parse(process.env.FAKE_AGENT_MODES),
        configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "default",
          options: [{ value: "default", name: "Default" }] }] };
    // FAKE_AGENT_MODES=config: modes only as a config option, the way OpenCode offers them.
    // config-groups: the same options in a group, as ACP allows.
    // config-plan: only plan, until the second change of mode is answered (#281).
    const modeOptions = [{ value: "build", name: "build" }, { value: "plan", name: "plan" }].slice(process.env.FAKE_AGENT_MODES === "config-plan" ? 1 : 0);
    if (/^config/.test(process.env.FAKE_AGENT_MODES || "")) return {
      sessionId: "fake-session",
      configOptions: [{ id: "mode", name: "Session Mode", category: "mode", type: "select", currentValue: modeOptions[0].value,
        options: process.env.FAKE_AGENT_MODES === "config-groups" ? [{ group: "g", name: "G", options: modeOptions }] : modeOptions }],
    };
    return {
      sessionId: "fake-session",
      modes: {
        currentModeId: "default",
        availableModes: [
          { id: "default", name: "Manual" },
          { id: "plan", name: "Plan" },
          { id: "read-only", name: "Read only" },
        ],
      },
      // A model option, as Claude's adapter offers one, so NIXI_MODEL can be applied.
      configOptions: [{ id: "model", name: "Model", category: "model", type: "select", currentValue: "default",
        options: [{ value: "default", name: "Default" }] }],
    };
  },
  async setSessionMode(params) {
    log({ method: "setSessionMode", modeId: params.modeId });
    // #279 FAKE_AGENT_MODE_REPORT, for every mode change after the one at session start, as current_mode_update:
    //   echo: the mode asked for, before the answer.
    //   stale: after the answer, the mode asked for the time before, then this one (claude-agent-acp after two quick
    //   changes); stale-only: the second report never comes.
    //   any other value: that mode, before the answer; "once:" in front: only the first time; "twice:": the first
    //   two times; "late:": also 50 ms after the answer; "after:": only then; "start:": only for the one at session start.
    //   nth:<n>:<ms>:<mode> (#281): only for the nth change, <ms> after it was asked for, that mode and then the one asked
    //   for; nth-only: without the latter.
    const report = process.env.FAKE_AGENT_MODE_REPORT;
    const nth = /^nth(-only)?:(\d+):(\d+):(.+)$/.exec(report || "");
    const say = (currentModeId) => conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "current_mode_update", currentModeId } });
    const before = lastMode;
    lastMode = params.modeId;
    if (report?.startsWith("start:")) { if (!before) await say(report.slice("start:".length)); }
    else if (report?.startsWith("after:") && before) setTimeout(() => say(report.slice("after:".length)), 50);
    else if (nth) {
      const [, only, n, ms, other] = nth;
      if (before && ++modeReports === Number(n)) setTimeout(() => say(other).then(() => only || say(params.modeId)), Number(ms));
    }
    else if (report && before && modeReports++ < (report.startsWith("once:") ? 1 : report.startsWith("twice:") ? 2 : Infinity)) {
      const other = report.replace(/^(once|twice|late):/, "");
      if (report === "stale") setTimeout(() => say(before).then(() => say(params.modeId)), 50);
      else if (report === "stale-only") setTimeout(() => say(before), 50);
      else await say(report === "echo" ? params.modeId : other);
      if (report.startsWith("late:")) setTimeout(() => say(other), 50);
    }
    // #279 FAKE_AGENT_REFUSE_MODE=<mode>: that mode is refused, except at session start.
    if (before && process.env.FAKE_AGENT_REFUSE_MODE === params.modeId) throw new RequestError(-32603, "Fake mode refused");
    // FAKE_AGENT_HANG=mode: accept the request and never answer, the way a
    // wedged agent does. The bridge must time out rather than wait forever,
    // or the card's trust controls are dead for the conversation (#40).
    // Only from the SECOND call on: the first is the one at session start,
    // which runs before `ready` is emitted, so hanging it would fail the
    // session instead of exercising a later trust change. mode2: from the third call on (#279).
    // mode#<n>: only the nth call (#281).
    if (process.env.FAKE_AGENT_HANG === `mode#${++modeCallsAll}`) await new Promise(() => {});
    if (/^mode2?$/.test(process.env.FAKE_AGENT_HANG || "") && ++modeCalls > (process.env.FAKE_AGENT_HANG === "mode2" ? 2 : 1)) await new Promise(() => {});
    // FAKE_AGENT_SLOW_MODE=<ms>: answer mode changes late (not the one at session start), so a newer
    // settings change can arrive while one is still being applied (#146). FAKE_AGENT_SLOW_MODE_ID limits it to
    // one mode, so a later switch can be answered first (#279).
    if (process.env.FAKE_AGENT_SLOW_MODE && ++modeCalls > 1
        && (process.env.FAKE_AGENT_SLOW_MODE_ID || params.modeId) === params.modeId)
      await new Promise((r) => setTimeout(r, Number(process.env.FAKE_AGENT_SLOW_MODE)));
    return {};
  },
  async setSessionConfigOption(params) {
    log({ method: "setSessionConfigOption", configId: params.configId, value: params.value });
    // #279 FAKE_AGENT_MODEL_REPORT=<mode>: a change of model reports that mode, as Claude's does when it leaves auto.
    if (process.env.FAKE_AGENT_MODEL_REPORT && params.configId === "model")
      await conn.sessionUpdate({ sessionId: params.sessionId,
        update: { sessionUpdate: "current_mode_update", currentModeId: process.env.FAKE_AGENT_MODEL_REPORT } });
    // #279 FAKE_AGENT_MODE_ANSWER=<mode>: the answer names that mode, whatever was asked for.
    if (process.env.FAKE_AGENT_MODE_ANSWER && params.configId === "mode")
      return { configOptions: [{ id: "mode", name: "Session Mode", category: "mode", type: "select",
        currentValue: process.env.FAKE_AGENT_MODE_ANSWER, options: [{ value: "build", name: "build" }, { value: "plan", name: "plan" }]
          .slice(process.env.FAKE_AGENT_MODES === "config-plan" && ++modeReports === 1 ? 1 : 0) }] };
    return {};
  },
  async authenticate() { return {}; },
  async cancel() { log({ method: "cancel" }); stopTurn(); },
  async prompt(params) {
    const text = (params.prompt || []).map((block) => block.text || "").join("");
    // Block types, and for images their type and digest: never the picture itself (#244).
    const images = (params.prompt || []).filter((block) => block.type === "image");
    log({ method: "prompt", text, blocks: (params.prompt || []).map((block) => block.type),
      images: images.map((block) => ({ mimeType: block.mimeType,
        sha256: createHash("sha256").update(Buffer.from(block.data, "base64")).digest("hex") })) });
    // #279 PLEASE_MODE <id> [config] [child] [card] [run] [both]: the agent changes its own mode during the turn, reported as
    // current_mode_update, as the mode config option, or for another session; `card`: while a permission request
    // waits; `run`: right after the request for a command, with no pause; `both`: one change as two reports, as claude-agent-acp sends it. Then the turn waits 1.5 s for a cancel.
    if (text.startsWith("PLEASE_MODE ")) {
      const [, id, ...flags] = text.split(" ");
      const cancelled = new Promise((resolve) => { stopTurn = () => resolve(true); });
      if (flags.includes("card") || flags.includes("run") || flags.includes("omarchy")) {
        const toolCall = flags.includes("omarchy")
          ? { toolCallId: "g3", title: "mcp__omarchy__agent_browser_open", kind: "other",
              _meta: { claudeCode: { toolName: "mcp__omarchy__agent_browser_open" } }, rawInput: { url: "example.com" } }
          : flags.includes("run")
          ? { toolCallId: "g2", title: "uname -r", kind: "execute", rawInput: { command: "uname -r" } }
          : { toolCallId: "g1", title: "Fetch example.com", kind: "fetch" };
        conn.requestPermission({ sessionId: params.sessionId, toolCall,
          options: permissionOptions() }).then(({ outcome }) => log({ method: "permissionOutcome", toolCallId: toolCall.toolCallId, outcome }));
        if (flags.includes("card")) await new Promise((resolve) => setTimeout(resolve, 100));
      }
      const asMode = { sessionUpdate: "current_mode_update", currentModeId: id };
      const asOption = { sessionUpdate: "config_option_update", configOptions: [{ id: "mode", name: "Mode", category: "mode",
        type: "select", currentValue: id, options: [{ value: id, name: id }] }] };
      for (const update of flags.includes("both") ? [asMode, asOption] : [flags.includes("config") ? asOption : asMode])
        await conn.sessionUpdate({ sessionId: flags.includes("child") ? "child-session" : params.sessionId, update });
      const stopped = await Promise.race([cancelled, new Promise((resolve) => setTimeout(resolve, 1500, false))]);
      stopTurn = () => {};
      return { stopReason: stopped ? "cancelled" : "end_turn" };
    }
    // #251 PLEASE_EXIT: the agent dies during the turn, with code 0.
    if (text.includes("PLEASE_EXIT")) { log({ method: "exit" }); process.exit(0); }
    // #251 PLEASE_REPORT <json>: tool_call updates only, as given, then the turn ends.
    if (text.startsWith("PLEASE_REPORT ")) {
      for (const call of [].concat(JSON.parse(text.slice("PLEASE_REPORT ".length))))
        await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "tool_call", status: "pending", ...call } });
      return { stopReason: "end_turn" };
    }
    // #251 PLEASE_TOOL_THEN_HOLD <json>: as PLEASE_TOOL, then the turn stays open until ACP cancel.
    // PLEASE_TOOL_CANCELLABLE <json>: the permission requests race the cancel; on cancel they stay open.
    const held = /^PLEASE_TOOL_(THEN_HOLD|CANCELLABLE) (.*)$/s.exec(text);
    if (held) {
      const cancelled = new Promise((resolve) => { stopTurn = resolve; });
      const asked = Promise.all([].concat(JSON.parse(held[2])).map(async (call) => {
        const { outcome } = await conn.requestPermission({ sessionId: params.sessionId, toolCall: call, options: permissionOptions() });
        log({ method: "permissionOutcome", toolCallId: call.toolCallId, outcome });
      }));
      if (held[1] === "CANCELLABLE") {
        if (await Promise.race([asked.then(() => false), cancelled.then(() => true)])) {
          log({ method: "cancelled-tool" });
          stopTurn = () => {};
          return { stopReason: "cancelled" };
        }
        stopTurn = () => {};
        return { stopReason: "end_turn" };
      }
      await asked;
      await cancelled;
      stopTurn = () => {};
      return { stopReason: "cancelled" };
    }
    if (text.includes("HOLD_TURN") || text.includes("SETTLED_TURN")) {
      steeringTurnRunning = !text.includes("SETTLED_TURN");
      const cancelled = new Promise((resolve) => { stopTurn = resolve; });
      await conn.sessionUpdate({ sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "holding" } } });
      await cancelled;
      steeringTurnRunning = false;
      stopTurn = () => {};
      return { stopReason: "cancelled" };
    }
    // FAKE_AGENT_ECHO_IMAGE=1: send the first picture straight back, as an image chunk.
    if (process.env.FAKE_AGENT_ECHO_IMAGE === "1" && images[0]) {
      await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: images[0] } });
      return { stopReason: "end_turn" };
    }
    // FAKE_AGENT_LEAK=cut: die halfway through printing the picture, with no newline.
    if (process.env.FAKE_AGENT_LEAK === "cut" && images[0]) {
      process.stderr.write("LEAKDIAG " + images[0].data.slice(0, Math.floor(images[0].data.length / 2)), () => process.exit(3));
      return new Promise(() => {});
    }
    // FAKE_AGENT_LEAK=flood: one 100 KB stderr line, then a short one. Exactly 64 KB first, then a pause, so the
    // bridge holds a tail of exactly the limit and the line's end arrives with its newline (#261).
    if (process.env.FAKE_AGENT_LEAK === "flood") {
      await new Promise((resolve) => process.stderr.write("x".repeat(64 * 1024), resolve));
      await new Promise((resolve) => setTimeout(resolve, 50));
      process.stderr.write("x".repeat(100_000 - 64 * 1024) + "\nAFTERFLOOD\n");
      await new Promise((resolve) => setTimeout(resolve, 100));
      return { stopReason: "end_turn" };
    }
    // FAKE_AGENT_LEAK=1: print the first picture on stderr, split across two writes, then fail with it in the message.
    if (process.env.FAKE_AGENT_LEAK === "1" && images[0]) {
      const data = images[0].data, half = Math.floor(data.length / 2);
      process.stderr.write("LEAKDIAG " + data.slice(0, half));
      await new Promise((resolve) => setTimeout(resolve, 50));
      process.stderr.write(data.slice(half) + "\n");
      await new Promise((resolve) => setTimeout(resolve, 50));
      throw new RequestError(-32603, "LEAKERR " + data);
    }
    if (text.startsWith("PLEASE_OCREAD ")) {
      const path = text.slice("PLEASE_OCREAD ".length);
      const toolCall = { toolCallId: "read1", title: path, kind: "read", locations: [{ path }] };
      const { outcome } = await conn.requestPermission({ sessionId: params.sessionId, toolCall, options: permissionOptions() });
      log({ method: "permissionOutcome", outcome });
      return { stopReason: "end_turn" };
    }
    // PLEASE_HYPR <text>: a real edit (#90). Ask permission, and if allowed write
    // <text> into ~/.config/hypr/bindings.lua and report it completed, the way
    // the real agents write after the bridge answers. "THEN_FAIL" makes the turn fail.
    if (text.includes("PLEASE_HYPR")) {
      const file = `${process.env.HOME}/.config/hypr/bindings.lua`;
      const toolCall = { toolCallId: "t4", kind: "edit", title: "Edit bindings.lua", locations: [{ path: file }] };
      await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "tool_call", ...toolCall, status: "pending" } });
      const { outcome } = await conn.requestPermission({ sessionId: params.sessionId, toolCall, options: permissionOptions() });
      log({ method: "permissionOutcome", outcome });
      if (outcome.outcome === "selected" && outcome.optionId.startsWith("allow")) {
        writeFileSync(file, text.slice(text.indexOf("PLEASE_HYPR") + "PLEASE_HYPR ".length) + "\n");
        await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: "t4", status: "completed" } });
      }
      if (text.includes("THEN_FAIL")) throw new Error("fake agent failed after the edit");
      if (text.includes("THEN_STALL")) await new Promise(() => {});
      return { stopReason: "end_turn" };
    }
    // #102 stall guard. STALL_SILENT: never answer. STALL_TOOL: a tool starts, then
    // 1 s of silence, then the turn ends. NIXI_TURN_STALL_MS in the test is shorter than
    // that 1 s, so only a tool-aware limit lets the turn finish quietly.
    if (text.includes("STALL_SILENT")) await new Promise(() => {});
    // STALL_TOOLDONE: a tool starts and finishes, then silence: the idle limit applies again.
    if (text.includes("STALL_TOOLDONE")) {
      for (const status of ["in_progress", "completed"])
        await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: status === "completed" ? "tool_call_update" : "tool_call", toolCallId: "t6", title: "Quick tool", status } });
      await new Promise(() => {});
    }
    if (text.includes("STALL_TOOL")) {
      await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "tool_call", toolCallId: "t5", title: "Long tool", status: "in_progress" } });
      await new Promise((resolve) => setTimeout(resolve, 600));
      return { stopReason: "end_turn" };
    }
    // #277 PLEASE_STEPS <json> <anything>: {calls: [{tool, input?, status?}], stopReason?, messageId?}.
    // A reply chunk, then each call as claude-agent-acp sends it: the hook update and the result repeat the name
    // but not the input.
    if (text.includes("PLEASE_STEPS ")) {
      const { calls, stopReason = "end_turn", messageId = "m1" } =
        JSON.parse(/PLEASE_STEPS (\{.*\})/.exec(text)[1]);
      const send = (update) => conn.sessionUpdate({ sessionId: params.sessionId, update });
      await send({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text: "Done." } });
      for (const [i, { tool, input = {}, status = "completed" }] of calls.entries()) {
        const toolCallId = `s${i}`;
        await send({ sessionUpdate: "tool_call", toolCallId, title: tool, _meta: { claudeCode: { toolName: tool } }, rawInput: input, status: "pending" });
        await send({ sessionUpdate: "tool_call_update", toolCallId, _meta: { claudeCode: { toolName: tool } } });
        await send({ sessionUpdate: "tool_call_update", toolCallId, _meta: { claudeCode: { toolName: tool } }, status });
      }
      return { stopReason };
    }
    // #259 PLEASE_DESKTOP[_KIND]: tool calls named the way claude-agent-acp names them
    // (_meta.claudeCode.toolName), so tests can see which ones the bridge marks
    // `desktop`. The finished update never repeats the name, as a real one may not.
    if (text.includes("PLEASE_DESKTOP")) {
      const kind = /PLEASE_DESKTOP(?:_([A-Z]+))?/.exec(text)[1] || "INPUT";
      const send = (update) => conn.sessionUpdate({ sessionId: params.sessionId, update });
      const meta = (toolName) => ({ _meta: { claudeCode: { toolName } } });
      const done = (toolCallId) => send({ sessionUpdate: "tool_call_update", toolCallId, status: "completed" });
      const calls = {
        INPUT: { toolCallId: "d2", title: "Type text", ...meta("mcp__ai-mirror__input"), rawInput: {} },
        READ: { toolCallId: "d3", title: "List windows", ...meta("mcp__ai-mirror__windows"), rawInput: {} },
        CLIPREAD: { toolCallId: "d4", title: "Read clipboard", ...meta("mcp__ai-mirror__clipboard"), rawInput: { action: "read" } },
        // The input streams: empty at first, as the adapter sends it; the action arrives in a refinement.
        CLIPWRITE: { toolCallId: "d5", title: "Clipboard", ...meta("mcp__ai-mirror__clipboard"), rawInput: {} },
        OTHER: { toolCallId: "d6", title: "Other input", ...meta("mcp__other__input"), rawInput: {} },
        BUILTIN: { toolCallId: "d7", title: "uname", ...meta("Bash"), rawInput: { command: "uname" } },
        NONAME: { toolCallId: "d8", title: "Unnamed tool" },
        // #249: Omarchy's adapter, an acting tool and a read-only one.
        OMARCHY: { toolCallId: "d9", title: "Open a page", ...meta("mcp__omarchy__agent_browser_open"), rawInput: { url: "example.com" } },
        OMARCHYREAD: { toolCallId: "d10", title: "List tabs", ...meta("mcp__omarchy__agent_browser_tabs"), rawInput: {} },
        ASK: { toolCallId: "d1", title: "Type text", kind: "other", ...meta("mcp__ai-mirror__input"), rawInput: {} },
        // #266: a watch only observes, but it still asks like any MCP call.
        WATCH: { toolCallId: "d9", title: "Watch", kind: "other", ...meta("mcp__ai-mirror__watch"),
          rawInput: { action: "start", window_title: "x" } },
        // The same id as ASK, on purpose: a refused call must not mark a later one.
        REUSE: { toolCallId: "d1", title: "uname", ...meta("Bash"), rawInput: { command: "uname" } },
      };
      const toolCall = calls[kind];
      await send({ sessionUpdate: "tool_call", ...toolCall, status: "pending" });
      if (kind === "CLIPWRITE")
        await send({ sessionUpdate: "tool_call_update", toolCallId: "d5", title: "Write clipboard",
          ...meta("mcp__ai-mirror__clipboard"), rawInput: { action: "write", text: "x" } });
      if (kind === "ASK" || kind === "WATCH") {
        const { outcome } = await conn.requestPermission({ sessionId: params.sessionId, toolCall, options: permissionOptions() });
        log({ method: "permissionOutcome", outcome });
        if (outcome.outcome === "selected" && outcome.optionId.startsWith("allow")) await done(toolCall.toolCallId);
      } else {
        await done(toolCall.toolCallId);
      }
      return { stopReason: "end_turn" };
    }
    // A prompt asking for a change triggers a permission request, so tests can
    // observe how the bridge answers it.
    // PLEASE_EDIT carries a diff and PLEASE_RUN a 2 KB command, for the detail.
    const toolCall = text.includes("PLEASE_WRITE") ? { toolCallId: "t1", title: "Write ~/probe", kind: "edit" }
      : text.includes("PLEASE_EDIT") ? { toolCallId: "t2", title: "Edit /tmp/probe", kind: "edit",
        content: [{ type: "diff", path: "/tmp/probe", oldText: "a\n", newText: "b\n" }] }
      : text.includes("PLEASE_RUN") ? { toolCallId: "t3", title: "Run a long command", kind: "execute",
        rawInput: { command: "echo " + "x".repeat(2048 - "echo  && echo TAIL".length) + " && echo TAIL" } }
      // PLEASE_PLAIN: one unchained command whose description the adapter repeats as content (S26).
      : text.includes("PLEASE_PLAIN") ? { toolCallId: "t6", title: "uname -r", kind: "execute",
        rawInput: { command: "uname -r", description: "Show the kernel version" },
        content: [{ type: "content", content: { type: "text", text: "Show the kernel version" } }] }
      // PLEASE_ARGV: a chained command sent as an argv array, as codex does (S26 review).
      : text.includes("PLEASE_ARGV") ? { toolCallId: "t7", title: "bash -lc", kind: "execute",
        rawInput: { command: ["bash", "-lc", "btop --version; command -v btop"] } }
      // PLEASE_SECRET: an unchained command naming a secret path (#114: never remembered).
      : text.includes("PLEASE_SECRET") ? { toolCallId: "t8", title: "cat key", kind: "execute",
        rawInput: { command: "cat ~/.ssh/id_ed25519" } }
      : text.includes("PLEASE_ELSEWHERE") ? { toolCallId: "t9", title: "uname -r elsewhere", kind: "execute",
        rawInput: { command: "uname -r", cwd: "/elsewhere" } }
      : text.includes("PLEASE_READ") ? { toolCallId: "t10", title: "Read /tmp/probe", kind: "read" }
      : text.includes("PLEASE_FETCH") ? { toolCallId: "t11", title: "Fetch example.com", kind: "fetch" }
      : text.includes("PLEASE_SEARCH") ? { toolCallId: "t12", title: "Grep ~/.ssh", kind: "search" }
      // PLEASE_HERDR: a Bash call that types into another session (#95).
      : text.includes("PLEASE_HERDR") ? { toolCallId: "t5", title: "Bash", kind: "execute",
        rawInput: { command: 'herdr agent prompt 1-2 "run the tests"' } }
      // PLEASE_GOG: a Bash call that sends mail (#219).
      : text.includes("PLEASE_GOG") ? { toolCallId: "t13", title: "Bash", kind: "execute",
        rawInput: { command: "gog gmail send --to me@example.com --subject s --body secret-body" } }
      : text.includes("PLEASE_WHATSAPP") ? { toolCallId: "t14", title: "Bash", kind: "execute",
        rawInput: { command: "env whatsapp status" } }
      : text.startsWith("PLEASE_WA_") ? (() => {
        const [, tool, path] = /^PLEASE_WA_(Read|Grep|Glob) (.*)$/.exec(text) ?? [];
        return { toolCallId: "t15", name: tool, title: `${tool} ${path}`, kind: tool === "Read" ? "read" : "search",
          rawInput: tool === "Read" ? { file_path: path } : tool === "Grep" ? { path, pattern: "x" } : { pattern: path } };
      })()
      : null;
    // PLEASE_TOOL <json>: the tool call (or an array of them, requested together) as given (#249).
    if (text.startsWith("PLEASE_TOOL ")) {
      const calls = [].concat(JSON.parse(text.slice("PLEASE_TOOL ".length)));
      // #279: a call may bring its own `options`, as the adapters build them per tool.
      await Promise.all(calls.map(async ({ options = permissionOptions(), ...call }) => {
        const { outcome } = await conn.requestPermission({ sessionId: params.sessionId, toolCall: call, options });
        log({ method: "permissionOutcome", toolCallId: call.toolCallId, outcome });
      }));
      return { stopReason: "end_turn" };
    }
    if (toolCall) {
      const outcome = await conn.requestPermission({
        sessionId: params.sessionId,
        toolCall,
        options: permissionOptions(),
      });
      log({ method: "permissionOutcome", outcome: outcome.outcome });
      // THEN_CANCEL: end the turn with no text, as opencode does on a refusal (#102).
      // WITH_TEXT: some words first. WAIT_STOP: end only once the user's stop arrives.
      // PLEASE_HERDR + an allow: the send ran, so the agent reports its tool call finished (#96).
      if (text.includes("PLEASE_HERDR") && outcome.outcome?.optionId?.startsWith("allow"))
        await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "tool_call_update", toolCallId: toolCall.toolCallId, status: "completed" } });
      if (text.includes("WITH_TEXT")) await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: "Denied, trying the shell" } } });
      if (text.includes("WAIT_STOP")) await new Promise((resolve) => { stopTurn = resolve; });
      if (text.includes("THEN_CANCEL")) return { stopReason: "cancelled" };
    }
    // PLEASE_LEARN: an answer ending in a LEARNED line, split mid-marker.
    const chunks = text.includes("PLEASE_IMAGE") ? []
      : text.includes("PLEASE_CHART") ? ["Sizes:\n``", "`nixi-chart\ntitle: Store\nnix", "pkgs 12\nhome 3\n`", "``\nDone.\n```nixi-chart\nbad line\n```\n"] : text.includes("PLEASE_LEARN") ? ["Use nixarchy apply.\nLEAR", "NED: apps queue in apps.nix"] : ["ok"];
    for (const chunk of chunks)
      await conn.sessionUpdate({
        sessionId: params.sessionId,
        update: { sessionUpdate: "agent_message_chunk", content: { type: "text", text: chunk } },
      });
    // PLEASE_IMAGE: text, an image block, a link block, then text, in that order.
    if (text.includes("PLEASE_IMAGE")) {
      const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 1, 2, 3, 4]).toString("base64");
      for (const content of [
        { type: "text", text: "before" },
        { type: "image", data: png, mimeType: "image/png" },
        { type: "resource_link", name: "Manual", uri: "https://example.com/a b" },
        { type: "image", data: "!!notbase64", mimeType: "image/png" },
        { type: "text", text: "after" },
      ]) await conn.sessionUpdate({ sessionId: params.sessionId, update: { sessionUpdate: "agent_message_chunk", content } });
      return { stopReason: "end_turn" };
    }
    return { stopReason: "end_turn" };
  },
}), ndJsonStream(Writable.toWeb(process.stdout), Readable.toWeb(process.stdin)));
