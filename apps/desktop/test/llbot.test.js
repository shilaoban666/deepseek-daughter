// 内置 LuckyLilliaBot：下载进度、SHA-256 校验、GitHub API 失败兜底、写配置、二维码、登录判断、端口冲突、停止流程。
// 全部用假的：假 fetch（小 zip 字节流 + digest）、假 runPowerShell、假 spawn（EventEmitter，可以往 stdout 推行）、假 WebSocket。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { EventEmitter } = require('events');

const { LLBot, FALLBACK, DEFAULT_PORTS } = require('../src/main/plugins/llbot');

const EXE = 'LuckyLillia.exe'; // 和 llbot.js 的常量一致（C0 实测）

const tick = () => new Promise((r) => setImmediate(r));
async function until(fn, ms = 3000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('等太久了');
    await new Promise((r) => setTimeout(r, 5));
  }
}
function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-llbot-'));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
function fakeTimers() {
  const scheduled = [];
  return { scheduled, setTimeout: (fn, ms) => (scheduled.push({ fn, ms }), scheduled.length), clearTimeout: () => {} };
}

/** 假 fetch：API 回发布信息，下载回一段字节流 */
function fakeFetch({ apiOk = true, zipBytes = Buffer.from('PK-fake-zip'), digest } = {}) {
  const calls = [];
  const sha = digest || crypto.createHash('sha256').update(zipBytes).digest('hex');
  const impl = async (url) => {
    calls.push(String(url));
    if (String(url).includes('api.github.com')) {
      if (!apiOk) return { ok: false, status: 403, json: async () => ({ message: 'rate limit' }) };
      return { ok: true, status: 200, json: async () => ({ tag_name: 'v9.9.9', assets: [{ name: FALLBACK.file, size: zipBytes.length, digest: `sha256:${sha}`, browser_download_url: 'https://github.com/test/LuckyLillia-CLI-win-x64.zip' }] }) };
    }
    return {
      ok: true, status: 200,
      headers: { get: (k) => (k === 'content-length' ? String(zipBytes.length) : null) },
      body: { getReader: () => { let done = false; return { read: async () => { if (done) return { done: true }; done = true; return { done: false, value: new Uint8Array(zipBytes) }; } }; } },
    };
  };
  return { impl, calls };
}

/** 假 spawn：tasklist 回“有没有 QQ 在跑”；taskkill 可以温和/强制；LLBot 子进程可以往 stdout 推行 */
function fakeSpawn({ qqRunning = false, autoExitOnKill = true } = {}) {
  const calls = [];
  const children = [];
  const impl = (cmd, args) => {
    calls.push({ cmd, args });
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.pid = 1000 + calls.length;
    child.exitCode = null;
    child.kill = () => { child.exitCode = -1; child.emit('exit', -1); };
    if (cmd === 'tasklist') {
      setImmediate(() => {
        child.stdout.emit('data', Buffer.from(qqRunning ? '"QQ.exe","1234","Console","1","100,000 K"' : 'INFO: No tasks are running which match the specified criteria.'));
        child.emit('close', 0);
      });
    } else if (cmd === 'taskkill') {
      const force = args.includes('/F');
      const target = children.at(-1);
      if (target && (force || autoExitOnKill)) setImmediate(() => { target.exitCode = 0; target.emit('exit', 0); });
    } else {
      child.cmd = cmd;
      children.push(child);
    }
    return child;
  };
  return { impl, calls, children };
}

/** 假 WebSocket（给登录探测用）：连上就回 get_login_info */
function fakeProbeWS({ userId = '20001', nickname = '小号', open = true } = {}) {
  return class WS extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      if (open) setImmediate(() => { this.readyState = 1; this.emit('open', {}); });
    }
    addEventListener(n, f) { this.on(n, f); }
    send(data) {
      const m = JSON.parse(data);
      this.sent.push(m);
      if (m.action === 'get_login_info') setImmediate(() => this.emit('message', { data: JSON.stringify({ status: 'ok', retcode: 0, data: { user_id: Number(userId), nickname }, echo: m.echo }) }));
    }
    close() { this.readyState = 3; this.emit('close', { code: 1000 }); }
  };
}

/** 装好一个假的 LLBot（假解压真的建出目录结构） */
async function installed(t, { fetchOpts = {}, spawnOpts = {}, timers, WebSocketImpl = fakeProbeWS(), busy = async () => false } = {}) {
  const fetch = fakeFetch(fetchOpts);
  const spawn = fakeSpawn(spawnOpts);
  const run = async () => {
    fs.mkdirSync(path.join(t.dir, 'package', 'bin', 'llbot'), { recursive: true });
    fs.writeFileSync(path.join(t.dir, 'package', EXE), '');
    return { code: 0, out: '', err: '' };
  };
  const lb = new LLBot({ dir: t.dir, logFile: path.join(t.dir, 'logs', 'llbot.log'), fetchImpl: fetch.impl, run, busy, spawnImpl: spawn.impl, WebSocketImpl, renderQr: (x) => `<svg>${x}</svg>`, timers });
  await lb.install();
  return { lb, fetch, spawn };
}

test('LLBot：下载按进度报告，校验通过，解压后记着版本', async () => {
  const t = tmp();
  try {
    const fetch = fakeFetch();
    const spawn = fakeSpawn();
    const run = async () => {
      fs.mkdirSync(path.join(t.dir, 'package', 'bin', 'llbot'), { recursive: true });
      fs.writeFileSync(path.join(t.dir, 'package', EXE), '');
      return { code: 0, out: '', err: '' };
    };
    const lb = new LLBot({ dir: t.dir, logFile: path.join(t.dir, 'logs', 'llbot.log'), fetchImpl: fetch.impl, run, spawnImpl: spawn.impl, busy: async () => false });
    const seen = [];
    const info = await lb.install((p) => seen.push(p.pct));
    assert.ok(seen.includes(0) && seen.includes(92) && seen.includes(95) && seen.includes(100));
    assert.ok(seen.every((p, i) => i === 0 || p >= seen[i - 1]), '进度只增不减');
    assert.equal(info.installed, true);
    assert.equal(info.version, '9.9.9');
    assert.equal(info.fromApi, true);
    assert.equal(lb.installed(), true);
    assert.ok(fs.existsSync(path.join(t.dir, 'release.json')));
    assert.ok(!fs.existsSync(path.join(t.dir, `${FALLBACK.file}.part`)), '临时文件清掉了');
    // 再装一次：直接返回
    await lb.install();
  } finally {
    t.done();
  }
});

test('LLBot：SHA-256 不对 → 报错、删文件、不解压', async () => {
  const t = tmp();
  try {
    const fetch = fakeFetch({ digest: 'f'.repeat(64) });
    let ran = false;
    const lb = new LLBot({ dir: t.dir, logFile: path.join(t.dir, 'logs', 'llbot.log'), fetchImpl: fetch.impl, run: async () => { ran = true; return { code: 0 }; }, spawnImpl: fakeSpawn().impl, busy: async () => false });
    await assert.rejects(lb.install(), /下载的文件和官方发布的不一致/);
    assert.equal(ran, false, '校验不过绝不解压');
    assert.equal(lb.installed(), false);
    assert.equal(lb.info().state, 'error');
    assert.ok(!fs.existsSync(path.join(t.dir, `${FALLBACK.file}.part`)));
  } finally {
    t.done();
  }
});

test('LLBot：GitHub API 403 → 用兜底常量（v8.3.2），界面注明', async () => {
  const t = tmp();
  try {
    const zipBytes = Buffer.from('PK-fake-zip');
    const digest = crypto.createHash('sha256').update(zipBytes).digest('hex');
    const fetch = fakeFetch({ apiOk: false, zipBytes });
    const run = async () => {
      fs.mkdirSync(path.join(t.dir, 'package', 'bin', 'llbot'), { recursive: true });
      fs.writeFileSync(path.join(t.dir, 'package', EXE), '');
      return { code: 0, out: '', err: '' };
    };
    // 兜底常量里的 sha256 换成假 zip 的，才能走完校验；版本/地址仍用兜底的
    const lb = new LLBot({ dir: t.dir, logFile: path.join(t.dir, 'logs', 'llbot.log'), fetchImpl: fetch.impl, run, spawnImpl: fakeSpawn().impl, busy: async () => false, fallback: { ...FALLBACK, sha256: digest } });
    await lb.install();
    assert.equal(lb.info().version, FALLBACK.version);
    assert.equal(lb.info().fromApi, false);
    assert.ok(fetch.calls.includes(FALLBACK.url), '下载用的是兜底地址');
  } finally {
    t.done();
  }
});

test('LLBot：配置是合法 JSON，只开正向 WS，端口/令牌/onlyLocalhost 都对', async () => {
  const t = tmp();
  try {
    const { lb } = await installed(t, { WebSocketImpl: fakeProbeWS({ open: false }) });
    await lb.start({ wsPort: 3101, webuiPort: 3180, token: 'tok-123', botQQ: '20001', headless: false });
    const data = path.join(t.dir, 'package', 'bin', 'llbot', 'data');
    for (const f of ['default_config.json', 'config_20001.json']) {
      const j = JSON.parse(fs.readFileSync(path.join(data, f), 'utf8'));
      const ws = j.ob11.connect.find((c) => c.type === 'ws');
      assert.equal(ws.enable, true);
      assert.equal(ws.port, 3101);
      assert.equal(ws.token, 'tok-123');
      assert.equal(ws.messageFormat, 'array');
      assert.equal(ws.reportSelfMessage, false);
      assert.ok(j.ob11.connect.filter((c) => c.type !== 'ws').every((c) => c.enable === false), '其余方式都关着');
      assert.equal(j.webui.port, 3180);
      assert.equal(j.onlyLocalhost, true);
    }
    const pm = JSON.parse(fs.readFileSync(path.join(t.dir, 'package', 'bin', 'pmhq', 'pmhq_config.json'), 'utf8'));
    assert.equal(pm.headless, false);
    assert.equal(pm.quick_login_qq, '20001');
    await lb.stop();
  } finally {
    t.done();
  }
});

test('LLBot：输出里的二维码链接 → 状态 qr 带 SVG；PNG 路径 → data URL', async () => {
  const t = tmp();
  try {
    const { lb, spawn } = await installed(t, { WebSocketImpl: fakeProbeWS({ open: false }) });
    await lb.start({ token: 'tok' });
    spawn.children[0].stdout.emit('data', Buffer.from('请使用手机QQ扫描二维码 https://txz.qq.com/p?k=abc123 登录\n'));
    await until(() => lb.info().state === 'qr');
    assert.match(lb.info().qr.svg, /^<svg/);
    assert.equal(lb.info().qr.url, 'https://txz.qq.com/p?k=abc123');
    // PNG 路径
    const png = path.join(t.dir, 'qrcode.png');
    fs.writeFileSync(png, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    spawn.children[0].stdout.emit('data', Buffer.from(`二维码已保存: ${png}\n`));
    await until(() => lb.info().qr?.png);
    assert.match(lb.info().qr.png, /^data:image\/png;base64,/);
    assert.ok(fs.readFileSync(lb.logFile, 'utf8').includes('txz.qq.com'), '输出写进了日志');
    await lb.stop();
  } finally {
    t.done();
  }
});

test('LLBot：连上正向 WS 且 get_login_info 有 user_id → ready，connection 给地址和令牌', async () => {
  const t = tmp();
  try {
    const { lb } = await installed(t);
    const ready = [];
    lb.on('ready', (c) => ready.push(c));
    await lb.start({ token: 'tok-123' });
    await until(() => lb.info().state === 'ready');
    assert.deepEqual(ready, [{ wsUrl: 'ws://127.0.0.1:3101', token: 'tok-123' }]);
    assert.deepEqual(lb.connection(), { wsUrl: 'ws://127.0.0.1:3101', token: 'tok-123' });
    assert.deepEqual(lb.info().self, { user_id: '20001', nickname: '小号' });
    assert.equal(lb.info().qr, null);
    await lb.stop();
    assert.equal(lb.info().state, 'stopped');
  } finally {
    t.done();
  }
});

test('LLBot：还没登录（user_id 0）不算 ready；没下载不能启动', async () => {
  const t = tmp();
  try {
    const fresh = new LLBot({ dir: t.dir, logFile: path.join(t.dir, 'logs', 'llbot.log'), spawnImpl: fakeSpawn().impl, busy: async () => false });
    await assert.rejects(fresh.start({}), /还没下载/);
    const { lb } = await installed(t, { WebSocketImpl: fakeProbeWS({ userId: '0' }) });
    await lb.start({ token: 'tok' });
    await tick();
    await tick();
    assert.notEqual(lb.info().state, 'ready');
    await lb.stop();
  } finally {
    t.done();
  }
});

test('LLBot：端口被占 → 报错提示去高级里改', async () => {
  const t = tmp();
  try {
    const { lb } = await installed(t, { busy: async (p) => p === 3101 });
    await assert.rejects(lb.start({ token: 'tok' }), /端口 3101（OneBot WebSocket）被别的程序占用/);
    assert.equal(lb.info().state, 'error');
  } finally {
    t.done();
  }
});

test('LLBot：本机开着 QQ 又有头 → 要先确认；confirmQQ 或无头就放行', async () => {
  const t = tmp();
  try {
    const { lb } = await installed(t, { spawnOpts: { qqRunning: true }, WebSocketImpl: fakeProbeWS({ open: false }) });
    await assert.rejects(lb.start({ token: 'tok' }), (err) => err.code === 'qq-running' && /挤下线/.test(err.message));
    await lb.start({ token: 'tok', confirmQQ: true });
    assert.equal(lb.info().state, 'starting');
    await lb.stop();
    await lb.start({ token: 'tok', headless: true });
    assert.equal(lb.info().state, 'starting');
    await lb.stop();
  } finally {
    t.done();
  }
});

test('LLBot：停止先温和 taskkill /T，10 秒还在就 /F', async () => {
  const t = tmp();
  try {
    const timers = fakeTimers();
    const { lb, spawn } = await installed(t, { spawnOpts: { autoExitOnKill: false }, timers, WebSocketImpl: fakeProbeWS({ open: false }) });
    await lb.start({ token: 'tok' });
    const pid = spawn.children[0].pid;
    const stopping = lb.stop();
    await until(() => spawn.calls.some((c) => c.cmd === 'taskkill'));
    const gentle = spawn.calls.find((c) => c.cmd === 'taskkill');
    assert.deepEqual(gentle.args, ['/PID', String(pid), '/T']);
    assert.equal(lb.info().state, 'stopping');
    // 温和的没杀掉：触发 10 秒定时器 → 强杀
    const forceTimer = timers.scheduled.find((s) => s.ms === 10000);
    forceTimer.fn();
    await until(() => spawn.calls.some((c) => c.cmd === 'taskkill' && c.args.includes('/F')));
    await stopping;
    assert.equal(lb.info().state, 'stopped');
  } finally {
    t.done();
  }
});

test('LLBot：登录后的 config_<QQ>.json 没继承端口/令牌 → 补写并重启一次', async () => {
  const t = tmp();
  try {
    const { lb, spawn } = await installed(t);
    const data = path.join(t.dir, 'package', 'bin', 'llbot', 'data');
    fs.mkdirSync(data, { recursive: true });
    fs.writeFileSync(path.join(data, 'config_20001.json'), JSON.stringify({ ob11: { enable: true, connect: [{ type: 'ws', enable: true, port: 9999, token: 'other' }] } }));
    await lb.start({ token: 'tok-123' });
    await until(() => lb.info().state === 'ready');
    assert.equal(spawn.children.length, 2, '重启了一次');
    const j = JSON.parse(fs.readFileSync(path.join(data, 'config_20001.json'), 'utf8'));
    const ws = j.ob11.connect.find((c) => c.type === 'ws');
    assert.equal(ws.port, 3101);
    assert.equal(ws.token, 'tok-123');
    assert.equal(j.onlyLocalhost, true);
    await lb.stop();
  } finally {
    t.done();
  }
});

test('LLBot：卸载停进程、删目录', async () => {
  const t = tmp();
  try {
    const { lb } = await installed(t, { WebSocketImpl: fakeProbeWS({ open: false }) });
    await lb.start({ token: 'tok' });
    await lb.uninstall();
    assert.equal(lb.installed(), false);
    assert.equal(lb.info().state, 'not-installed');
    assert.ok(!fs.existsSync(path.join(t.dir, 'package')));
  } finally {
    t.done();
  }
});