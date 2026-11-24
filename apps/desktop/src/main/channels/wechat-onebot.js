const http = require('http');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11';
const MAX_FRAME = 1024 * 1024;

const HOOK_ERRORS = {
  BACKEND_UNAVAILABLE: 'WeChat-Hook 后端没启动或连不上（BACKEND_UNAVAILABLE），请先启动 Hook 服务',
  HOOK_VERSION_MISMATCH: '微信客户端版本和 WeChat-Hook 不匹配（HOOK_VERSION_MISMATCH），请核对兼容的微信版本',
  HOOK_ACCOUNT_NOT_READY: '微信还没登录或账号还没就绪（HOOK_ACCOUNT_NOT_READY），请先在电脑端微信完成登录',
  NO_NEW_SERVER_RECEIPT: '微信消息回执超时（NO_NEW_SERVER_RECEIPT），请检查微信是否掉线或重启 Hook',
};

function translateHookError(raw) {
  const s = String(raw || '');
  for (const [code, msg] of Object.entries(HOOK_ERRORS)) {
    if (s.includes(code)) return msg;
  }
  return s;
}

function onebotId(value) {
  return Number((BigInt(`0x${crypto.createHash('sha256').update(String(value)).digest('hex').slice(0, 16)}`) % 2147483647n) + 1n);
}

function wsFrame(opcode, payload = Buffer.alloc(0)) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  if (body.length < 126) return Buffer.concat([Buffer.from([0x80 | opcode, body.length]), body]);
  if (body.length < 65536) return Buffer.concat([Buffer.from([0x80 | opcode, 126, body.length >> 8, body.length & 255]), body]);
  throw new Error('微信 WebSocket 帧过大');
}

class ReverseWebSocket extends EventEmitter {
  constructor({ host = '127.0.0.1', port = 11229, path = '/ws', token = '' } = {}) {
    super();
    this.config = { host, port, path, token };
    this.server = null;
    this.socket = null;
    this.pending = new Map();
    this.nextEcho = 1;
  }

  async start() {
    if (this.server) return;
    const server = http.createServer((_req, res) => { res.writeHead(404); res.end(); });
    server.on('upgrade', (req, socket, head) => this.upgrade(req, socket, head));
    await new Promise((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.config.port, this.config.host, resolve);
    });
    this.server = server;
  }

  upgrade(req, socket, head) {
    const reject = (code) => socket.end(`HTTP/1.1 ${code}\r\nConnection: close\r\n\r\n`);
    if (this.socket || req.url !== this.config.path || req.headers.upgrade?.toLowerCase() !== 'websocket') return reject('400 Bad Request');
    if (this.config.token) {
      const supplied = String(req.headers.authorization || '').replace(/^Bearer\s+/i, '');
      const a = Buffer.from(supplied); const b = Buffer.from(this.config.token);
      if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return reject('401 Unauthorized');
    }
    const key = req.headers['sec-websocket-key'];
    if (typeof key !== 'string') return reject('400 Bad Request');
    const accept = crypto.createHash('sha1').update(key + WS_GUID).digest('base64');
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    this.socket = socket;
    this.emit('open');
    let buffer = head || Buffer.alloc(0);
    socket.on('data', chunk => { buffer = Buffer.concat([buffer, chunk]); this.consume(socket, buffer, value => { buffer = value; }); });
    socket.on('error', error => this.emit('error', error));
    socket.on('close', () => this.closeSocket(socket));
  }

  consume(socket, initial, update) {
    let buffer = initial;
    while (buffer.length >= 2) {
      const first = buffer[0]; const second = buffer[1];
      const opcode = first & 15; const masked = Boolean(second & 128); let length = second & 127; let offset = 2;
      if (!masked) { socket.destroy(); return; }
      if (length === 126) { if (buffer.length < 4) break; length = buffer.readUInt16BE(2); offset = 4; }
      if (length === 127 || length > MAX_FRAME) { socket.destroy(); return; }
      if (buffer.length < offset + 4 + length) break;
      const mask = buffer.subarray(offset, offset + 4); const payload = Buffer.from(buffer.subarray(offset + 4, offset + 4 + length));
      for (let i = 0; i < payload.length; i++) payload[i] ^= mask[i & 3];
      buffer = buffer.subarray(offset + 4 + length);
      if (opcode === 8) { socket.end(wsFrame(8)); return; }
      if (opcode === 9) { socket.write(wsFrame(10, payload)); continue; }
      if (opcode !== 1) continue;
      try { this.receive(JSON.parse(payload.toString('utf8'))); } catch { this.emit('invalid', 'invalid_json'); }
    }
    update(buffer);
  }

  receive(message) {
    if (message && message.echo != null && this.pending.has(String(message.echo))) {
      const pending = this.pending.get(String(message.echo)); this.pending.delete(String(message.echo)); clearTimeout(pending.timer);
      if (message.retcode && message.retcode !== 0) pending.reject(new Error(`微信通道返回错误 ${message.retcode}`));
      else pending.resolve(message);
      return;
    }
    this.emit('event', message);
  }

  action(action, params = {}, timeoutMs = 10000) {
    if (!this.socket) return Promise.reject(new Error('微信通道尚未连接'));
    const echo = String(this.nextEcho++);
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(echo); reject(new Error('微信通道响应超时')); }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      try { this.socket.write(wsFrame(1, JSON.stringify({ action, params, echo }))); }
      catch (error) { clearTimeout(timer); this.pending.delete(echo); reject(error); }
    });
  }

  closeSocket(socket) {
    if (this.socket !== socket) return;
    this.socket = null;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('微信通道已断开')); }
    this.pending.clear();
    this.emit('close');
  }

  async stop() {
    const socket = this.socket;
    if (socket) socket.end(wsFrame(8));
    this.socket = null;
    for (const pending of this.pending.values()) { clearTimeout(pending.timer); pending.reject(new Error('微信通道已停止')); }
    this.pending.clear();
    if (this.server) await new Promise(resolve => this.server.close(() => resolve()));
    this.server = null;
  }
}

class WechatChannel extends EventEmitter {
  constructor({ daughter, config = {}, log = () => {} } = {}) {
    super();
    if (!daughter) throw new TypeError('微信通道需要 Daughter');
    this.daughter = daughter;
    this.config = config;
    this.log = log;
    this.status = 'stopped';
    this.lastError = '';
    this.seen = new Map();
    this.queues = new Map();
    this.socket = new ReverseWebSocket(config.server);
    this.socket.on('open', () => { this.status = 'connected'; this.lastError = ''; this.emit('status', this.info()); });
    this.socket.on('close', () => { this.status = 'waiting'; this.emit('status', this.info()); });
    this.socket.on('error', error => { this.lastError = translateHookError(error.message); this.log(`[wechat] ${this.lastError}`); this.status = 'error'; this.emit('status', this.info()); });
    this.socket.on('event', event => this.receive(event));
  }

  info() { return { platform: 'wechat', status: this.status, port: this.config.server?.port || 11229, connected: !!this.socket.socket, ...(this.lastError ? { lastError: this.lastError } : {}) }; }

  async start() { this.status = 'waiting'; await this.socket.start(); this.emit('status', this.info()); }
  async stop() { await this.socket.stop(); this.status = 'stopped'; this.emit('status', this.info()); }

  receive(event) {
    if (!event || event.post_type !== 'message') return;
    const kind = event.message_type === 'group' ? 'group' : event.message_type === 'private' ? 'private' : '';
    if (!kind || !event.message) return;
    const messageId = String(event.message_id || '');
    if (messageId && this.seen.has(messageId)) return;
    if (messageId) {
      this.seen.set(messageId, Date.now() + 120000);
      for (const [id, expires] of this.seen) if (expires <= Date.now()) this.seen.delete(id);
      while (this.seen.size > 1000) this.seen.delete(this.seen.keys().next().value);
    }
    const target = String(kind === 'group' ? event.group_id : event.user_id || event.sender?.user_id || '');
    const senderWxid = String(event.wechatagent?.senderWxid || '');
    const text = typeof event.message === 'string' ? event.message : Array.isArray(event.message)
      ? event.message.filter(x => x?.type === 'text').map(x => x.data?.text || '').join('') : '';
    if (!target || !text.trim()) return;
    const allowed = (this.config.whitelist?.[kind === 'group' ? 'groups' : 'private'] || []).map(String);
    if (!allowed.includes(target) && !allowed.includes(senderWxid)) return;
    const owner = kind === 'private' && [target, senderWxid].includes(String(this.config.ownerWxid || ''));
    if (!owner) { this.daughter.receiveExternal({ text, who: String(event.sender?.nickname || senderWxid || target), platform: 'wechat' }); return; }
    const queueKey = `${kind}:${target}`;
    const previous = this.queues.get(queueKey) || Promise.resolve();
    const current = previous.then(async () => {
      const result = await this.daughter.replyFrom({ text, channel: 'wechat' });
      await this.send(kind, target, result.text);
    }).catch(error => this.log(`[wechat] 回复失败：${error.message}`));
    const tracked = current.finally(() => { if (this.queues.get(queueKey) === tracked) this.queues.delete(queueKey); });
    this.queues.set(queueKey, tracked);
  }

  async send(kind, target, text) {
    return this.socket.action(kind === 'group' ? 'send_group_msg' : 'send_private_msg', {
      [kind === 'group' ? 'group_id' : 'user_id']: Number(target), message: [{ type: 'text', data: { text: String(text).slice(0, 4000) } }],
    });
  }

  async sendOwner(text) {
    const owner = String(this.config.ownerWxid || '');
    if (!owner) throw new Error('微信未配置主人 wxid');
    return this.send('private', onebotId(owner), text);
  }
}

module.exports = { ReverseWebSocket, WechatChannel, onebotId, translateHookError, HOOK_ERRORS };
