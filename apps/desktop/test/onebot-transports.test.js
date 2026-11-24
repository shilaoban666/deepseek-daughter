// OneBot 11 传输层：正向 WS 用假 WebSocket 测；反向 WS、HTTP 用真实的本机回环连接测；探测用假协议端。
// 端口一律用 0（系统分配）再读实际端口，不写死。

const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const { ForwardWS, ReverseWS, HttpTransport, createTransport, detect } = require('../src/main/plugins/onebot-transports');

const tick = () => new Promise((r) => setImmediate(r));
async function until(fn, ms = 3000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('等太久了');
    await new Promise((r) => setTimeout(r, 5));
  }
}

/** 假时钟：记下排了哪些定时器，测试里手动触发 */
function fakeTimers() {
  const scheduled = [];
  return {
    scheduled,
    setTimeout(fn, ms) { scheduled.push({ fn, ms }); return scheduled.length; },
    clearTimeout() {},
    setInterval(fn, ms) { scheduled.push({ fn, ms }); return scheduled.length; },
    clearInterval() {},
  };
}

/** 假 WebSocket：记下地址和发来的动作，默认按 echo 回 ok */
function fakeWS({ respond = true } = {}) {
  const sockets = [];
  class FakeWS extends EventEmitter {
    constructor(url, opts) {
      super();
      this.url = url;
      this.opts = opts;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
      setImmediate(() => { this.readyState = 1; this.emit('open', {}); });
    }
    addEventListener(n, f) { this.on(n, f); }
    send(data) {
      const msg = JSON.parse(data);
      this.sent.push(msg);
      if (!respond) return;
      setImmediate(() => this.emit('message', { data: JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 1 }, echo: msg.echo }) }));
    }
    push(m) { this.emit('message', { data: JSON.stringify(m) }); }
    close(code = 1000, reason = '') { this.readyState = 3; this.emit('close', { code, reason }); }
  }
  return { FakeWS, sockets };
}

/** 起一个真的反向 WS 服务端（端口 0），返回实际端口 */
async function startReverse(token = '') {
  const rw = new ReverseWS({ port: 0, token });
  await rw.start();
  const port = rw.server.server.address().port;
  return { rw, port };
}
const connect = (port, path = '/onebot/v11/ws', opts) => new WebSocket(`ws://127.0.0.1:${port}${path}`, opts);
const opened = (ws) => new Promise((resolve, reject) => { ws.addEventListener('open', resolve); ws.addEventListener('error', reject); });

/** 裸的 HTTP Upgrade 请求：看服务端回的状态码（101 = 握手成功） */
function rawUpgrade(port, path = '/onebot/v11/ws', headers = {}) {
  return new Promise((resolve) => {
    const req = http.request({ host: '127.0.0.1', port, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), ...headers } });
    req.on('response', (res) => { res.resume(); resolve(res.statusCode); });
    req.on('upgrade', (_res, socket) => { socket.destroy(); resolve(101); });
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** 假的协议端 HTTP 接口：get_status / send_private_msg 回 ok，检查 Authorization */
function fakeProtocol({ token = '' } = {}) {
  const calls = [];
  const server = http.createServer((req, res) => {
    let body = '';
    req.on('data', (c) => (body += c));
    req.on('end', () => {
      calls.push({ url: req.url, auth: req.headers.authorization || '', body });
      const auth = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      if (token && auth !== token) { res.writeHead(401); return res.end(); }
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: 123, nickname: '小号', online: true } }));
    });
  });
  return {
    calls,
    listen: () => new Promise((r) => server.listen(0, '127.0.0.1', r)),
    port: () => server.address().port,
    close: () => new Promise((r) => server.close(r)),
  };
}

// ---------- 正向 WebSocket ----------

test('正向 WS：令牌放在 access_token 和 Authorization 里；连上后 online', async () => {
  const { FakeWS, sockets } = fakeWS();
  const t = new ForwardWS({ url: 'ws://127.0.0.1:3001', token: 'tok en', WebSocketImpl: FakeWS });
  const states = [];
  t.on('status', (s) => states.push(s.state));
  t.start();
  await until(() => sockets[0]?.readyState === 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:3001/?access_token=tok+en');
  assert.equal(sockets[0].opts.headers.Authorization, 'Bearer tok en');
  await until(() => states.includes('online'));
  await t.stop();
});

test('正向 WS：没有令牌就不带 access_token', async () => {
  const { FakeWS, sockets } = fakeWS();
  const t = new ForwardWS({ url: 'ws://127.0.0.1:3001', WebSocketImpl: FakeWS });
  t.start();
  await until(() => sockets[0]?.readyState === 1);
  assert.equal(sockets[0].url, 'ws://127.0.0.1:3001/');
  assert.equal(sockets[0].opts, undefined);
  await t.stop();
});

test('正向 WS：连不上（1006）按 2、4、8 秒重试', async () => {
  const timers = fakeTimers();
  class DeadWS extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('close', { code: 1006 })); }
    addEventListener(n, f) { this.on(n, f); }
    close() {}
  }
  const t = new ForwardWS({ url: 'ws://127.0.0.1:3001', WebSocketImpl: DeadWS, timers });
  const states = [];
  t.on('status', (s) => states.push(s));
  t.start();
  await until(() => timers.scheduled.length === 1);
  assert.equal(states.at(-1).state, 'waiting');
  assert.match(states.at(-1).error, /连不上/);
  timers.scheduled[0].fn();
  await until(() => timers.scheduled.length === 2);
  timers.scheduled[1].fn();
  await until(() => timers.scheduled.length === 3);
  assert.deepEqual(timers.scheduled.map((s) => s.ms), [2000, 4000, 8000]);
  await t.stop();
});

test('正向 WS：1008 是访问令牌不对', async () => {
  const timers = fakeTimers();
  class RejectWS extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('close', { code: 1008, reason: 'token' })); }
    addEventListener(n, f) { this.on(n, f); }
    close() {}
  }
  const t = new ForwardWS({ url: 'ws://127.0.0.1:3001', token: 'bad', WebSocketImpl: RejectWS, timers });
  const states = [];
  t.on('status', (s) => states.push(s));
  t.start();
  await until(() => states.length >= 2);
  assert.equal(states.at(-1).state, 'waiting');
  assert.match(states.at(-1).error, /访问令牌不对/);
  await t.stop();
});

test('正向 WS：stop() 之后不再重连', async () => {
  const timers = fakeTimers();
  class DeadWS extends EventEmitter {
    constructor() { super(); setImmediate(() => this.emit('close', { code: 1006 })); }
    addEventListener(n, f) { this.on(n, f); }
    close() {}
  }
  const t = new ForwardWS({ url: 'ws://127.0.0.1:3001', WebSocketImpl: DeadWS, timers });
  t.start();
  await until(() => timers.scheduled.length === 1);
  await t.stop();
  timers.scheduled[0].fn();
  await tick();
  assert.equal(timers.scheduled.length, 1, '停下后触发定时器也不会再连');
});

test('正向 WS：action 按 echo 配对；没有 echo 的消息是事件', async () => {
  const { FakeWS, sockets } = fakeWS();
  const t = new ForwardWS({ url: 'ws://127.0.0.1:3001', WebSocketImpl: FakeWS });
  await assert.rejects(t.action('get_status'), /QQ 还没连上/);
  t.start();
  await until(() => sockets[0]?.readyState === 1);
  const events = [];
  t.on('event', (m) => events.push(m));
  const r = await t.action('send_private_msg', { user_id: 1 });
  assert.equal(r.retcode, 0);
  assert.equal(sockets[0].sent[0].action, 'send_private_msg');
  assert.ok(sockets[0].sent[0].echo, '动作带 echo');
  sockets[0].push({ post_type: 'message', message_type: 'private', user_id: 7 });
  await until(() => events.length === 1);
  assert.equal(events[0].user_id, 7);
  await t.stop();
});

test('正向 WS：协议端报错用它的 wording；不响应就超时', async () => {
  const timers = fakeTimers();
  const { FakeWS, sockets } = fakeWS({ respond: false });
  const t = new ForwardWS({ url: 'ws://127.0.0.1:3001', WebSocketImpl: FakeWS, timers });
  t.start();
  await until(() => sockets[0]?.readyState === 1);
  // 协议端回 failed
  const p1 = t.action('send_group_msg', {});
  await until(() => sockets[0].sent.length === 1);
  sockets[0].push({ status: 'failed', retcode: 1400, wording: '发不出去', echo: sockets[0].sent[0].echo });
  await assert.rejects(p1, /发不出去/);
  // 协议端不响应 → 超时（第一个定时器是 p1 的，已经配对消掉了；第二个才是 p2 的）
  const p2 = t.action('get_status', {}, 10000);
  await until(() => timers.scheduled.length === 2);
  timers.scheduled[1].fn();
  await assert.rejects(p2, /协议端没有响应 get_status/);
  await t.stop();
});

// ---------- 反向 WebSocket（真实回环） ----------

test('反向 WS：没带令牌被拒（401）', async () => {
  const { rw, port } = await startReverse('sekret');
  try {
    assert.equal(await rawUpgrade(port), 401, '服务端直接回 401');
    const ws = connect(port);
    const err = await new Promise((resolve) => { ws.addEventListener('error', resolve); ws.addEventListener('open', () => resolve(null)); });
    assert.ok(err, 'WebSocket 客户端连不上');
    assert.notEqual(ws.readyState, 1);
  } finally {
    await rw.stop();
  }
});

test('反向 WS：Authorization: Bearer 通过；连上 online，断开 waiting', async () => {
  const { rw, port } = await startReverse('sekret');
  try {
    const states = [];
    rw.on('status', (s) => states.push(s));
    const ws = connect(port, '/onebot/v11/ws', { headers: { Authorization: 'Bearer sekret' } });
    await opened(ws);
    await until(() => states.some((s) => s.state === 'online'));
    ws.close();
    await until(() => states.at(-1)?.state === 'waiting');
    assert.match(states.at(-1).error, /协议端断开/);
  } finally {
    await rw.stop();
  }
});

test('反向 WS：?access_token= 也通过', async () => {
  const { rw, port } = await startReverse('sekret');
  try {
    const ws = connect(port, '/onebot/v11/ws?access_token=sekret');
    await opened(ws);
    await until(() => rw.server.socket);
    ws.close();
    await until(() => !rw.server.socket);
  } finally {
    await rw.stop();
  }
});

test('反向 WS：路径 / 和 /ws 也能连', async () => {
  const { rw, port } = await startReverse();
  try {
    for (const p of ['/', '/ws']) {
      const ws = connect(port, p);
      await opened(ws);
      await until(() => rw.server.socket);
      ws.close();
      await until(() => !rw.server.socket);
    }
  } finally {
    await rw.stop();
  }
});

test('反向 WS：协议端推的事件到达传输层', async () => {
  const { rw, port } = await startReverse();
  try {
    const ws = connect(port);
    await opened(ws);
    await until(() => rw.server.socket);
    const events = [];
    rw.on('event', (m) => events.push(m));
    // 反向 WS 里协议端是客户端：它发一条没有 echo 的消息就是事件
    ws.send(JSON.stringify({ post_type: 'message', message_type: 'private', user_id: 1, message: 'hi' }));
    await until(() => events.length === 1);
    assert.equal(events[0].post_type, 'message');
    assert.equal(events[0].user_id, 1);
    ws.close();
  } finally {
    await rw.stop();
  }
});

test('反向 WS：action 发给协议端，echo 响应配对回来', async () => {
  const { rw, port } = await startReverse();
  try {
    const ws = connect(port);
    await opened(ws);
    await until(() => rw.server.socket);
    ws.addEventListener('message', (ev) => {
      const m = JSON.parse(ev.data);
      if (m.action) ws.send(JSON.stringify({ status: 'ok', retcode: 0, data: { message_id: 9 }, echo: m.echo }));
    });
    const r = await rw.action('send_private_msg', { user_id: 1 });
    assert.equal(r.data.message_id, 9);
    ws.close();
  } finally {
    await rw.stop();
  }
});

// ---------- HTTP（真实回环） ----------

test('HTTP：启动后探测在线；没令牌的上报被拒 401', async () => {
  const proto = fakeProtocol({ token: 'sekret' });
  await proto.listen();
  const t = new HttpTransport({ url: `http://127.0.0.1:${proto.port()}`, postPort: 0, token: 'sekret' });
  try {
    const states = [];
    t.on('status', (s) => states.push(s));
    await t.start();
    const postPort = t.server.address().port;
    await until(() => states.some((s) => s.state === 'online'));
    assert.ok(proto.calls.some((c) => c.url === '/get_status' && c.auth === 'Bearer sekret'));
    const res = await fetch(`http://127.0.0.1:${postPort}/onebot/v11/event`, { method: 'POST', body: JSON.stringify({ post_type: 'message' }) });
    assert.equal(res.status, 401);
  } finally {
    await t.stop();
    await proto.close();
  }
});

test('HTTP：Authorization 对 → 204，事件发出来', async () => {
  const proto = fakeProtocol({ token: 'sekret' });
  await proto.listen();
  const t = new HttpTransport({ url: `http://127.0.0.1:${proto.port()}`, postPort: 0, token: 'sekret' });
  try {
    await t.start();
    const postPort = t.server.address().port;
    const events = [];
    t.on('event', (m) => events.push(m));
    const res = await fetch(`http://127.0.0.1:${postPort}/`, { method: 'POST', headers: { Authorization: 'Bearer sekret', 'Content-Type': 'application/json' }, body: JSON.stringify({ post_type: 'message', message_type: 'private', user_id: 7, message: 'hi' }) });
    assert.equal(res.status, 204);
    await until(() => events.length === 1);
    assert.equal(events[0].user_id, 7);
  } finally {
    await t.stop();
    await proto.close();
  }
});

test('HTTP：X-Signature（HMAC-SHA1）对 → 204；签名不对 401', async () => {
  const proto = fakeProtocol({ token: 'sekret' });
  await proto.listen();
  const t = new HttpTransport({ url: `http://127.0.0.1:${proto.port()}`, postPort: 0, token: 'sekret' });
  try {
    await t.start();
    const postPort = t.server.address().port;
    const body = JSON.stringify({ post_type: 'meta_event', meta_event_type: 'heartbeat' });
    const sig = `sha1=${crypto.createHmac('sha1', 'sekret').update(body).digest('hex')}`;
    const ok = await fetch(`http://127.0.0.1:${postPort}/`, { method: 'POST', headers: { 'X-Signature': sig }, body });
    assert.equal(ok.status, 204);
    const bad = await fetch(`http://127.0.0.1:${postPort}/`, { method: 'POST', headers: { 'X-Signature': 'sha1=0000000000000000000000000000000000000000' }, body });
    assert.equal(bad.status, 401);
  } finally {
    await t.stop();
    await proto.close();
  }
});

test('HTTP：坏 JSON 400；超过 1 MB 413', async () => {
  const proto = fakeProtocol({ token: 'sekret' });
  await proto.listen();
  const t = new HttpTransport({ url: `http://127.0.0.1:${proto.port()}`, postPort: 0, token: 'sekret' });
  try {
    await t.start();
    const postPort = t.server.address().port;
    const auth = { Authorization: 'Bearer sekret' };
    const bad = await fetch(`http://127.0.0.1:${postPort}/`, { method: 'POST', headers: auth, body: '{bad json' });
    assert.equal(bad.status, 400);
    const big = await fetch(`http://127.0.0.1:${postPort}/`, { method: 'POST', headers: auth, body: 'x'.repeat(1024 * 1024 + 10) });
    assert.equal(big.status, 413);
  } finally {
    await t.stop();
    await proto.close();
  }
});

test('HTTP：action 令牌不对报“访问令牌不对”；连不上报“连不上协议端的 HTTP 接口”', async () => {
  const proto = fakeProtocol({ token: 'sekret' });
  await proto.listen();
  const t = new HttpTransport({ url: `http://127.0.0.1:${proto.port()}`, postPort: 0, token: 'wrong' });
  const dead = new HttpTransport({ url: 'http://127.0.0.1:1', postPort: 0 });
  try {
    await t.start();
    await assert.rejects(t.action('get_status'), /访问令牌不对/);
    await dead.start();
    await assert.rejects(dead.action('get_status'), /连不上协议端的 HTTP 接口/);
  } finally {
    await t.stop();
    await dead.stop();
    await proto.close();
  }
});

// ---------- 探测 / 工厂 ----------

test('探测：找到本机 WS（要令牌）和 HTTP（带回 QQ 号）；skip 跳过自己的端口', async () => {
  const wsSrv = http.createServer((_req, res) => { res.writeHead(401); res.end(); });
  await new Promise((r) => wsSrv.listen(0, '127.0.0.1', r));
  const wsPort = wsSrv.address().port;
  const proto = fakeProtocol({ token: 'sekret' });
  await proto.listen();
  const httpPort = proto.port();
  try {
    // 不带令牌：两边都要令牌
    const noTok = await detect({ ports: { ws: [wsPort], http: [httpPort] } });
    assert.deepEqual(noTok.find((x) => x.transport === 'ws-forward'), { transport: 'ws-forward', port: wsPort, url: `ws://127.0.0.1:${wsPort}`, status: 'needs-token' });
    assert.equal(noTok.find((x) => x.transport === 'http').status, 'needs-token');
    // 带对令牌：HTTP 带回 QQ 号（假 WS 服务一律拒绝，所以是 bad-token）
    const good = await detect({ token: 'sekret', ports: { ws: [wsPort], http: [httpPort] } });
    assert.equal(good.find((x) => x.transport === 'ws-forward').status, 'bad-token');
    const hp = good.find((x) => x.transport === 'http');
    assert.equal(hp.status, 'ok');
    assert.equal(hp.selfId, '123');
    // 带错令牌：两边都是 bad-token
    const bad = await detect({ token: 'wrong', ports: { ws: [wsPort], http: [httpPort] } });
    assert.equal(bad.find((x) => x.transport === 'ws-forward').status, 'bad-token');
    assert.equal(bad.find((x) => x.transport === 'http').status, 'bad-token');
    // skip 掉 WS 端口就只剩 HTTP
    const skipped = await detect({ token: 'sekret', skip: [wsPort], ports: { ws: [wsPort], http: [httpPort] } });
    assert.ok(skipped.every((x) => x.transport === 'http'));
  } finally {
    await new Promise((r) => wsSrv.close(r));
    await proto.close();
  }
});

test('createTransport：按配置选传输层', () => {
  const { FakeWS } = fakeWS();
  assert.ok(createTransport({ transport: 'ws-reverse', reversePort: 0, token: '' }) instanceof ReverseWS);
  assert.ok(createTransport({ transport: 'http', httpUrl: 'http://127.0.0.1:3000', postPort: 0 }) instanceof HttpTransport);
  assert.ok(createTransport({ transport: 'ws-forward', wsUrl: 'ws://127.0.0.1:3001' }, { WebSocketImpl: FakeWS }) instanceof ForwardWS);
  assert.ok(createTransport({}, { WebSocketImpl: FakeWS }) instanceof ForwardWS, '默认正向 WS');
});