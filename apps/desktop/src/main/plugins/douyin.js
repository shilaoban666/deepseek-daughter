// 抖音插件：她自己刷抖音。
//
// 抖音没有开放接口。这里不去伪造签名、不直接调接口，而是像人一样刷：
// - 大肥鱼里开一个独立的浏览器空间（partition: persist:dafeiyu-douyin），用户在里面用抖音 App 扫码登录；登录状态只留在这个空间里。
// - 刷的时候开一个窗口（默认不显示、静音）打开抖音首页的推荐，用浏览器调试协议读取页面自己请求到的推荐列表（标题、作者、话题），
//   每条看 15～35 秒，按“下”键换下一条，和人刷的节奏一样。
// - 每看完一条交给她的生命核心（watchContent）：记下看了什么，话题变成兴趣，好奇心得到满足。不调用模型，不花钱。
// - 刷不到视频（多半是要验证）就停下来，把窗口显示出来让用户处理。
// 参考了 LockyBee/dsh-douyin-agent、NEWJO123/dsh-douyin-scroll（都是 MIT）的思路，没有复制代码。

const { EventEmitter } = require('events');

const PARTITION = 'persist:dafeiyu-douyin';
const HOME = 'https://www.douyin.com/?recommend=1';
const FEED_URL = /\/aweme\/v\d+\/web\/(tab\/feed|module\/feed|feed)\//;
const LOGIN_COOKIES = ['sessionid', 'sessionid_ss'];

/** 推荐列表里的一条 → 她看得懂的样子 */
function videoOf(a) {
  if (!a || !a.aweme_id) return null;
  const tags = [
    ...(a.text_extra || []).map((t) => t.hashtag_name),
    ...(a.cha_list || []).map((c) => c.cha_name),
    ...(a.video_tag || []).map((t) => t.tag_name),
  ]
    .filter(Boolean)
    .map((t) => String(t).trim())
    .filter((t, i, arr) => t && arr.indexOf(t) === i)
    .slice(0, 6);
  const desc = String(a.desc || a.preview_title || '').replace(/#\S+/g, '').replace(/\s+/g, ' ').trim();
  return {
    id: String(a.aweme_id),
    title: desc.slice(0, 120) || '（没有文字的视频）',
    author: String(a.author?.nickname || ''),
    tags,
    seconds: Math.round((a.duration || a.video?.duration || 0) / 1000),
    likes: a.statistics?.digg_count ?? null,
    url: `https://www.douyin.com/video/${a.aweme_id}`,
  };
}

/** 推荐接口的响应 → 视频列表 */
function parseFeed(json) {
  const list = json?.aweme_list || json?.data?.aweme_list || json?.data || [];
  return (Array.isArray(list) ? list : []).map((x) => videoOf(x.aweme_info || x)).filter(Boolean);
}

class Douyin extends EventEmitter {
  /**
   * @param {object} deps
   * @param {{watchContent:Function}} deps.daughter
   * @param {{BrowserWindow:any, session:any}} deps.electron
   * @param {{read:()=>object, write:(s:object)=>void}} deps.state
   * @param {{watch:boolean, perSession:number, sessionsPerDay:number, showWindow:boolean}} deps.config
   */
  constructor({ daughter, electron, state, config, log = () => {}, now = Date.now, random = Math.random, timers = { setTimeout, clearTimeout }, watchMs = null } = {}) {
    super();
    this.daughter = daughter;
    this.electron = electron;
    this.store = state;
    this.config = { watch: true, perSession: 6, sessionsPerDay: 3, showWindow: false, ...config };
    this.log = log;
    this.now = now;
    this.random = random;
    this.timers = timers;
    this.watchMs = watchMs; // 测试用：固定每条看多久
    this.state = 'stopped'; // stopped | logged-out | idle | watching | needs-check | error
    this.loggedIn = false;
    this.lastError = null;
    this.loginWin = null;
    this.watchWin = null;
    this.timer = null;
    this.current = null; // 正在看的
    this.recent = [];
    this.aborted = false;
  }

  data() {
    return { watched: [], day: '', sessionsToday: 0, lastSessionAt: null, ...(this.store.read() || {}) };
  }
  save(patch) {
    this.store.write({ ...this.data(), ...patch });
  }

  info() {
    const d = this.data();
    return {
      platform: 'douyin',
      state: this.state,
      loggedIn: this.loggedIn,
      lastError: this.lastError,
      current: this.current,
      watched: d.watched.slice(0, 12),
      sessionsToday: d.day === this.today() ? d.sessionsToday : 0,
      lastSessionAt: d.lastSessionAt,
      nextAt: this.nextAt || null,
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

  today() {
    const d = new Date(this.now());
    return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
  }

  ses() {
    return this.electron.session.fromPartition(PARTITION);
  }

  async checkLogin() {
    const cookies = await this.ses().cookies.get({ domain: 'douyin.com' });
    this.loggedIn = cookies.some((c) => LOGIN_COOKIES.includes(c.name) && c.value);
    return this.loggedIn;
  }

  async start() {
    this.aborted = false;
    await this.checkLogin();
    this.setState(this.loggedIn ? 'idle' : 'logged-out');
    this.schedule();
  }

  async stop() {
    this.aborted = true;
    this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.nextAt = null;
    this.closeWatch();
    if (this.loginWin && !this.loginWin.isDestroyed()) this.loginWin.close();
    this.loginWin = null;
    this.current = null;
    this.setState('stopped');
  }

  /** 打开登录窗口；登录好了（出现登录 Cookie）自动记下，用户关窗口就行 */
  login() {
    if (this.loginWin && !this.loginWin.isDestroyed()) {
      this.loginWin.focus();
      return this.info();
    }
    const win = new this.electron.BrowserWindow({ width: 1080, height: 780, title: '登录抖音（扫码）', autoHideMenuBar: true, webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true } });
    this.loginWin = win;
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    win.loadURL('https://www.douyin.com/');
    const check = async () => {
      if (win.isDestroyed()) return;
      if (await this.checkLogin().catch(() => false)) {
        if (this.state === 'logged-out' || this.state === 'stopped') {
          this.note('抖音登录好了');
          this.setState('idle', null);
          this.schedule();
        }
      }
      this.loginCheck = this.timers.setTimeout(check, 2000);
    };
    check();
    win.on('closed', () => {
      this.timers.clearTimeout(this.loginCheck);
      this.loginWin = null;
      this.checkLogin().then(() => {
        if (this.state !== 'stopped' && this.state !== 'watching') this.setState(this.loggedIn ? 'idle' : 'logged-out');
      });
    });
    return this.info();
  }

  async logout() {
    await this.stop();
    await this.ses().clearStorageData();
    this.loggedIn = false;
    this.store.write({});
    this.note('已退出抖音并清掉了登录信息');
    this.setState('logged-out', null);
  }

  /** 排下一次：每天 8 点到 23 点之间，把次数均匀摊开，带一点随机 */
  schedule() {
    this.timers.clearTimeout(this.timer);
    this.timer = null;
    this.nextAt = null;
    if (!this.config.watch || !this.loggedIn || this.aborted) return;
    const d = this.data();
    const done = d.day === this.today() ? d.sessionsToday : 0;
    const now = new Date(this.now());
    let at;
    if (done >= this.config.sessionsPerDay || now.getHours() >= 23) {
      const t = new Date(now);
      t.setDate(t.getDate() + 1);
      t.setHours(8, Math.floor(this.random() * 60), 0, 0);
      at = t.getTime();
    } else if (now.getHours() < 8) {
      const t = new Date(now);
      t.setHours(8, Math.floor(this.random() * 60), 0, 0);
      at = t.getTime();
    } else {
      const gap = (15 * 3600000) / this.config.sessionsPerDay;
      const since = d.lastSessionAt ? this.now() - d.lastSessionAt : gap;
      at = this.now() + Math.max(5 * 60000, gap - since) + Math.floor(this.random() * 20 * 60000);
    }
    this.nextAt = at;
    this.timer = this.timers.setTimeout(() => {
      this.timer = null;
      this.watch().catch(() => {}).finally(() => this.schedule());
    }, Math.max(1000, at - this.now()));
    this.emit('status', this.info());
  }

  closeWatch() {
    const win = this.watchWin;
    this.watchWin = null;
    if (win && !win.isDestroyed()) {
      try {
        win.webContents.debugger.detach();
      } catch {
        /* 没挂上 */
      }
      win.destroy();
    }
  }

  /** 刷一次：看 perSession 条 */
  async watch({ count = this.config.perSession } = {}) {
    if (this.state === 'watching') return this.info();
    if (!(await this.checkLogin())) {
      this.setState('logged-out', '还没登录抖音');
      return this.info();
    }
    this.aborted = false;
    const queue = [];
    const seen = new Set(this.data().watched.map((v) => v.id));
    const win = new this.electron.BrowserWindow({ width: 1080, height: 780, show: !!this.config.showWindow, title: '她在刷抖音', autoHideMenuBar: true, webPreferences: { partition: PARTITION, sandbox: true, contextIsolation: true, backgroundThrottling: false } });
    this.watchWin = win;
    win.webContents.setAudioMuted(true);
    win.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
    const dbg = win.webContents.debugger;
    const feedRequests = new Set();
    try {
      dbg.attach('1.3');
      dbg.on('message', async (_e, method, params) => {
        if (method === 'Network.responseReceived' && FEED_URL.test(params.response?.url || '')) feedRequests.add(params.requestId);
        if (method === 'Network.loadingFinished' && feedRequests.has(params.requestId)) {
          feedRequests.delete(params.requestId);
          try {
            const { body, base64Encoded } = await dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId });
            const json = JSON.parse(base64Encoded ? Buffer.from(body, 'base64').toString('utf8') : body);
            for (const v of parseFeed(json)) if (!seen.has(v.id) && !queue.some((q) => q.id === v.id)) queue.push(v);
          } catch {
            /* 不是 JSON，或者窗口已经关了 */
          }
        }
      });
      await dbg.sendCommand('Network.enable');
    } catch (err) {
      this.closeWatch();
      this.setState('error', `打不开抖音窗口：${err.message}`);
      return this.info();
    }
    this.setState('watching', null);
    this.note('开始刷抖音');
    let watched = 0;
    try {
      await win.loadURL(HOME).catch(() => {});
      for (let i = 0; i < count && !this.aborted && !win.isDestroyed(); i++) {
        // 等推荐列表出现（第一次最多 25 秒）
        const t0 = this.now();
        while (!queue.length && !this.aborted && !win.isDestroyed() && this.now() - t0 < 25000) await this.wait(500);
        if (!queue.length) break;
        const v = queue.shift();
        seen.add(v.id);
        this.current = v;
        this.emit('status', this.info());
        await this.wait(this.watchMs ?? 15000 + Math.floor(this.random() * 20000));
        if (this.aborted || win.isDestroyed()) break;
        this.daughter.watchContent({ platform: 'douyin', title: v.title, author: v.author, tags: v.tags, url: v.url });
        watched += 1;
        const d = this.data();
        this.save({ watched: [{ ...v, at: this.now() }, ...d.watched].slice(0, 30) });
        this.note(`看完一条：${v.title.slice(0, 24)}`);
        win.webContents.sendInputEvent({ type: 'keyDown', keyCode: 'Down' });
        win.webContents.sendInputEvent({ type: 'keyUp', keyCode: 'Down' });
      }
    } finally {
      this.current = null;
      const d = this.data();
      const day = this.today();
      this.save({ day, sessionsToday: (d.day === day ? d.sessionsToday : 0) + 1, lastSessionAt: this.now() });
      if (!watched && !this.aborted) {
        // 一条都没刷到：多半是要验证。把窗口留给用户
        this.note('没刷到视频，可能需要在窗口里验证一下');
        this.setState('needs-check', '没刷到视频：抖音可能要你在窗口里验证一下（点“打开窗口看看”）');
        if (!win.isDestroyed()) win.show();
        this.watchWin = null;
        try {
          dbg.detach();
        } catch {
          /* 已经断了 */
        }
      } else {
        this.closeWatch();
        if (!this.aborted) {
          this.note(`这次刷了 ${watched} 条`);
          this.setState('idle');
        }
      }
    }
    return this.info();
  }

  wait(ms) {
    return new Promise((r) => this.timers.setTimeout(r, ms));
  }

  /** 让用户看看她的抖音窗口（处理验证码、看看她在刷什么） */
  showWindow() {
    if (this.watchWin && !this.watchWin.isDestroyed()) {
      this.watchWin.show();
      return this.info();
    }
    return this.login();
  }
}

module.exports = { Douyin, parseFeed, videoOf, PARTITION, FEED_URL };
