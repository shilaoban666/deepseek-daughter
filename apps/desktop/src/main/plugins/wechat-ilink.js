// 微信插件：腾讯 iLink 机器人接口（微信“ClawBot”通道），扫码登录。
//
// 协议参照 xcisxc29/dsh-wechat（MIT，Copyright (c) 2026 dsh-wechat contributors）重新实现，没有复制它的代码。
// 不需要装微信客户端、不注入、不 Hook；大肥鱼主动去连腾讯的服务器（长轮询），本机不开端口。
//
// 流程：
//   扫码：POST /ilink/bot/get_bot_qrcode?bot_type=3 → 把 qrcode_img_content（一个链接）画成二维码
//        → 每秒 GET /ilink/bot/get_qrcode_status?qrcode=… → confirmed 时拿到 bot_token、baseurl、ilink_user_id（扫码的人）
//   收消息：POST {baseurl}/ilink/bot/getupdates（带上次的 get_updates_buf 游标，服务器最多挂 35 秒）
//   回消息：POST {baseurl}/ilink/bot/sendmessage（带收到那条消息的 context_token）
//
// 规矩：
// - bot_token 只存在系统加密里（secrets），界面拿不到。游标、扫码人 ID 这些不敏感的状态存在插件自己的数据文件里。
// - 只有扫码的那个微信（ilink_user_id）是主人；别人发来的只进外部消息和免疫记录，不回复。
// - errcode -14：令牌失效，停下来等用户重新扫码。
// - 19 位的消息 ID 按字符串解析，不让 JSON 把它舍入。

const { EventEmitter } = require('events');
const crypto = require('crypto');

const BASE_URL = 'https://ilinkai.weixin.qq.com';
const CHANNEL_VERSION = '2.4.10';
const BOT_AGENT = 'dafeiyu/1.0';
const STALE = -14;
const MAX_TEXT = 4000;

/** "2.4.10" → 0x00020410 的十进制：(2<<16)|(4<<8)|10 = 132106 */
function clientVersion(v = CHANNEL_VERSION) {
  const [a, b, c] = v.split('.').map(Number);
  return String(((a << 16) | (b << 8) | c) >>> 0);
}

/** 每个请求一个随机 uint32，十进制文本再 base64 */
function randomUin() {
  return Buffer.from(String(crypto.randomBytes(4).readUInt32BE(0)), 'utf8').toString('base64');
}

/** 大数字的消息 ID 先加引号再解析 */
function parseWire(text) {
  return JSON.parse(String(text).replace(/"(message_id|msg_id|svr_id)"\s*:\s*(-?\d{10,})/g, '"$1":"$2"'));
}

/** 一条入站消息里的文字（文字消息，或者语音的转写） */
function textOfMessage(m) {
  return (m.item_list || [])
    .map((it) => (it?.type === 1 ? it.text_item?.text : it?.type === 3 ? it.voice_item?.text : '') || '')
    .join('')
    .trim();
}

class WechatILink extends EventEmitter {
  /**
   * @param {object} deps
   * @param {{replyFrom:Function, receiveExternal:Function}} deps.daughter
   * @param {{read:()=>object, write:(s:object)=>void}} deps.state  插件数据（游标、扫码人、baseUrl）
   * @param {{get:()=>Promise<string>, set:(v:string)=>Promise<void>}} deps.token  bot_token（加密保存）
   * @param {(text:string)=>string} deps.renderQr  把链接画成二维码（SVG 字符串）
   */
  constructor({ daughter, state, token, renderQr, log = () => {}, fetchImpl = globalThis.fetch, baseUrl = BASE_URL, now = Date.now, sleep = (ms) => new Promise((r) => setTimeout(r, ms)) } = {}) {
    super();
    if (!daughter) throw new TypeError('微信插件需要 Daughter');
    this.daughter = daughter;
    this.store = state;
    this.token = token;
    this.renderQr = renderQr;
    this.log = log;
    this.fetch = fetchImpl;
    this.fixedBase = baseUrl;
    this.now = now;
    this.sleep = sleep;
    this.state = 'stopped'; // stopped | logged-out | qr | scanned | online | waiting | stale
    this.qr = null; // { svg, url, expiresAt }
    this.lastError = null;
    this.lastMessageAt = null;
    this.counts = { received: 0, replied: 0, ignored: 0 };
    this.recent = [];
    this.loginRun = 0; // 每次扫码换一个编号，取消就是让编号变掉
    this.pollRun = 0;
    this.poll = null;
    this.queue = Promise.resolve();
    this.seen = new Set();
  }

  // ---------- 状态 ----------
  data() {
    return { baseUrl: this.fixedBase, cursor: '', userId: '', botId: '', contextToken: '', boundAt: null, ...(this.store.read() || {}) };
  }
  save(patch) {
    this.store.write({ ...this.data(), ...patch });
  }

  info() {
    const d = this.data();
    return {
      platform: 'wechat',
      state: this.state,
      bound: !!d.userId,
      boundAt: d.boundAt,
      qr: this.state === 'qr' || this.state === 'scanned' ? this.qr : null,
      lastError: this.lastError,
      lastMessageAt: this.lastMessageAt,
      counts: { ...this.counts },
      log: this.recent.slice(-20),
    };
  }

  note(line) {
    const t = new Date(this.now());
    this.recent.push(`${[t.getHours(), t.getMinutes(), t.getSeconds()].map((n) => String(n).padStart(2, '0')).join(':')} ${line}`);
    if (this.recent.length > 50) this.recent.shift();
  }

  setState(state, error) {
    this.state = state;
    if (error !== undefined) this.lastError = error;
    this.emit('status', this.info());
  }

  // ---------- HTTP ----------
  async request(base, path, { method = 'POST', body, auth = true, timeoutMs = 15000 } = {}) {
    const headers = { 'Content-Type': 'application/json', 'iLink-App-Id': 'bot', 'iLink-App-ClientVersion': clientVersion(), 'X-WECHAT-UIN': randomUin() };
    if (auth) {
      const tok = await this.token.get();
      if (!tok) throw Object.assign(new Error('还没扫码登录'), { code: 'no-token' });
      headers.AuthorizationType = 'ilink_bot_token';
      headers.Authorization = `Bearer ${tok}`;
    }
    const ctl = new AbortController();
    const timer = setTimeout(() => ctl.abort(), timeoutMs);
    try {
      const res = await this.fetch(`${base}${path}`, { method, headers, body: body == null ? undefined : JSON.stringify(body), signal: ctl.signal });
      const text = await res.text();
      if (!res.ok) throw new Error(`微信服务返回 HTTP ${res.status}`);
      return text ? parseWire(text) : {};
    } finally {
      clearTimeout(timer);
    }
  }

  baseInfo() {
    return { channel_version: CHANNEL_VERSION, bot_agent: BOT_AGENT };
  }

  // ---------- 扫码登录 ----------
  async newQr(base) {
    const r = await this.request(base, '/ilink/bot/get_bot_qrcode?bot_type=3', { body: { local_token_list: [] }, auth: false, timeoutMs: 20000 });
    if (!r.qrcode || !r.qrcode_img_content) throw new Error('微信服务没有给二维码');
    this.qr = { svg: this.renderQr(r.qrcode_img_content), url: r.qrcode_img_content, at: this.now() };
    return r.qrcode;
  }

  /** 开始扫码。返回时二维码已经在 info().qr 里；之后的结果通过 status 事件通知 */
  async login() {
    const run = ++this.loginRun;
    this.stopPolling();
    let base = this.fixedBase;
    let handle = await this.newQr(base);
    this.note('请用微信扫码');
    this.setState('qr', null);
    (async () => {
      let refresh = 0;
      const deadline = this.now() + 5 * 60000;
      while (run === this.loginRun && this.now() < deadline) {
        let s;
        try {
          s = await this.request(base, `/ilink/bot/get_qrcode_status?qrcode=${encodeURIComponent(handle)}`, { method: 'GET', auth: false, timeoutMs: 35000 });
        } catch (err) {
          if (run !== this.loginRun) return;
          if (err.name !== 'AbortError') this.note(`查询扫码状态失败：${err.message}`);
          await this.sleep(1500);
          continue;
        }
        if (run !== this.loginRun) return;
        const st = s.status;
        if (st === 'scaned') {
          if (this.state !== 'scanned') {
            this.note('已扫码，请在手机上确认');
            this.setState('scanned');
          }
        } else if (st === 'scaned_but_redirect' && s.redirect_host) {
          base = `https://${s.redirect_host}`;
        } else if (st === 'expired') {
          if (++refresh > 3) return this.loginFailed('二维码过期太多次了，重新点“扫码登录”');
          handle = await this.newQr(base).catch(() => null);
          if (!handle) return this.loginFailed('拿不到新的二维码');
          this.note('二维码过期，换了一张');
          this.setState('qr');
        } else if (st === 'confirmed') {
          if (!s.bot_token || !s.ilink_bot_id) return this.loginFailed('微信确认了，但没有给登录凭证');
          await this.token.set(s.bot_token);
          this.save({ baseUrl: s.baseurl || base, userId: String(s.ilink_user_id || ''), botId: String(s.ilink_bot_id), cursor: '', contextToken: '', boundAt: this.now() });
          this.qr = null;
          this.note('扫码成功');
          return this.startPolling();
        } else if (st === 'binded_redirect') {
          return this.loginFailed('这个微信已经绑定过别的机器人了，先在手机上解除再扫');
        } else if (st === 'need_verifycode' || st === 'verify_code_blocked') {
          return this.loginFailed('微信要求输入验证码，大肥鱼暂时不支持，稍后再试');
        } else if (st && st !== 'wait') {
          return this.loginFailed(`没见过的扫码状态：${st}`);
        }
        await this.sleep(1000);
      }
      if (run === this.loginRun) this.loginFailed('扫码超时了，重新点“扫码登录”');
    })().catch((err) => run === this.loginRun && this.loginFailed(err.message));
    return this.info();
  }

  loginFailed(msg) {
    this.qr = null;
    this.note(msg);
    this.setState(this.data().userId ? 'stale' : 'logged-out', msg);
  }

  cancelLogin() {
    this.loginRun++;
    this.qr = null;
    this.setState(this.data().userId ? this.state : 'logged-out');
  }

  async logout() {
    this.loginRun++;
    this.stopPolling();
    await this.token.set('');
    this.store.write({});
    this.qr = null;
    this.note('已退出登录');
    this.setState('logged-out', null);
  }

  // ---------- 运行 ----------
  async start() {
    const tok = await this.token.get();
    if (!tok || !this.data().userId) return this.setState('logged-out');
    this.startPolling();
  }

  async stop() {
    this.loginRun++;
    this.stopPolling();
    this.qr = null;
    this.setState('stopped');
  }

  stopPolling() {
    this.pollRun++;
  }

  startPolling() {
    const run = ++this.pollRun;
    this.setState('online', null);
    this.poll = (async () => {
      let failures = 0;
      let holdMs = 35000;
      while (run === this.pollRun) {
        const d = this.data();
        let r;
        try {
          r = await this.request(d.baseUrl, '/ilink/bot/getupdates', { body: { get_updates_buf: d.cursor || '', base_info: this.baseInfo() }, timeoutMs: holdMs + 5000 });
        } catch (err) {
          if (run !== this.pollRun) return;
          if (err.name === 'AbortError') continue; // 长轮询正常超时
          failures += 1;
          this.note(`收消息失败：${err.message}`);
          if (this.state !== 'waiting') this.setState('waiting', err.message);
          await this.sleep(failures >= 3 ? 30000 : 2000);
          continue;
        }
        if (run !== this.pollRun) return;
        const code = r.errcode ?? r.ret ?? 0;
        if (code === STALE) {
          this.note('登录凭证失效了，需要重新扫码');
          this.stopPolling();
          return this.setState('stale', '登录凭证失效了，需要重新扫码');
        }
        if (code) {
          failures += 1;
          this.note(`微信服务返回错误 ${code}${r.errmsg ? ` ${r.errmsg}` : ''}`);
          await this.sleep(failures >= 3 ? 30000 : 2000);
          continue;
        }
        failures = 0;
        if (this.state !== 'online') this.setState('online', null);
        if (r.longpolling_timeout_ms > 0) holdMs = Math.min(120000, r.longpolling_timeout_ms);
        // 先存游标再处理，处理中途崩了也不会重复收
        if (typeof r.get_updates_buf === 'string') this.save({ cursor: r.get_updates_buf });
        for (const m of r.msgs || []) this.onMessage(m);
      }
    })();
  }

  onMessage(m) {
    if (!m || m.message_type === 2) return; // 机器人自己发的
    if (m.message_state === 1) return; // 还没发完
    const id = String(m.message_id || '');
    if (id) {
      if (this.seen.has(id)) return;
      this.seen.add(id);
      if (this.seen.size > 1000) this.seen.delete(this.seen.values().next().value);
    }
    const text = textOfMessage(m);
    if (!text) return;
    const from = String(m.from_user_id || '');
    const d = this.data();
    this.counts.received += 1;
    this.lastMessageAt = this.now();
    if (!d.userId || from !== d.userId || m.group_id) {
      this.counts.ignored += 1;
      this.note('收到不是你发的消息，只记下不回');
      this.daughter.receiveExternal({ text: text.slice(0, MAX_TEXT), who: '微信上的陌生人', platform: 'wechat' });
      return this.emit('status', this.info());
    }
    if (m.context_token) this.save({ contextToken: m.context_token });
    this.note('收到你的消息');
    this.queue = this.queue
      .then(async () => {
        const r = await this.daughter.replyFrom({ text: text.slice(0, MAX_TEXT), channel: 'wechat' });
        await this.send(from, r.text, m.context_token);
        this.counts.replied += 1;
        this.note('已回复');
      })
      .catch((err) => {
        this.note(`回复失败：${err.message}`);
        this.log('warn', `[wechat] 回复失败：${err.message}`);
      })
      .finally(() => this.emit('status', this.info()));
  }

  async send(to, text, contextToken) {
    const d = this.data();
    const msg = {
      from_user_id: '',
      to_user_id: to,
      client_id: `dafeiyu-${crypto.randomUUID()}`,
      message_type: 2,
      message_state: 2,
      item_list: [{ type: 1, text_item: { text: String(text).slice(0, MAX_TEXT) } }],
      ...(contextToken ? { context_token: contextToken } : {}),
    };
    const r = await this.request(d.baseUrl, '/ilink/bot/sendmessage', { body: { msg } });
    const code = r.errcode ?? r.ret ?? 0;
    if (code === STALE) throw new Error('微信会话超时了：要你先在微信里给她发一句话，她才能再找你');
    if (code) throw new Error(`微信拒绝了这条消息（${code}${r.errmsg ? ` ${r.errmsg}` : ''}）`);
    return r;
  }

  /** 她主动找主人：用最近一次的 context_token（没有也试一下） */
  async sendOwner(text) {
    const d = this.data();
    if (!d.userId) throw new Error('微信还没扫码登录');
    await this.send(d.userId, text, d.contextToken || undefined);
    this.note('主动找了你');
    this.emit('status', this.info());
  }
}

module.exports = { WechatILink, clientVersion, randomUin, parseWire, textOfMessage, BASE_URL };
