import net from 'node:net';
import path from 'node:path';

const limit = 1024;
const runtime = process.env.XDG_RUNTIME_DIR;
const write = message => process.stdout.write(JSON.stringify(message) + '\n');

function readFrames(stream, receive, stop) {
  let buffer = '';
  stream.setEncoding('utf8');
  stream.on('data', chunk => {
    buffer += chunk;
    let newline;
    while ((newline = buffer.indexOf('\n')) !== -1) {
      if (newline > limit) return stop();
      const line = buffer.slice(0, newline);
      buffer = buffer.slice(newline + 1);
      let message;
      try { message = JSON.parse(line); } catch { continue; }
      if (message && typeof message === 'object') receive(message);
    }
    if (buffer.length > limit) stop();
  });
}

const validRevision = value => Number.isSafeInteger(value) && value >= 0;
const dimension = value => Number.isFinite(value) && value >= 0 && value <= 32768;
const values = (list, length) => Array.isArray(list) && list.length === length && list.every(dimension);

if (runtime && path.isAbsolute(runtime)) {
  const socket = net.createConnection(path.join(runtime, `nixi-companion-attachment-v1-${process.getuid()}.sock`));
  let stopped = false;
  const timeout = setTimeout(() => stop(), 1200);

  function stop(notify = true) {
    if (stopped) return;
    stopped = true;
    clearTimeout(timeout);
    if (notify) write({ type: 'unavailable' });
    socket.destroy();
    process.stdin.destroy();
  }

  socket.on('error', () => stop());
  socket.on('close', () => stop());
  process.stdin.on('end', () => stop(false));
  process.stdin.on('error', () => stop(false));

  readFrames(socket, message => {
    if (stopped) return;
    if (message.type === 'measure' && validRevision(message.revision) && dimension(message.headroom) && dimension(message.gap)
        && message.headroom > 0 && message.gap > 0) {
      clearTimeout(timeout);
      write({ type: 'measure', revision: message.revision, headroom: message.headroom, gap: message.gap });
    } else if (['active', 'separate'].includes(message.type) && validRevision(message.revision)) {
      clearTimeout(timeout);
      write({ type: message.type, revision: message.revision });
    }
  }, stop);

  readFrames(process.stdin, message => {
    if (stopped) return;
    if (message.type === 'release') return stop(false);
    if (message.type === 'detach') {
      socket.write('{"type":"detach"}\n');
      return;
    }
    if (message.type !== 'geometry' || !validRevision(message.revision) || typeof message.output !== 'string' || !message.output
        || message.output.length > 128 || !values(message.parent, 2) || !values(message.card, 4)
        || message.parent.includes(0) || message.card.slice(2).includes(0)) return;
    const { revision, output, parent, card } = message;
    socket.write(JSON.stringify({ type: 'geometry', revision, output, parent, card }) + '\n');
  }, stop);
} else {
  write({ type: 'unavailable' });
}
