import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const helper = new URL('./companion-attachment.js', import.meta.url);
const expected = { type: 'geometry', revision: 7, output: 'DP-1', parent: [1600, 900], card: [400, 200, 800, 300] };

async function fixture(t, listen = true) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'nixi-attach-'));
  const address = path.join(dir, `nixi-companion-attachment-v1-${process.getuid()}.sock`);
  const server = net.createServer();
  const connected = listen ? once(server, 'connection') : null;
  if (listen) {
    server.listen(address);
    await once(server, 'listening');
  }
  function startClient() {
    const child = spawn(process.execPath, [fileURLToPath(helper)], {
      env: { ...process.env, XDG_RUNTIME_DIR: dir },
      stdio: ['pipe', 'pipe', 'inherit'],
    });
    const exited = once(child, 'exit');
    const lines = createInterface({ input: child.stdout })[Symbol.asyncIterator]();
    t.after(async () => {
      if (child.exitCode === null) child.kill();
      await exited;
    });
    return { child, exited, lines };
  }
  t.after(async () => {
    server.close();
    await rm(dir, { recursive: true, force: true });
  });
  return { ...startClient(), connected, startClient, server };
}

test('an absent endpoint leaves the UI in its normal layout', { timeout: 4000 }, async t => {
  const { exited, lines } = await fixture(t, false);
  assert.equal(JSON.parse((await lines.next()).value).type, 'unavailable');
  assert.equal((await exited)[0], 0);
});

test('exchanges framed geometry, rejects bad sizes and closes on Quickshell EOF', { timeout: 4000 }, async t => {
  const { child, exited, lines, connected } = await fixture(t);
  const [socket] = await connected;
  const serverLines = createInterface({ input: socket })[Symbol.asyncIterator]();
  socket.write('{"type":"measure","revision":7,"head');
  socket.write('room":96,"gap":64}\n');
  assert.deepEqual(JSON.parse((await lines.next()).value), { type: 'measure', revision: 7, headroom: 96, gap: 64 });
  child.stdin.write(JSON.stringify({ ...expected, card: [400, 200, -1, 300] }) + '\n');
  child.stdin.write(JSON.stringify(expected) + '\n');
  assert.deepEqual(JSON.parse((await serverLines.next()).value), expected);
  const disconnected = once(socket, 'close');
  child.stdin.end();
  await disconnected;
  assert.equal((await exited)[0], 0);
});

test('an oversized frame ends the connection and leaves fallback active', { timeout: 4000 }, async t => {
  const { connected, exited, lines } = await fixture(t);
  const [socket] = await connected;
  socket.write('x'.repeat(4096));
  assert.equal(JSON.parse((await lines.next()).value).type, 'unavailable');
  assert.equal((await exited)[0], 0);
});

test('server disconnect restores fallback and a reopened overlay reconnects', { timeout: 4000 }, async t => {
  const { connected, exited, lines, startClient, server } = await fixture(t);
  const [socket] = await connected;
  socket.end();
  assert.equal(JSON.parse((await lines.next()).value).type, 'unavailable');
  assert.equal((await exited)[0], 0);

  const nextConnection = once(server, 'connection');
  const next = startClient();
  const [nextSocket] = await nextConnection;
  nextSocket.write('{"type":"measure","revision":1,"headroom":96,"gap":64}\n');
  assert.deepEqual(JSON.parse((await next.lines.next()).value), { type: 'measure', revision: 1, headroom: 96, gap: 64 });
  next.child.stdin.end();
  assert.equal((await next.exited)[0], 0);
});
