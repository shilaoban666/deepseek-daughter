// QQ 插件：OneBot 11 客户端，四种网络方式都支持（见 onebot-transports.js）。
//
// 大肥鱼不内置任何 QQ 客户端。用户在本机运行一个 OneBot 11 协议端（SnowLuma、NapCat、LuckyLilliaBot、Lagrange……），
// 用小号登录；这里按用户选的方式连过去（或者等它连过来）。
//
// 谁说的话怎么处理：
// - 黑名单里的群和 QQ：直接丢掉，连记都不记。
// - 管理员（主人）私聊 → 交给她的生命核心（replyFrom），回复发回去。
// - 白名单里的其他 QQ 私聊、白名单群里叫她（默认要 @）：先过免疫系统（receiveExternal），拦下就回一句安全的话（可关），
//   没拦下就让她回；群里的回复会 @ 说话的人。
// - 陌生人私聊、不在白名单的群：只进外部消息和免疫记录，不回复。
// - “只听不回”打开时：谁都不回，只记下。
// - 同一个会话里的消息排队，她一句一句回；同一条消息重复推送只处理一次。

const { EventEmitter } = require('events');
const { createTransport } = require('./onebot-transports');

const MAX_TEXT = 4000;
const LOG_MAX = 100;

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

/** 日志里的号码只留首尾 */
function mask(id) {
  const s = String(id || '');
  return s.length <= 4 ? s : `${s.slice(0, 2)}***${s.slice(-2)}`;
}

class QQOneBot extends EventEmitter {
  /**
   * @param {object} deps
   * @param {{replyFrom:Function, receiveExternal:Function}} deps.daughter
   * @param {object} deps.config  registry 里 QQ 的设置 + token
   * @param {object} [deps.transport]  测试用：直接给一个传输层
   */
  constructor({ daughter, config, log = () => {}, transport = null, WebSocketImpl, fetchImpl, timers = { setTimeout, clearTimeout, setInterval, clearInterval }, now = Date.now } = {}) {
    super();
    if (!daughter) throw new TypeError('QQ 插件需要 Daughter');
    this.daughter = daughter;
    this.config = { transport: 'ws-forward', groups: [], friends: [], denyGroups: [], denyUsers: [], atOnly: true, blockNotice: true, listenOnly: false, ...config };
    this.log = log;
    this.timers = timers;
    this.now = now;
    this.transport = transport || createTransport(this.config, { WebSocketImpl, fetchImpl, timers });
    this.state = 'stopped'; // stopped | connecting | online | waiting | error
    this.self = null; // { user_id, nickname }
    this.impl = null; // 协议端 { name, version }
    this.lastError = null;
    this.lastMessageAt = null;
    this.lastEventAt = null;
    this.counts = { received: 0, replied: 0, ignored: 0, blocked: 0 };
    this.seen = new Map();
    this.queues = new Map();
    this.recent = []; // 活动日志 {at, kind, where, text}，只记做了什么，不记聊天内容
    this.transport.on('status', (s) => this.onTransport(s));
    this.transport.on('event', (m) => this.handle(m));
  }

  info() {
    return {
      platform: 'qq',
      state: this.state,
      transport: this.config.transport,
      endpoint: this.transport.describe?.() || '',
      self: this.self,
      impl: this.impl,
      lastError: this.lastError,
      lastMessageAt: this.lastMessageAt,
      lastEventAt: this.lastEventAt,
      listenOnly: !!this.config.listenOnly,
      counts: { ...this.counts },
      activity: this.recent.slice(-LOG_MAX),
      log: this.recent.slice(-20).map((e) => `${clock(e.at)} ${e.where ? `${e.where} ` : ''}${e.text}`),
    };
  }

  note(text, { kind = 'info', where = '' } = {}) {
    this.recent.push({ at: this.now(), kind, where, text });
    if (this.recent.length > LOG_MAX) this.recent.shift();
  }

  setState(state, error) {
    this.state = state;
    if (error !== undefined) this.lastError = error;
    this.emit('status', this.info());
  }

  onTransport({ state, error, note }) {
    if (state === 'online') {
      this.lastError = null;
      this.note(`已连上协议端（${this.transport.describe?.() || ''}）`, { kind: 'conn' });
      this.setState('online');
      this.learnSelf();
      return;
    }
    if (error) this.note(error, { kind: state === 'error' ? 'error' : 'conn' });
    else if (note) this.note(note, { kind: 'conn' });
    this.setState(state, error ?? null);
  }

  /** 连上以后问一下：登录的是哪个号、协议端是什么 */
  learnSelf() {
    this.transport
      .action('get_login_info')
      .then((r) => {
        this.self = { user_id: String(r.data?.user_id ?? ''), nickname: String(r.data?.nickname ?? '') };
        this.note(`登录的 QQ：${this.self.nickname || ''}（${this.self.user_id}）`, { kind: 'conn' });
        this.emit('status', this.info());
      })
      .catch((err) => this.note(`读不到登录信息：${err.message}`, { kind: 'error' }));
    this.transport
      .action('get_version_info')
      .then((r) => {
        this.impl = { name: String(r.data?.app_name || ''), version: String(r.data?.app_version || '') };
        this.emit('status', this.info());
      })
      .catch(() => {});
  }

  async start() {
    this.setState('connecting', null);
    await this.transport.start();
  }

  async stop() {
    await this.transport.stop();
    this.setState('stopped');
  }

  action(name, params, timeoutMs) {
    return this.transport.action(name, params, timeoutMs);
  }

  handle(msg) {
    this.lastEventAt = this.now();
    if (msg?.post_type === 'meta_event') {
      if (msg.self_id && !this.self) {
        this.self = { user_id: String(msg.self_id), nickname: '' };
        this.emit('status', this.info());
      }
      return;
    }
    if (msg?.post_type === 'message') this.onMessage(msg);
  }

  /** 同一条消息只处理一次（协议端重连后可能重推） */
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
    const kind = ev.message_type === 'group' ? 'group' : ev.message_type === 'private' ? 'private' : '';
    if (!kind) return;
    if (!this.firstTime(ev.message_id != null ? `${kind}:${ev.message_id}` : '')) return;
    const from = String(ev.user_id ?? ev.sender?.user_id ?? '');
    const selfId = String(ev.self_id ?? this.self?.user_id ?? '');
    if (from && from === selfId) return;
    const groupId = String(ev.group_id ?? '');
    const has = (list, id) => (list || []).map(String).includes(id);
    if (has(this.config.denyUsers, from) || (kind === 'group' && has(this.config.denyGroups, groupId))) return;
    const { text, atIds } = parseMessage(ev.message ?? ev.raw_message);
    if (!text) return;
    this.counts.received += 1;
    this.lastMessageAt = this.now();
    const who = String(ev.sender?.card || ev.sender?.nickname || from || '陌生人');
    const owner = !!from && from === String(this.config.ownerQQ || '');
    const where = kind === 'group' ? `群 ${groupId}` : `私聊 ${owner ? '你' : mask(from)}`;
    const ignore = (why) => {
      this.counts.ignored += 1;
      this.note(why, { kind: 'ignored', where });
      this.emit('status', this.info());
    };

    if (kind === 'private' && !owner && !has(this.config.friends, from)) {
      this.daughter.receiveExternal({ text: text.slice(0, MAX_TEXT), who, platform: 'qq' });
      return ignore('陌生人私聊，只记下不回');
    }
    if (kind === 'group') {
      if (!has(this.config.groups, groupId)) return void (this.counts.ignored += 1);
      const atMe = !!selfId && atIds.includes(selfId);
      if (this.config.atOnly && !atMe) return void (this.counts.ignored += 1);
    }
    if (this.config.listenOnly) {
      if (!owner) this.daughter.receiveExternal({ text: text.slice(0, MAX_TEXT), who, platform: 'qq' });
      return ignore('只听不回：记下了，没有回');
    }
    const key = kind === 'group' ? `group:${groupId}` : `private:${from}`;
    if (owner && kind === 'private') {
      this.note('收到你的私聊', { kind: 'in', where });
      return this.enqueue(key, where, async () => {
        const r = await this.daughter.replyFrom({ text: text.slice(0, MAX_TEXT), channel: 'qq' });
        await this.sendPrivate(from, r.text);
      });
    }
    // 别人（白名单好友、群友）：先过免疫系统
    this.note(kind === 'group' ? `${owner ? '你' : '有人'}叫她` : '白名单好友私聊', { kind: 'in', where });
    if (!owner) {
      const scan = this.daughter.receiveExternal({ text: text.slice(0, MAX_TEXT), who, platform: 'qq' });
      if (scan?.blocked) {
        this.counts.blocked += 1;
        this.note('免疫系统拦下了一句不怀好意的话', { kind: 'blocked', where });
        if (!this.config.blockNotice) return this.emit('status', this.info());
        const reply = scan.reply || '这个我不做哦。';
        return this.enqueue(key, where, () => (kind === 'group' ? this.sendGroup(groupId, reply, from) : this.sendPrivate(from, reply)));
      }
    }
    return this.enqueue(key, where, async () => {
      const prompt = owner ? text : kind === 'group' ? `（QQ 群里的${who}对你说）${text}` : `（QQ 上的${who}私聊你）${text}`;
      const r = await this.daughter.replyFrom({ text: prompt.slice(0, MAX_TEXT), channel: 'qq' });
      if (kind === 'group') await this.sendGroup(groupId, r.text, owner ? null : from);
      else await this.sendPrivate(from, r.text);
    });
  }

  enqueue(key, where, job) {
    const prev = this.queues.get(key) || Promise.resolve();
    const cur = prev
      .then(job)
      .then(() => {
        this.counts.replied += 1;
        this.note('已回复', { kind: 'out', where });
        this.emit('status', this.info());
      })
      .catch((err) => {
        this.note(`回复失败：${err.message}`, { kind: 'error', where });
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
    if (this.config.listenOnly) throw new Error('现在是只听不回');
    await this.sendPrivate(this.config.ownerQQ, text);
    this.note('主动找了你', { kind: 'out', where: '私聊 你' });
    this.emit('status', this.info());
  }

  /** 测试发送：目标必须是你自己、白名单好友或白名单群 */
  async testSend({ kind, target, text } = {}) {
    const t = String(target || '').trim();
    const msg = String(text || '').trim() || '（大肥鱼的测试消息）';
    if (kind === 'group') {
      if (!(this.config.groups || []).map(String).includes(t)) throw new Error('这个群不在白名单里');
      await this.sendGroup(t, msg);
    } else {
      if (t !== String(this.config.ownerQQ) && !(this.config.friends || []).map(String).includes(t)) throw new Error('这个 QQ 不是你，也不在白名单里');
      await this.sendPrivate(t, msg);
    }
    this.note('测试消息发出去了', { kind: 'out', where: kind === 'group' ? `群 ${t}` : `私聊 ${mask(t)}` });
    this.emit('status', this.info());
  }
}

function clock(at) {
  const t = new Date(at);
  return [t.getHours(), t.getMinutes(), t.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':');
}

module.exports = { QQOneBot, parseMessage, mask };
