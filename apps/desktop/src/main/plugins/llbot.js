// QQ 插件的内置协议端：LuckyLilliaBot（LLBot，LLOneBot/LuckyLilliaBot）。
//
// 许可 GPL-2.0：大肥鱼不打包、不复制它的代码。用户点“下载并开启”时，才从官方 GitHub Release 下载原版 zip，
// 按发布页公布的 SHA-256（GitHub API 的 digest 字段）校验，解压到 <userData>/plugins/qq/llbot/，
// 之后作为大肥鱼自己管理的子进程运行（stdout/stderr 逐行写进 <userData>/logs/llbot.log，2 MB 轮转）。
//
// 它怎么工作（docs/notes/llbot-spike.md 有实测记录）：
// - 有头模式：通过 PMHQ 自己拉起一个官方 64 位 NTQQ，扫码登录小号；无头模式：纯协议，不需要 QQ 客户端（官方提示有掉线风险）。
// - OneBot 11 配置在 bin/llbot/data/：登录前读 default_config.json，登录后生成 config_<QQ>.json。
// - 我们只开一个正向 WebSocket（默认 3101，避开用户 SnowLuma 的 3000/3001），令牌用大肥鱼生成的随机令牌；
//   WebUI 默认 3180；onlyLocalhost: true。
// - 二维码的链接/图片路径打在终端输出里；登录成功的首选判断是连上它的正向 WS 并且 get_login_info 返回了 user_id。
// - 停止：taskkill /PID <pid> /T（不带 /F）先温和地关，10 秒还在就 /F。它拉起的 QQ 不自动关，界面上提示用户自己关。

const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { portBusy, findRoot, runPowerShell } = require('./proc-util');
const { ForwardWS } = require('./onebot-transports');

const API = 'https://api.github.com/repos/LLOneBot/LuckyLilliaBot/releases/latest';
const REPO = 'https://github.com/LLOneBot/LuckyLilliaBot';
// GitHub API 失败（限流 403、断网）时的兜底：v8.3.2 官方发布（2026-10-12），digest 来自 GitHub Release 接口
const FALLBACK = Object.freeze({
  version: '8.3.2',
  file: 'LuckyLillia-CLI-win-x64.zip',
  url: 'https://github.com/LuckyLilliaDev/LuckyLilliaBot/releases/download/v8.3.2/LuckyLillia-CLI-win-x64.zip',
  sha256: '3b29f2bdaafbbb1e0e494e42d81da7566aeb16114e9eb42a5d168c59dbcadcb7',
  size: 95713510,
});
const DEFAULT_PORTS = { ws: 3101, webui: 3180 };
const LOG_MAX = 2 * 1024 * 1024;

// ---- 以下常量已由 C0 实测（docs/notes/llbot-spike.md）核对 ----
const EXE = 'LuckyLillia.exe';
// 二维码：终端里的一行链接，或一个 PNG 路径
const QR_URL_RE = /https?:\/\/[^\s'"]*(?:txz\.qq\.com|qrcode)[^\s'"]*/i;
const QR_PNG_RE = /(?:[A-Za-z]:\\|\/)[^\s'"]*\.png/i;
const LOGIN_OK_RE = /登录成功|login\s*success/i;

function cliArgs({ headless = false, botQQ = '' } = {}) {
  const args = [];
  if (headless) args.push('--headless');
  if (botQQ) args.push(`--qq=${String(botQQ)}`);
  return args;
}

/** 追加写日志，超过 2 MB 轮转，保留 2 份旧的（照 dsh/runtime.js 的 appender） */
function appender(file) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  return (text) => {
    try {
      if (fs.existsSync(file) && fs.statSync(file).size > LOG_MAX) {
        if (fs.existsSync(`${file}.1`)) fs.renameSync(`${file}.1`, `${file}.2`);
        fs.renameSync(file, `${file}.1`);
      }
      fs.appendFileSync(file, text);
    } catch {
      /* 日志写不了不影响运行 */
    }
  };
}

const isRoot = (d) => fs.existsSync(path.join(d, EXE)) && fs.existsSync(path.join(d, 'bin', 'llbot'));

class LLBot extends EventEmitter {
  /**
   * @param {object} deps
   * @param {string} deps.dir  <userData>/plugins/qq/llbot
   * @param {string} deps.logFile  <userData>/logs/llbot.log
   */
  constructor({ dir, logFile, fetchImpl = globalThis.fetch, run = runPowerShell, busy = portBusy, spawnImpl = spawn, WebSocketImpl = globalThis.WebSocket, renderQr = (t) => `<svg>${t}</svg>`, log = () => {}, now = Date.now, timers = { setTimeout, clearTimeout }, fallback = FALLBACK } = {}) {
    super();
    this.dir = dir;
    this.logFile = logFile;
    this.fetch = fetchImpl;
    this.run = run;
    this.busy = busy;
    this.spawnImpl = spawnImpl;
    this.WS = WebSocketImpl;
    this.renderQr = renderQr;
    this.log = log;
    this.now = now;
    this.timers = timers;
    this.fallback = fallback;
    this.state = 'stopped'; // not-installed | downloading | stopped | starting | qr | ready | stopping | error
    this.detail = '';
    this.progress = null;
    this.release = this.readRelease();
    this.ports = { ...DEFAULT_PORTS };
    this.token = '';
    this.qr = null;
    this.self = null;
    this.child = null;
    this.probe = null;
    this.stopping = false;
    this.restartedForConfig = false;
    this.writeLog = appender(logFile);
  }

  // ---------- 位置 / 状态 ----------
  packageDir() {
    return path.join(this.dir, 'package');
  }
  root() {
    return findRoot(this.packageDir(), isRoot);
  }
  installed() {
    return !!this.root();
  }
  dataDir() {
    const r = this.root();
    return r ? path.join(r, 'bin', 'llbot', 'data') : null;
  }
  readRelease() {
    try {
      return JSON.parse(fs.readFileSync(path.join(this.dir, 'release.json'), 'utf8'));
    } catch {
      return null;
    }
  }

  info() {
    const installed = this.installed();
    return {
      name: 'LuckyLilliaBot',
      version: this.release?.version || this.fallback.version,
      license: 'GPL-2.0',
      repo: REPO,
      installed,
      state: installed ? this.state : ['downloading', 'error'].includes(this.state) ? this.state : 'not-installed',
      detail: this.detail,
      progress: this.progress,
      ports: { ...this.ports },
      webui: `http://127.0.0.1:${this.ports.webui}`,
      qr: this.state === 'qr' ? this.qr : null,
      self: this.self,
      logFile: this.logFile,
      fromApi: this.release?.fromApi ?? null,
    };
  }

  set(state, detail = '') {
    this.state = state;
    this.detail = detail;
    this.emit('status', this.info());
  }

  // ---------- 安装：下载 → 校验 → 解压 ----------
  async fetchRelease() {
    try {
      const res = await this.fetch(API, { headers: { 'User-Agent': 'dafeiyu', Accept: 'application/vnd.github+json' } });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const j = await res.json();
      const a = (j.assets || []).find((x) => x.name === this.fallback.file);
      if (!a?.browser_download_url || !/^sha256:[0-9a-f]{64}$/.test(a.digest || '')) throw new Error('发布资产信息不全');
      return { version: String(j.tag_name || '').replace(/^v/, ''), file: a.name, url: a.browser_download_url, size: Number(a.size) || this.fallback.size, sha256: a.digest.slice(7), fromApi: true };
    } catch (err) {
      this.log('warn', `[llbot] 拿不到 GitHub 最新发布信息（${err.message}），用内置记录的 ${this.fallback.version}`);
      return { ...this.fallback, fromApi: false };
    }
  }

  async install(onProgress = () => {}) {
    if (this.installed()) return this.info();
    const report = (pct, label) => {
      this.progress = { pct, label };
      onProgress(this.progress);
      this.emit('status', this.info());
    };
    fs.mkdirSync(this.dir, { recursive: true });
    this.set('downloading', '正在准备下载 LuckyLilliaBot');
    let tmp = null;
    try {
      const rel = await this.fetchRelease();
      this.release = rel;
      const zip = path.join(this.dir, rel.file);
      tmp = `${zip}.part`;
      report(0, `下载 LuckyLilliaBot ${rel.version}（官方 GitHub Release${rel.fromApi ? '' : '，用的是内置记录的版本'}）`);
      const res = await this.fetch(rel.url, { redirect: 'follow', headers: { 'User-Agent': 'dafeiyu' } });
      if (!res.ok || !res.body) throw new Error(`下载失败：HTTP ${res.status}`);
      const total = Number(res.headers.get('content-length')) || rel.size;
      const hash = crypto.createHash('sha256');
      const out = fs.createWriteStream(tmp);
      let got = 0;
      let lastPct = -1;
      const reader = res.body.getReader();
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        const buf = Buffer.from(value);
        hash.update(buf);
        if (!out.write(buf)) await new Promise((r) => out.once('drain', r));
        got += buf.length;
        const pct = Math.min(90, Math.floor((got / total) * 90));
        if (pct !== lastPct) {
          lastPct = pct;
          report(pct, `下载中 ${(got / 1048576).toFixed(1)} / ${(total / 1048576).toFixed(1)} MB`);
        }
      }
      await new Promise((r, j) => out.end((e) => (e ? j(e) : r())));
      report(92, '校验文件完整性（SHA-256）');
      if (hash.digest('hex') !== rel.sha256) throw new Error('下载的文件和官方发布的不一致（SHA-256 不对），已删除。可以稍后重试');
      fs.renameSync(tmp, zip);
      tmp = null;
      report(95, '解压');
      const dest = this.packageDir();
      fs.rmSync(dest, { recursive: true, force: true });
      const r = await this.run(['-Command', `Expand-Archive -LiteralPath '${zip.replace(/'/g, "''")}' -DestinationPath '${dest.replace(/'/g, "''")}' -Force`], { timeoutMs: 300000 });
      if (r.code !== 0 || !this.root()) throw new Error(`解压失败：${(r.err || r.out).trim().slice(0, 200) || `找不到 ${EXE}`}`);
      fs.rmSync(zip, { force: true });
      fs.writeFileSync(path.join(this.dir, 'release.json'), JSON.stringify(rel, null, 2));
      report(100, '装好了');
      this.progress = null;
      this.set('stopped');
      this.log('info', `[llbot] 已安装 ${rel.version}`);
      return this.info();
    } catch (err) {
      if (tmp) fs.rmSync(tmp, { force: true });
      this.progress = null;
      this.set('error', err.message);
      throw err;
    }
  }

  async uninstall() {
    await this.stop().catch(() => {});
    fs.rmSync(this.dir, { recursive: true, force: true });
    this.release = null;
    this.self = null;
    this.qr = null;
    this.set('stopped');
  }

  // ---------- 启动前写配置 ----------
  writeConfig({ wsPort = DEFAULT_PORTS.ws, webuiPort = DEFAULT_PORTS.webui, token = '', botQQ = '', headless = false } = {}) {
    const data = this.dataDir();
    fs.mkdirSync(data, { recursive: true });
    const connect = [
      { type: 'ws', enable: true, host: '127.0.0.1', port: wsPort, heartInterval: 60000, token, reportSelfMessage: false, reportOfflineMessage: false, messageFormat: 'array', debug: false },
      { type: 'ws-reverse', enable: false, url: '', heartInterval: 60000, token: '', reportSelfMessage: false, reportOfflineMessage: false, messageFormat: 'array', debug: false },
      { type: 'http', enable: false, host: '127.0.0.1', port: 3000, token: '', messageFormat: 'array', debug: false },
      { type: 'http-post', enable: false, url: '', enableHeart: false, heartInterval: 60000, token: '', messageFormat: 'array', debug: false },
    ];
    const merge = (file) => {
      let base = {};
      try {
        base = JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        /* 第一次写 */
      }
      const next = { ...base, ob11: { ...(base.ob11 || {}), enable: true, connect }, webui: { ...(base.webui || {}), enable: true, host: '127.0.0.1', port: webuiPort }, onlyLocalhost: true };
      fs.writeFileSync(file, JSON.stringify(next, null, 2));
    };
    merge(path.join(data, 'default_config.json'));
    if (botQQ) merge(path.join(data, `config_${botQQ}.json`));
    const pmhqDir = path.join(this.root(), 'bin', 'pmhq');
    fs.mkdirSync(pmhqDir, { recursive: true });
    const pmhqFile = path.join(pmhqDir, 'pmhq_config.json');
    let pm = {};
    try {
      pm = JSON.parse(fs.readFileSync(pmhqFile, 'utf8'));
    } catch {
      /* 第一次写 */
    }
    fs.writeFileSync(pmhqFile, JSON.stringify({ ...pm, headless: !!headless, ...(botQQ ? { quick_login_qq: String(botQQ) } : {}) }, null, 2));
    this.ports = { ws: wsPort, webui: webuiPort };
    this.token = token;
  }

  /** 登录后生成的 config_<QQ>.json 没继承我们的端口/令牌时补写。返回 true 表示需要重启一次 */
  ensureAccountConfig(selfId) {
    try {
      const file = path.join(this.dataDir(), `config_${selfId}.json`);
      if (!fs.existsSync(file)) return false;
      const j = JSON.parse(fs.readFileSync(file, 'utf8'));
      const ws = (j.ob11?.connect || []).find((c) => c.type === 'ws' && c.enable !== false);
      if (ws && Number(ws.port) === this.ports.ws && String(ws.token || '') === this.token) return false;
      j.ob11 = { ...(j.ob11 || {}), enable: true, connect: this.connectSpec() };
      j.webui = { ...(j.webui || {}), enable: true, host: '127.0.0.1', port: this.ports.webui };
      j.onlyLocalhost = true;
      fs.writeFileSync(file, JSON.stringify(j, null, 2));
      this.log('warn', `[llbot] config_${selfId}.json 没继承端口/令牌，已补写，重启一次`);
      return true;
    } catch {
      return false;
    }
  }

  connectSpec() {
    return [
      { type: 'ws', enable: true, host: '127.0.0.1', port: this.ports.ws, heartInterval: 60000, token: this.token, reportSelfMessage: false, reportOfflineMessage: false, messageFormat: 'array', debug: false },
      { type: 'ws-reverse', enable: false, url: '', heartInterval: 60000, token: '', reportSelfMessage: false, reportOfflineMessage: false, messageFormat: 'array', debug: false },
      { type: 'http', enable: false, host: '127.0.0.1', port: 3000, token: '', messageFormat: 'array', debug: false },
      { type: 'http-post', enable: false, url: '', enableHeart: false, heartInterval: 60000, token: '', messageFormat: 'array', debug: false },
    ];
  }

  // ---------- 启动 / 停止 ----------
  async qqRunning() {
    return new Promise((resolve) => {
      const child = this.spawnImpl('tasklist', ['/FI', 'IMAGENAME eq QQ.exe', '/FO', 'CSV', '/NH'], { windowsHide: true });
      let out = '';
      child.stdout?.on('data', (d) => (out += d));
      child.on('error', () => resolve(false));
      child.on('close', () => resolve(/"QQ\.exe"/i.test(out)));
    });
  }

  async start(opts = {}) {
    const root = this.root();
    if (!root) throw new Error('内置协议端还没下载，先点“下载并开启”');
    if (['starting', 'qr', 'ready'].includes(this.state)) return this.info();
    const wsPort = Number(opts.wsPort) || DEFAULT_PORTS.ws;
    const webuiPort = Number(opts.webuiPort) || DEFAULT_PORTS.webui;
    for (const [label, p] of [['OneBot WebSocket', wsPort], ['管理界面', webuiPort]]) {
      if (await this.busy(p)) {
        const msg = `端口 ${p}（${label}）被别的程序占用了，到“高级”里换一个端口`;
        this.set('error', msg);
        throw new Error(msg);
      }
    }
    if (!opts.headless && !opts.confirmQQ && (await this.qqRunning())) {
      const msg = '检测到已经开着一个 QQ。内置 LLBot 会自己再拉起一个 QQ，如果是同一个号会互相挤下线。要继续吗？';
      this.set('error', msg);
      throw Object.assign(new Error(msg), { code: 'qq-running' });
    }
    this.writeConfig({ ...opts, wsPort, webuiPort });
    this.opts = { ...opts, wsPort, webuiPort };
    this.set('starting', '正在启动 LuckyLilliaBot');
    const child = this.spawnImpl(path.join(root, EXE), cliArgs(opts), { cwd: root, windowsHide: true });
    this.child = child;
    let buf = { out: '', err: '' };
    const feed = (which) => (d) => {
      buf[which] += d.toString('utf8');
      const lines = buf[which].split(/\r?\n/);
      buf[which] = lines.pop();
      for (const line of lines) if (line.trim()) this.onLine(line);
    };
    child.stdout?.on('data', feed('out'));
    child.stderr?.on('data', feed('err'));
    child.on('error', (err) => {
      this.child = null;
      if (!this.stopping) this.set('error', `LuckyLilliaBot 没能启动：${err.message}`);
    });
    child.on('exit', (code) => {
      this.child = null;
      this.timers.clearTimeout(this.pollTimer);
      if (this.probe) {
        this.probe.stop().catch(() => {});
        this.probe = null;
      }
      if (this.stopping) this.set(this.installed() ? 'stopped' : 'not-installed');
      else this.set('error', `LuckyLilliaBot 意外退出（${code}），看“查看日志”找原因`);
    });
    this.probeReady();
    return this.info();
  }

  /** 输出逐行：写日志 + 识别二维码 / 登录成功 */
  onLine(line) {
    this.writeLog(`${line}\n`);
    if (this.state === 'ready' || this.stopping) return;
    const png = line.match(QR_PNG_RE)?.[0];
    if (png && fs.existsSync(png)) {
      this.qr = { png: `data:image/png;base64,${fs.readFileSync(png).toString('base64')}` };
      if (this.state !== 'qr') this.set('qr', '用 QQ 小号扫码');
      return;
    }
    const url = line.match(QR_URL_RE)?.[0];
    if (url) {
      this.qr = { svg: this.renderQr(url), url };
      if (this.state !== 'qr') this.set('qr', '用 QQ 小号扫码');
      return;
    }
    if (LOGIN_OK_RE.test(line)) this.checkLogin();
  }

  /** 首选：连上它的正向 WS，get_login_info 返回了 user_id 就算登录好了。连着但还没登录时每 3 秒再问一次 */
  probeReady() {
    if (this.probe) return;
    const probe = new ForwardWS({ url: `ws://127.0.0.1:${this.ports.ws}`, token: this.token, WebSocketImpl: this.WS, timers: this.timers });
    this.probe = probe;
    probe.on('status', (s) => {
      if (s.state === 'online') this.checkLogin();
    });
    probe.start();
    const tick = () => {
      if (!this.probe || this.state === 'ready' || this.stopping) return;
      this.checkLogin();
      this.pollTimer = this.timers.setTimeout(tick, 3000);
    };
    this.pollTimer = this.timers.setTimeout(tick, 3000);
  }

  async checkLogin() {
    const probe = this.probe;
    if (!probe || this.state === 'ready' || this.stopping) return;
    try {
      const r = await probe.action('get_login_info', {}, 5000);
      const id = String(r.data?.user_id ?? '');
      if (!id || id === '0') return;
      this.self = { user_id: id, nickname: String(r.data?.nickname ?? '') };
      if (this.ensureAccountConfig(id) && !this.restartedForConfig) {
        this.restartedForConfig = true;
        await this.stop();
        return this.start(this.opts);
      }
      this.timers.clearTimeout(this.pollTimer);
      await probe.stop();
      this.probe = null;
      this.qr = null;
      this.set('ready', '');
      this.emit('ready', this.connection());
    } catch {
      /* 还没登录好，等下一次 */
    }
  }

  connection() {
    return { wsUrl: `ws://127.0.0.1:${this.ports.ws}`, token: this.token };
  }

  async stop() {
    this.stopping = true;
    this.timers.clearTimeout(this.pollTimer);
    if (this.probe) {
      await this.probe.stop().catch(() => {});
      this.probe = null;
    }
    const child = this.child;
    if (!child || child.exitCode != null) {
      this.child = null;
      this.stopping = false;
      this.set(this.installed() ? 'stopped' : 'not-installed');
      return;
    }
    this.set('stopping', '正在停止 LuckyLilliaBot');
    const pid = child.pid;
    await new Promise((resolve) => {
      let forceTimer = null;
      let capTimer = null;
      const done = () => {
        this.timers.clearTimeout(forceTimer);
        this.timers.clearTimeout(capTimer);
        resolve();
      };
      child.once('exit', done);
      try {
        this.spawnImpl('taskkill', ['/PID', String(pid), '/T'], { windowsHide: true });
      } catch {
        /* 杀不了就等超时强杀 */
      }
      forceTimer = this.timers.setTimeout(() => {
        if (child.exitCode == null) {
          try {
            this.spawnImpl('taskkill', ['/PID', String(pid), '/T', '/F'], { windowsHide: true });
          } catch {
            /* 忽略 */
          }
        }
      }, 10000);
      capTimer = this.timers.setTimeout(done, 25000);
    });
    this.child = null;
    this.stopping = false;
    this.set(this.installed() ? 'stopped' : 'not-installed');
  }
}

module.exports = { LLBot, FALLBACK, DEFAULT_PORTS, API, appender };