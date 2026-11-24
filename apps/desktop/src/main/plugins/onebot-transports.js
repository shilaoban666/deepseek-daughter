// OneBot 11 的四种网络方式，统一成同一个接口给 QQ 插件用：
//   start() / stop() / action(name, params) → 响应 / 事件 'event'(消息) / 'status'({state, error})
//
//   正向 WebSocket（协议端的 wsServers / “WebSocket 服务器”）：大肥鱼去连，断了按 2、4、8…最长 30 秒重连。
//   反向 WebSocket（协议端的 wsClients / “WebSocket 客户端”）：大肥鱼在本机开一个 WebSocket，等协议端来连。
//   HTTP（协议端的 httpServers + httpClients）：动作走协议端的 HTTP 接口，事件由协议端 POST 到大肥鱼开的本机端口。
//
// 规矩：只连本机、只听 127.0.0.1。令牌（access token）三种方式都认：
//   连过去时放在 access_token 查询参数和 Authorization: Bearer 里；别人连过来时查 Authorization: Bearer、access_token 查询参数，
//   HTTP 上报还认 X-Signature（HMAC-SHA1，OneBot 11 的 secret）。

const { EventEmitter } = require('events');
const http = require('http');
const crypto = require('crypto');
const { ReverseWebSocket } = require('../channels/wechat-onebot');

const MAX_BODY = 1024 * 1024;

const sameToken = (a, b) => {
  const x = Buffer.from(String(a || ''));
  const y = Buffer.from(String(b || ''));
  return x.length === y.length && crypto.timingSafeEqual(x, y);
};

/** 正向 WebSocket：大肥鱼去连协议端 */
class ForwardWS extends EventEmitter {
  constructor({ url, token = '', WebSocketImpl = globalThis.WebSocket, timers = { setTimeout, clearTimeout } } = {}) {
    super();
    if (!WebSocketImpl) throw new Error('当前运行环境没有 WebSocket');
    this.url = url;
    this.token = token;
    this.WS = WebSocketImpl;
    this.timers = timers;
    this.ws = null;
    this.pending = new Map();
    this.nextEcho = 1;
    this.failures = 0;
    this.retry = null;
    this.stopping = false;
  }

  describe() {
    return `正向 WebSocket ${new URL(this.url).host}`;
  }

  start() {
    this.stopping = false;
    this.connect();
  }

  connect() {
    if (this.stopping) return;
    this.emit('status', { state: 'connecting' });
    const u = new URL(this.url);
    if (this.token) u.searchParams.set('access_token', this.token);
    let ws;
    try {
      ws = new this.WS(u.toString(), this.token ? { headers: { Authorization: `Bearer ${this.token}` } } : undefined);
    } catch (err) {
      return this.scheduleRetry(err.message);
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.failures = 0;
      this.emit('status', { state: 'online' });
    });
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      } catch {
        return;
      }
      this.receive(msg);
    });
    ws.addEventListener('close', (ev) => {
      if (this.ws !== ws) return;
      this.ws = null;
      this.failAll('QQ 连接断开了');
      if (this.stopping) return;
      const reason = ev.code === 1006 || !ev.code ? '连不上协议端：它没开，或者地址、端口不对' : ev.code === 1008 || ev.code === 4001 || /token|auth|令牌/i.test(ev.reason || '') ? '协议端拒绝了连接：访问令牌不对' : `连接被关闭（${ev.code}${ev.reason ? ` ${ev.reason}` : ''}）`;
      this.scheduleRetry(reason);
    });
    ws.addEventListener('error', () => {
      /* close 事件会跟着来 */
    });
  }

  scheduleRetry(reason) {
    this.failures += 1;
    const delay = Math.min(30000, 2000 * 2 ** Math.max(0, this.failures - 1));
    this.emit('status', { state: 'waiting', error: reason, retryIn: delay });
    this.timers.clearTimeout(this.retry);
    this.retry = this.timers.setTimeout(() => {
      this.retry = null;
      this.connect();
    }, delay);
  }

  receive(msg) {
    if (msg && msg.echo != null && this.pending.has(String(msg.echo))) {
      const p = this.pending.get(String(msg.echo));
      this.pending.delete(String(msg.echo));
      this.timers.clearTimeout(p.timer);
      if (msg.status === 'failed' || (msg.retcode != null && msg.retcode !== 0)) p.reject(new Error(msg.wording || msg.message || `协议端返回错误 ${msg.retcode}`));
      else p.resolve(msg);
      return;
    }
    this.emit('event', msg);
  }

  action(action, params = {}, timeoutMs = 10000) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.reject(new Error('QQ 还没连上'));
    const echo = `dfy-${this.nextEcho++}`;
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error(`协议端没有响应 ${action}`));
      }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      ws.send(JSON.stringify({ action, params, echo }));
    });
  }

  failAll(msg) {
    for (const p of this.pending.values()) {
      this.timers.clearTimeout(p.timer);
      p.reject(new Error(msg));
    }
    this.pending.clear();
  }

  async stop() {
    this.stopping = true;
    this.timers.clearTimeout(this.retry);
    this.retry = null;
    const ws = this.ws;
    this.ws = null;
    this.failAll('QQ 插件已停止');
    try {
      ws?.close();
    } catch {
      /* 已经关了 */
    }
  }
}

/** 反向 WebSocket：协议端来连大肥鱼。路径认 /onebot/v11/ws、/ws、/ 三种写法 */
class ReverseWS extends EventEmitter {
  constructor({ port, token = '' } = {}) {
    super();
    this.port = port;
    this.server = new ReverseWebSocket({ host: '127.0.0.1', port, path: '/onebot/v11/ws', token });
    const upgrade = this.server.upgrade.bind(this.server);
    this.server.upgrade = (req, socket, head) => {
      const u = new URL(req.url || '/', 'http://127.0.0.1');
      // 有的协议端把令牌放在查询参数里
      const q = u.searchParams.get('access_token');
      if (q && !req.headers.authorization) req.headers.authorization = `Bearer ${q}`;
      if (['/onebot/v11/ws', '/onebot/v11/ws/', '/ws', '/'].includes(u.pathname)) req.url = '/onebot/v11/ws';
      return upgrade(req, socket, head);
    };
    this.server.on('open', () => this.emit('status', { state: 'online' }));
    this.server.on('close', () => this.emit('status', { state: 'waiting', error: '协议端断开了，等它重连' }));
    this.server.on('event', (m) => this.emit('event', m));
    this.server.on('error', () => {});
  }

  describe() {
    return `反向 WebSocket ws://127.0.0.1:${this.port}/onebot/v11/ws`;
  }

  async start() {
    try {
      await this.server.start();
      this.emit('status', { state: 'waiting', error: null, note: `在 127.0.0.1:${this.port} 等协议端来连` });
    } catch (err) {
      this.emit('status', { state: 'error', error: err.code === 'EADDRINUSE' ? `端口 ${this.port} 被别的程序占用了，换一个端口` : err.message });
    }
  }

  action(action, params, timeoutMs) {
    return this.server.action(action, params, timeoutMs).catch((err) => Promise.reject(new Error(err.message.replace('微信通道', 'QQ 协议端'))));
  }

  stop() {
    return this.server.stop();
  }
}

/** HTTP：动作 POST 到协议端的 HTTP 接口；事件由协议端 POST 到大肥鱼在本机开的端口 */
class HttpTransport extends EventEmitter {
  constructor({ url, postPort, token = '', fetchImpl = globalThis.fetch, timers = { setTimeout, clearTimeout, setInterval, clearInterval } } = {}) {
    super();
    this.url = String(url).replace(/\/$/, '');
    this.postPort = postPort;
    this.token = token;
    this.fetch = fetchImpl;
    this.timers = timers;
    this.server = null;
    this.state = 'connecting';
    this.check = null;
    this.stopping = false;
  }

  describe() {
    return `HTTP ${new URL(this.url).host}，上报到 127.0.0.1:${this.postPort}`;
  }

  async start() {
    this.stopping = false;
    this.server = http.createServer((req, res) => this.onPost(req, res));
    try {
      await new Promise((resolve, reject) => {
        this.server.once('error', reject);
        this.server.listen(this.postPort, '127.0.0.1', resolve);
      });
    } catch (err) {
      this.server = null;
      return this.emit('status', { state: 'error', error: err.code === 'EADDRINUSE' ? `上报端口 ${this.postPort} 被别的程序占用了，换一个端口` : err.message });
    }
    this.probe();
    this.check = this.timers.setInterval(() => this.probe(), 30000);
  }

  /** 定时问一下协议端还在不在（get_status） */
  async probe() {
    if (this.stopping) return;
    try {
      await this.action('get_status', {}, 5000);
      if (this.state !== 'online') {
        this.state = 'online';
        this.emit('status', { state: 'online' });
      }
    } catch (err) {
      this.state = 'waiting';
      this.emit('status', { state: 'waiting', error: err.message });
    }
  }

  onPost(req, res) {
    if (req.method !== 'POST') {
      res.writeHead(405);
      return res.end();
    }
    const parts = [];
    let size = 0;
    req.on('data', (c) => {
      size += c.length;
      if (size <= MAX_BODY) parts.push(c);
    });
    req.on('end', () => {
      if (size > MAX_BODY) {
        res.writeHead(413);
        return res.end();
      }
      const body = Buffer.concat(parts);
      if (this.token) {
        const auth = String(req.headers.authorization || '').replace(/^(Bearer|Token)\s+/i, '');
        const q = new URL(req.url || '/', 'http://127.0.0.1').searchParams.get('access_token');
        const sig = String(req.headers['x-signature'] || '');
        const want = `sha1=${crypto.createHmac('sha1', this.token).update(body).digest('hex')}`;
        if (!sameToken(auth, this.token) && !sameToken(q, this.token) && !sameToken(sig, want)) {
          res.writeHead(401);
          return res.end();
        }
      }
      let msg;
      try {
        msg = JSON.parse(body.toString('utf8'));
      } catch {
        res.writeHead(400);
        return res.end();
      }
      // 回 204：不用“快速操作”，回复一律走动作接口
      res.writeHead(204);
      res.end();
      if (this.state !== 'online') {
        this.state = 'online';
        this.emit('status', { state: 'online' });
      }
      this.emit('event', msg);
    });
  }

  async action(action, params = {}, timeoutMs = 10000) {
    const ctl = new AbortController();
    const timer = this.timers.setTimeout(() => ctl.abort(), timeoutMs);
    let res;
    try {
      res = await this.fetch(`${this.url}/${action}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', ...(this.token ? { Authorization: `Bearer ${this.token}` } : {}) },
        body: JSON.stringify(params),
        signal: ctl.signal,
      });
    } catch (err) {
      throw new Error(err.name === 'AbortError' ? `协议端没有响应 ${action}` : '连不上协议端的 HTTP 接口：它没开，或者地址、端口不对');
    } finally {
      this.timers.clearTimeout(timer);
    }
    if (res.status === 401 || res.status === 403) throw new Error('协议端拒绝了请求：访问令牌不对');
    if (!res.ok) throw new Error(`协议端返回 HTTP ${res.status}`);
    const msg = await res.json().catch(() => ({}));
    if (msg.status === 'failed' || (msg.retcode != null && msg.retcode !== 0)) throw new Error(msg.wording || msg.message || `协议端返回错误 ${msg.retcode}`);
    return msg;
  }

  async stop() {
    this.stopping = true;
    this.timers.clearInterval(this.check);
    this.check = null;
    const s = this.server;
    this.server = null;
    if (s) await new Promise((r) => {
      s.close(() => r());
      s.closeAllConnections?.();
    });
  }
}

function createTransport(config, deps = {}) {
  if (config.transport === 'ws-reverse') return new ReverseWS({ port: config.reversePort, token: config.token });
  if (config.transport === 'http') return new HttpTransport({ url: config.httpUrl, postPort: config.postPort, token: config.token, fetchImpl: deps.fetchImpl, timers: deps.timers });
  return new ForwardWS({ url: config.wsUrl, token: config.token, WebSocketImpl: deps.WebSocketImpl, timers: deps.timers });
}

// ---------- 探测本机协议端 ----------

const WS_PORTS = [3001, 3002, 6700, 6199, 8080, 8081, 5700];
const HTTP_PORTS = [3000, 5700, 5701, 8080, 3002, 6700];

/** 试着和本机某个端口做一次 WebSocket 握手：ok（连上且没被踢）/ needs-token / bad-token / null（不是 WebSocket） */
function probeWS(port, token, timeoutMs = 1500) {
  return new Promise((resolve) => {
    const path = token ? `/?access_token=${encodeURIComponent(token)}` : '/';
    const req = http.request({ host: '127.0.0.1', port, path, headers: { Connection: 'Upgrade', Upgrade: 'websocket', 'Sec-WebSocket-Version': '13', 'Sec-WebSocket-Key': crypto.randomBytes(16).toString('base64'), ...(token ? { Authorization: `Bearer ${token}` } : {}) }, timeout: timeoutMs });
    const done = (v) => {
      req.destroy();
      resolve(v);
    };
    req.on('upgrade', (_res, socket) => {
      // 有的协议端先接受握手、再用关闭帧拒绝令牌：等一小会儿看第一个帧
      const t = setTimeout(() => {
        socket.destroy();
        resolve('ok');
      }, 700);
      socket.once('data', (buf) => {
        clearTimeout(t);
        socket.destroy();
        resolve((buf[0] & 0x0f) === 8 ? (token ? 'bad-token' : 'needs-token') : 'ok');
      });
      socket.on('error', () => {});
    });
    req.on('response', (res) => {
      res.resume();
      done(res.statusCode === 401 || res.statusCode === 403 ? (token ? 'bad-token' : 'needs-token') : null);
    });
    req.on('timeout', () => done(null));
    req.on('error', () => resolve(null));
    req.end();
  });
}

/** 试着调本机某个端口的 get_login_info：ok（带回 QQ 号）/ needs-token / bad-token / null */
async function probeHTTP(port, token, fetchImpl = globalThis.fetch, timeoutMs = 1500) {
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), timeoutMs);
  try {
    const res = await fetchImpl(`http://127.0.0.1:${port}/get_login_info`, { method: 'POST', headers: { 'Content-Type': 'application/json', ...(token ? { Authorization: `Bearer ${token}` } : {}) }, body: '{}', signal: ctl.signal });
    if (res.status === 401 || res.status === 403) return { status: token ? 'bad-token' : 'needs-token' };
    if (!res.ok) return null;
    const j = await res.json().catch(() => null);
    if (!j || (j.retcode == null && j.status == null)) return null;
    return { status: 'ok', selfId: j.data?.user_id ? String(j.data.user_id) : null, nickname: j.data?.nickname || '' };
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

/** 扫一遍本机常见的 OneBot 端口。只连 127.0.0.1。ports 可以在测试里换成指定的端口 */
async function detect({ token = '', skip = [], fetchImpl, ports = { ws: WS_PORTS, http: HTTP_PORTS } } = {}) {
  const ws = await Promise.all((ports.ws || []).filter((p) => !skip.includes(p)).map(async (port) => ({ transport: 'ws-forward', port, url: `ws://127.0.0.1:${port}`, status: await probeWS(port, token) })));
  const hp = await Promise.all((ports.http || []).filter((p) => !skip.includes(p)).map(async (port) => ({ transport: 'http', port, url: `http://127.0.0.1:${port}`, ...((await probeHTTP(port, token, fetchImpl)) || { status: null }) })));
  return [...ws, ...hp].filter((x) => x.status);
}

module.exports = { ForwardWS, ReverseWS, HttpTransport, createTransport, detect, probeWS, probeHTTP };
