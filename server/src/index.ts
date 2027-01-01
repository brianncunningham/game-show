import { createServer } from 'http';
import { join, dirname } from 'path';
import { fileURLToPath } from 'url';
import cors from 'cors';
import express from 'express';
import { attachGameShowSocket } from './shared/services/gameShowSocket.js';
import { connectLocalBuzzerClient, initLocalBuzzerEvents } from './shared/buzzer/buzzerSocket.js';
import gameShowRoutes from './modes/nameThatTune/routes.js';
import buzzerRoutes from './shared/buzzer/buzzerRoutes.js';
import buzzerSourceRoutes from './shared/buzzer/buzzerSourceRoutes.js';
import { getActiveJudgeUrl, getHardwareSource, onHardwareSourceChange } from './shared/buzzer/judgeRouter.js';
import modeRoutes from './shared/routes/modeRoutes.js';
import buildInfoRoutes from './shared/routes/buildInfoRoutes.js';
import { initHardwareInput } from './shared/buzzer/inputs/hardwareInput.js';
import { request as httpRequest } from 'http';
import { WebSocket } from 'ws';
import { registerWsPath } from './shared/services/webSocketManager.js';
import { registerMode, initModeRegistry } from './shared/services/modeRegistry.js';
import { initModeSocket } from './shared/services/modeSocket.js';
import { nameThatTuneMode } from './modes/nameThatTune/index.js';
import { surveySaysMode } from './modes/surveySays/index.js';
import ssRoutes, { handlePiBuzzAccepted, handlePiWandTestBuzz } from './modes/surveySays/routes.js';
import { ttotoMode } from './modes/ttoto/index.js';
import ttotoRoutes, { handlePiBuzzAccepted as ttotoHandlePiBuzzAccepted } from './modes/ttoto/routes.js';

const PORT = Number(process.env.PORT ?? 3001);
/** How long the /api/buzzer proxy waits for the judge before answering 504. */
const JUDGE_TIMEOUT_MS = Number(process.env['JUDGE_TIMEOUT_MS'] ?? 5000);
const __dirname = dirname(fileURLToPath(import.meta.url));
const DIST = join(__dirname, '../../dist');

const app = express();

app.use(cors({ origin: '*' }));
app.use(express.json());

app.use('/api/mode', modeRoutes);
app.use('/api/build-info', buildInfoRoutes);
app.use('/api/game-show', gameShowRoutes);
app.use('/api/survey-says', ssRoutes);
app.use('/api/ttoto', ttotoRoutes);
app.use('/api/buzzer-source', buzzerSourceRoutes);
app.use('/api/buzzer', (req, res, next) => {
  const activeUrl = getActiveJudgeUrl();
  if (!activeUrl) return buzzerRoutes(req, res, next);

  const judgeUrl = new URL(activeUrl);
  const bindAddr = getHardwareSource() === 'wired' ? process.env['BIND_ADDR'] : undefined;
  const options = {
    hostname: judgeUrl.hostname,
    port: Number(judgeUrl.port) || 3001,
    path: `/api/buzzer${req.url}`,
    method: req.method,
    headers: { ...req.headers, host: judgeUrl.host },
    ...(bindAddr ? { localAddress: bindAddr } : {}),
  };
  const proxy = httpRequest(options, (piRes) => {
    res.writeHead(piRes.statusCode ?? 502, piRes.headers);
    piRes.pipe(res);
  });
  // Don't let a judge that never answers hold the request open forever.
  proxy.setTimeout(JUDGE_TIMEOUT_MS, () => proxy.destroy(new Error('judge timed out')));
  proxy.on('error', (err) => {
    if (res.headersSent) { res.end(); return; }
    res.status(err.message === 'judge timed out' ? 504 : 502).send(err.message);
  });
  // express.json() has already read the request stream when it parsed a JSON
  // body — even an empty `{}` — so the body must be re-sent here. Piping
  // req after that sends nothing and never ends, and the judge waits forever.
  const bodyWasParsed = (req as { _body?: boolean })._body === true;
  if (bodyWasParsed) {
    const body = JSON.stringify(req.body);
    proxy.removeHeader('transfer-encoding');
    proxy.setHeader('content-length', Buffer.byteLength(body));
    proxy.write(body);
    proxy.end();
  } else {
    req.pipe(proxy);
  }
});

app.use(express.static(DIST));
app.get('*', (_req, res) => {
  res.sendFile(join(DIST, 'index.html'));
});

const server = createServer(app);

// Keep a WS connection to the Pi alive-checked: a dropped Wi-Fi/Tailscale link
// on the Pi doesn't always send a clean TCP FIN, so the socket can go
// "zombie" (readyState stays OPEN but no data ever arrives again) without
// 'close'/'error' ever firing. Left alone, that silently swallows every real
// hardware buzz (or freezes the host's live status display) until the OS
// eventually times out the connection (which can take minutes). Ping/pong
// every 5s and force-terminate if a pong doesn't come back within 10s so
// callers' 'close' handlers fire promptly and can reconnect.
const PING_INTERVAL_MS = 5000;
const PONG_TIMEOUT_MS = 10000;

function keepAlive(ws: WebSocket, label: string): void {
  let pongTimer: ReturnType<typeof setTimeout> | null = null;
  const pingInterval = setInterval(() => {
    if (ws.readyState !== WebSocket.OPEN || pongTimer) return;
    pongTimer = setTimeout(() => {
      console.warn(`[${label}] no pong within timeout — terminating stale connection`);
      ws.terminate();
    }, PONG_TIMEOUT_MS);
    ws.ping();
  }, PING_INTERVAL_MS);
  ws.on('pong', () => {
    if (pongTimer) clearTimeout(pongTimer);
    pongTimer = null;
  });
  ws.on('close', () => {
    clearInterval(pingInterval);
    if (pongTimer) clearTimeout(pongTimer);
  });
}

attachGameShowSocket(server);
initModeSocket();
initLocalBuzzerEvents();

function connectJudgeSocket(activeUrl: string): WebSocket {
  const judgeUrl = new URL(activeUrl);
  return new WebSocket(`ws://${judgeUrl.hostname}:${judgeUrl.port || '3001'}/ws/buzzer`, {
    perMessageDeflate: false,
    handshakeTimeout: JUDGE_TIMEOUT_MS,
  });
}

const buzzerClients = new Set<WebSocket>();
registerWsPath('/ws/buzzer', (clientWs) => {
  buzzerClients.add(clientWs);
  clientWs.on('close', () => buzzerClients.delete(clientWs));
  clientWs.on('error', () => clientWs.terminate());

  const activeUrl = getActiveJudgeUrl();
  if (!activeUrl) return connectLocalBuzzerClient(clientWs);

  let upstream: WebSocket;
  try {
    upstream = connectJudgeSocket(activeUrl);
  } catch {
    clientWs.close(1011, 'Invalid judge URL');
    return;
  }
  upstream.on('open', () => keepAlive(upstream, 'BuzzerProxy'));
  clientWs.on('message', (msg, isBinary) => upstream.readyState === WebSocket.OPEN && upstream.send(msg, { binary: isBinary }));
  upstream.on('message', (msg) => clientWs.readyState === WebSocket.OPEN && clientWs.send(msg.toString()));
  clientWs.on('close', () => upstream.close());
  upstream.on('close', () => clientWs.close());
  upstream.on('error', () => upstream.close());
});

let sniffer: WebSocket | null = null;
let snifferTimer: ReturnType<typeof setTimeout> | null = null;

function connectPiSniffer(): void {
  snifferTimer = null;
  const activeUrl = getActiveJudgeUrl();
  if (!activeUrl) return;

  let socket: WebSocket;
  try {
    socket = connectJudgeSocket(activeUrl);
  } catch (err) {
    console.warn('[PiSniffer] Invalid judge URL:', err);
    return;
  }
  sniffer = socket;
  socket.on('open', () => {
    console.log('[PiSniffer] connected');
    keepAlive(socket, 'PiSniffer');
  });
  socket.on('message', (raw) => {
    if (sniffer !== socket) return;
    try {
      const msg = JSON.parse(raw.toString()) as { type: string; payload: Record<string, unknown> };
      if (msg.type === 'BUZZ_ACCEPTED') {
        const windowId = msg.payload['windowId'] as string | null;
        const controllerId = String(msg.payload['controllerId'] ?? '');
        console.log(`[PiSniffer] BUZZ_ACCEPTED windowId=${windowId} controllerId=${controllerId}`);
        handlePiBuzzAccepted(windowId, controllerId);
        ttotoHandlePiBuzzAccepted(windowId, controllerId);
      }
      if (msg.type === 'BUZZ_RECEIVED' && msg.payload['windowId'] === 'ss-wand-test') {
        const controllerId = String(msg.payload['controllerId'] ?? '');
        if (controllerId) handlePiWandTestBuzz(controllerId);
      }
    } catch { /* ignore malformed */ }
  });
  socket.on('close', () => {
    if (sniffer !== socket) return;
    sniffer = null;
    console.warn('[PiSniffer] disconnected — reconnecting in 3s...');
    snifferTimer = setTimeout(connectPiSniffer, 3000);
  });
  socket.on('error', () => socket.close());
}

onHardwareSourceChange(() => {
  for (const client of buzzerClients) client.close(1012, 'Buzzer source changed');
  if (snifferTimer) clearTimeout(snifferTimer);
  const previous = sniffer;
  sniffer = null;
  previous?.close();
  connectPiSniffer();
});
if (getActiveJudgeUrl()) snifferTimer = setTimeout(connectPiSniffer, 2000);

registerMode(nameThatTuneMode);
registerMode(surveySaysMode);
registerMode(ttotoMode);
initModeRegistry();

server.listen(PORT, () => {
  console.log(`Game show server listening on http://localhost:${PORT}`);
  void initHardwareInput();
});
