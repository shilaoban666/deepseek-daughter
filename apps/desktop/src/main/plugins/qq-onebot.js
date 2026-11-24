// QQ 插件：OneBot v11 正向 WebSocket 客户端。
//
// 大肥鱼不内置任何 QQ 客户端。用户在本机运行一个 OneBot v11 实现（推荐 LuckyLilliaBot；已经装好的 NapCat、SnowLuma 也行），
// 用小号登录，打开“正向 WebSocket”。这里主动连过去：事件和 API 调用走同一条连接（API 调用带 echo，响应按 echo 配对）。
//
// 规矩：
// - 只连本机地址（registry.validate 已经限制）。令牌放在 access_token 查询参数里（OneBot v11 标准做法）。
// - 主人私聊 → 交给她的生命核心（replyFrom），回复发回去。
// - 白名单里的群：默认只有被 @ 才回；回复前面 @ 一下说话的人。群里别人说的话先过免疫系统（receiveExternal），再让她回。
// - 陌生人私聊、不在白名单的群：只进外部消息和免疫记录，不回复。
// - 同一个会话里的消息排队处理，她一句一句回；同一条消息重复推送只处理一次。
// - 断线后按 2、4、8……最长 30 秒重连。

const { EventEmitter } = require('events');

const MAX_TEXT = 4000;

/** OneBot 消息（字符串或消息段数组）→ { text, atIds } */
function parseMessage(message) {
  if (typeof message === 'string') {
    const atIds = [...message.matchAll(/\[CQ:at,qq=(\d+|all)[^\]]*\]/g)].map((m) => m[1]);
    const text = message.replace(/\[CQ:[^\]]*\]/g, '').replace(/&#91;/g, '[').replace(/&#93;/g, ']').replace(/&amp;/g, '&');
    return { text: text.trim(), atIds };
  }
  if (!Array.isArray(message)) return { text: '', atIds: [] };
  const atIds = [];
  let text = '';
  for (const seg of message) {
    if (seg?.type === 'text') text += String(seg.data?.text ?? '');
    else if (seg?.type === 'at') atIds.push(String(seg.data?.qq ?? ''));
  }
  return { text: text.trim(), atIds };
}

class QQOneBot extends EventEmitter {
  /**
   * @param {object} deps
   * @param {{replyFrom:Function, receiveExternal:Function}} deps.daughter
   * @param {{wsUrl:string, token?:string, ownerQQ:string, groups?:string[], atOnly?:boolean}} deps.config
   * @param {typeof WebSocket} [deps.WebSocketImpl]
   */
  constructor({ daughter, config, log = () => {}, WebSocketImpl = globalThis.WebSocket, timers = { setTimeout, clearTimeout }, now = Date.now } = {}) {
    super();
    if (!daughter) throw new TypeError('QQ 插件需要 Daughter');
    if (!WebSocketImpl) throw new Error('当前运行环境没有 WebSocket');
    this.daughter = daughter;
    this.config = { groups: [], atOnly: true, ...config };
    this.log = log;
    this.WS = WebSocketImpl;
    this.timers = timers;
    this.now = now;
    this.ws = null;
    this.state = 'stopped'; // stopped | connecting | online | waiting | error
    this.self = null; // { user_id, nickname }
    this.lastError = null;
    this.lastMessageAt = null;
    this.counts = { received: 0, replied: 0, ignored: 0 };
    this.pending = new Map();
    this.nextEcho = 1;
    this.seen = new Map();
    this.queues = new Map();
    this.retry = null;
    this.failures = 0;
    this.stopping = false;
    this.recent = []; // 最近的日志行（不含消息内容）
  }

  info() {
    return {
      platform: 'qq',
      state: this.state,
      self: this.self,
      lastError: this.lastError,
      lastMessageAt: this.lastMessageAt,
      counts: { ...this.counts },
      log: this.recent.slice(-20),
    };
  }

  note(line) {
    const t = new Date(this.now());
    const hh = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    this.recent.push(`${hh} ${line}`);
    if (this.recent.length > 50) this.recent.shift();
  }

  setState(state, error = null) {
    this.state = state;
    if (error) this.lastError = error;
    this.emit('status', this.info());
  }

  url() {
    const u = new URL(this.config.wsUrl);
    if (this.config.token) u.searchParams.set('access_token', this.config.token);
    return u.toString();
  }

  start() {
    this.stopping = false;
    this.connect();
  }

  connect() {
    if (this.stopping) return;
    this.setState('connecting');
    let ws;
    try {
      ws = new this.WS(this.url());
    } catch (err) {
      return this.scheduleRetry(err.message);
    }
    this.ws = ws;
    ws.addEventListener('open', () => {
      if (this.ws !== ws) return;
      this.failures = 0;
      this.note(`已连上 OneBot（${new URL(this.config.wsUrl).host}）`);
      this.setState('online');
      this.lastError = null;
      this.action('get_login_info')
        .then((r) => {
          this.self = { user_id: String(r.data?.user_id ?? ''), nickname: String(r.data?.nickname ?? '') };
          this.note(`登录的 QQ：${this.self.user_id}`);
          this.emit('status', this.info());
        })
        .catch((err) => this.note(`读不到登录信息：${err.message}`));
    });
    ws.addEventListener('message', (ev) => {
      if (this.ws !== ws) return;
      let msg;
      try {
        msg = JSON.parse(typeof ev.data === 'string' ? ev.data : Buffer.from(ev.data).toString('utf8'));
      } catch {
        return;
      }
      this.handle(msg);
    });
    const closed = (reason) => {
      if (this.ws !== ws) return;
      this.ws = null;
      for (const p of this.pending.values()) {
        this.timers.clearTimeout(p.timer);
        p.reject(new Error('QQ 连接断开了'));
      }
      this.pending.clear();
      if (this.stopping) return this.setState('stopped');
      this.scheduleRetry(reason);
    };
    ws.addEventListener('close', (ev) => closed(ev.code === 1006 || !ev.code ? '连不上 OneBot：它没开，或者地址、端口不对' : `连接被关闭（${ev.code}${ev.reason ? ` ${ev.reason}` : ''}）`));
    ws.addEventListener('error', () => {
      /* close 事件会跟着来，在那里处理 */
    });
  }

  scheduleRetry(reason) {
    this.failures += 1;
    const delay = Math.min(30000, 2000 * 2 ** Math.max(0, this.failures - 1));
    this.note(`${reason}，${Math.round(delay / 1000)} 秒后重连`);
    this.setState('waiting', reason);
    this.timers.clearTimeout(this.retry);
    this.retry = this.timers.setTimeout(() => {
      this.retry = null;
      this.connect();
    }, delay);
  }

  async stop() {
    this.stopping = true;
    this.timers.clearTimeout(this.retry);
    this.retry = null;
    const ws = this.ws;
    this.ws = null;
    for (const p of this.pending.values()) {
      this.timers.clearTimeout(p.timer);
      p.reject(new Error('QQ 插件已停止'));
    }
    this.pending.clear();
    try {
      ws?.close();
    } catch {
      /* 已经关了 */
    }
    this.setState('stopped');
  }

  action(action, params = {}, timeoutMs = 10000) {
    const ws = this.ws;
    if (!ws || ws.readyState !== 1) return Promise.reject(new Error('QQ 还没连上'));
    const echo = `dfy-${this.nextEcho++}`;
    return new Promise((resolve, reject) => {
      const timer = this.timers.setTimeout(() => {
        this.pending.delete(echo);
        reject(new Error(`OneBot 没有响应 ${action}`));
      }, timeoutMs);
      this.pending.set(echo, { resolve, reject, timer });
      ws.send(JSON.stringify({ action, params, echo }));
    });
  }

  handle(msg) {
    if (msg && msg.echo != null && this.pending.has(String(msg.echo))) {
      const p = this.pending.get(String(msg.echo));
      this.pending.delete(String(msg.echo));
      this.timers.clearTimeout(p.timer);
      if (msg.status === 'failed' || (msg.retcode != null && msg.retcode !== 0)) p.reject(new Error(msg.wording || msg.message || `OneBot 返回错误 ${msg.retcode}`));
      else p.resolve(msg);
      return;
    }
    if (msg?.post_type === 'meta_event' && msg.meta_event_type === 'lifecycle' && msg.self_id && !this.self) {
      this.self = { user_id: String(msg.self_id), nickname: '' };
      this.emit('status', this.info());
    }
    if (msg?.post_type === 'message' || msg?.post_type === 'message_sent') this.onMessage(msg);
  }

  /** 同一条消息只处理一次（OneBot 实现重连后可能重推） */
  firstTime(id) {
    if (!id) return true;
    const t = this.now();
    for (const [k, exp] of this.seen) if (exp <= t) this.seen.delete(k);
    if (this.seen.has(id)) return false;
    this.seen.set(id, t + 120000);
    while (this.seen.size > 1000) this.seen.delete(this.seen.keys().next().value);
    return true;
  }

  onMessage(ev) {
    if (ev.post_type === 'message_sent') return; // 自己发出去的
    const kind = ev.message_type === 'group' ? 'group' : ev.message_type === 'private' ? 'private' : '';
    if (!kind) return;
    if (!this.firstTime(ev.message_id != null ? `${kind}:${ev.message_id}` : '')) return;
    const from = String(ev.user_id ?? ev.sender?.user_id ?? '');
    const selfId = String(ev.self_id ?? this.self?.user_id ?? '');
    if (from && from === selfId) return;
    const { text, atIds } = parseMessage(ev.message ?? ev.raw_message);
    if (!text) return;
    this.counts.received += 1;
    this.lastMessageAt = this.now();
    const who = String(ev.sender?.card || ev.sender?.nickname || from || '陌生人');
    const owner = from && from === String(this.config.ownerQQ || '');

    if (kind === 'private') {
      if (!owner) {
        this.counts.ignored += 1;
        this.note(`陌生人私聊（${mask(from)}），只记下不回`);
        this.daughter.receiveExternal({ text: text.slice(0, MAX_TEXT), who, platform: 'qq' });
        return this.emit('status', this.info());
      }
      this.note('收到你的私聊');
      return this.enqueue(`private:${from}`, async () => {
        const r = await this.daughter.replyFrom({ text: text.slice(0, MAX_TEXT), channel: 'qq' });
        await this.sendPrivate(from, r.text);
      });
    }

    const groupId = String(ev.group_id ?? '');
    const allowed = (this.config.groups || []).map(String).includes(groupId);
    const atMe = !!selfId && atIds.includes(selfId);
    if (!allowed || (this.config.atOnly && !atMe)) {
      this.counts.ignored += 1;
      return;
    }
    this.note(`群 ${mask(groupId)} 里${owner ? '你' : '有人'}叫她`);
    if (!owner) {
      // 群里的别人：先过免疫系统，被拦下就用免疫的安全回复，不进大脑
      const scan = this.daughter.receiveExternal({ text: text.slice(0, MAX_TEXT), who, platform: 'qq' });
      if (scan?.blocked) return this.enqueue(`group:${groupId}`, () => this.sendGroup(groupId, scan.reply || '这个我不做哦。', from));
    }
    return this.enqueue(`group:${groupId}`, async () => {
      const prompt = owner ? text : `（QQ 群里的${who}对你说）${text}`;
      const r = await this.daughter.replyFrom({ text: prompt.slice(0, MAX_TEXT), channel: 'qq' });
      await this.sendGroup(groupId, r.text, owner ? null : from);
    });
  }

  enqueue(key, job) {
    const prev = this.queues.get(key) || Promise.resolve();
    const cur = prev
      .then(job)
      .then(() => {
        this.counts.replied += 1;
        this.note('已回复');
        this.emit('status', this.info());
      })
      .catch((err) => {
        this.note(`回复失败：${err.message}`);
        this.log('warn', `[qq] 回复失败：${err.message}`);
        this.emit('status', this.info());
      });
    const tracked = cur.finally(() => {
      if (this.queues.get(key) === tracked) this.queues.delete(key);
    });
    this.queues.set(key, tracked);
    return tracked;
  }

  sendPrivate(userId, text) {
    return this.action('send_private_msg', { user_id: Number(userId), message: [{ type: 'text', data: { text: String(text).slice(0, MAX_TEXT) } }] });
  }

  sendGroup(groupId, text, atUser = null) {
    const message = [...(atUser ? [{ type: 'at', data: { qq: String(atUser) } }, { type: 'text', data: { text: ' ' } }] : []), { type: 'text', data: { text: String(text).slice(0, MAX_TEXT) } }];
    return this.action('send_group_msg', { group_id: Number(groupId), message });
  }

  /** 她主动找主人 */
  async sendOwner(text) {
    if (!this.config.ownerQQ) throw new Error('还没填你的 QQ 号');
    await this.sendPrivate(this.config.ownerQQ, text);
    this.note('主动找了你');
  }
}

/** 日志里的号码只留首尾 */
function mask(id) {
  const s = String(id || '');
  return s.length <= 4 ? s : `${s.slice(0, 2)}***${s.slice(-2)}`;
}

module.exports = { QQOneBot, parseMessage, mask };
