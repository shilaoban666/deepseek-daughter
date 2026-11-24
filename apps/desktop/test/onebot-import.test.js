// “从文件夹导入”：四种协议端目录结构（SnowLuma / NeroNet / LuckyLilliaBot / NapCat）都能读出来；
// 令牌只进 secrets，不出现在给界面的返回值和日志里。顺带测 proc-util 的小工具。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const net = require('net');
const { EventEmitter } = require('events');

const { importFromFolder, readConfigFile } = require('../src/main/plugins/onebot-import');
const { portBusy, findRoot, runPowerShell } = require('../src/main/plugins/proc-util');
const { createPluginManager } = require('../src/main/plugins/manager');
const { createSecrets } = require('../src/main/secrets');
const { JsonStore } = require('../src/main/store');

function tmp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-import-'));
  return { dir, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}
const put = (dir, rel, obj) => {
  const file = path.join(dir, rel);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(obj, null, 2));
  return file;
};

/** SnowLuma / NeroNet 样本：HTTP 和 WS 的令牌各是一份 */
const snowlumaSample = () => ({
  networks: {
    httpServers: [{ host: '127.0.0.1', port: 3000, path: '/', accessToken: 'HTTP-TOKEN-SECRET' }],
    httpClients: [],
    wsServers: [{ host: '127.0.0.1', port: 3001, path: '/', role: 'Universal', accessToken: 'WS-TOKEN-SECRET' }],
    wsClients: [{ url: 'ws://127.0.0.1:8643/onebot/v11/ws', accessToken: 'REV-TOKEN-SECRET' }],
  },
});

const llbotSample = () => ({
  ob11: {
    enable: true,
    connect: [
      { type: 'http', enable: true, port: 3000, token: 'LL-HTTP-TOKEN' },
      { type: 'ws', enable: true, port: 3101, token: 'LL-WS-TOKEN', messageFormat: 'array' },
      { type: 'ws-reverse', enable: true, url: 'ws://127.0.0.1:8643/onebot/v11/ws', token: 'LL-REV-TOKEN' },
      { type: 'http-post', enable: true, url: 'http://127.0.0.1:8644', token: 'LL-POST-TOKEN' },
      { type: 'ws', enable: false, port: 9999, token: 'DISABLED' },
    ],
  },
});

const napcatSample = () => ({
  network: {
    httpServers: [{ host: '127.0.0.1', port: 3000, token: 'NC-HTTP-TOKEN' }],
    websocketServers: [{ host: '127.0.0.1', port: 3001, token: 'NC-WS-TOKEN' }],
    websocketClients: [{ url: 'ws://127.0.0.1:8643/ws', token: 'NC-REV-TOKEN', enable: true }],
    httpClients: [],
  },
});

test('导入：SnowLuma 目录（config/onebot_<QQ>.json），正向 WS 排第一，各带各的令牌', () => {
  const t = tmp();
  try {
    const file = put(t.dir, path.join('config', 'onebot_3568039637.json'), snowlumaSample());
    const r = importFromFolder(t.dir);
    assert.equal(r.kind, 'snowluma');
    assert.equal(r.selfId, '3568039637');
    assert.equal(r.file, file);
    assert.deepEqual(r.options.map((o) => [o.transport, o.url, o.token]), [
      ['ws-forward', 'ws://127.0.0.1:3001', 'WS-TOKEN-SECRET'],
      ['http', 'http://127.0.0.1:3000', 'HTTP-TOKEN-SECRET'],
      ['ws-reverse', 'ws://127.0.0.1:8643/onebot/v11/ws', 'REV-TOKEN-SECRET'],
    ]);
  } finally {
    t.done();
  }
});

test('导入：NeroNet 目录结构一样，按文件夹名认出 kind；data/config 也认', () => {
  const t = tmp();
  try {
    const root = path.join(t.dir, 'NeroNet');
    put(root, path.join('data', 'config', 'onebot_123456.json'), snowlumaSample());
    const r = importFromFolder(root);
    assert.equal(r.kind, 'neronet');
    assert.equal(r.selfId, '123456');
    assert.equal(r.options[0].transport, 'ws-forward');
  } finally {
    t.done();
  }
});

test('导入：LuckyLilliaBot（bin/llbot/data/config_<QQ>.json），只收开着的，http-post 不算连接方式', () => {
  const t = tmp();
  try {
    put(t.dir, path.join('bin', 'llbot', 'data', 'config_20001.json'), llbotSample());
    const r = importFromFolder(t.dir);
    assert.equal(r.kind, 'llbot');
    assert.equal(r.selfId, '20001');
    assert.deepEqual(r.options.map((o) => [o.transport, o.url, o.token]), [
      ['ws-forward', 'ws://127.0.0.1:3101', 'LL-WS-TOKEN'],
      ['http', 'http://127.0.0.1:3000', 'LL-HTTP-TOKEN'],
      ['ws-reverse', 'ws://127.0.0.1:8643/onebot/v11/ws', 'LL-REV-TOKEN'],
    ]);
  } finally {
    t.done();
  }
});

test('导入：LLBot 登录前只有 default_config.json 也能读（selfId 为空）', () => {
  const t = tmp();
  try {
    put(t.dir, path.join('bin', 'llbot', 'data', 'default_config.json'), llbotSample());
    const r = importFromFolder(t.dir);
    assert.equal(r.kind, 'llbot');
    assert.equal(r.selfId, null);
    assert.equal(r.options[0].url, 'ws://127.0.0.1:3101');
  } finally {
    t.done();
  }
});

test('导入：NapCat（config/onebot11_<QQ>.json），令牌字段叫 token', () => {
  const t = tmp();
  try {
    put(t.dir, path.join('config', 'onebot11_20002.json'), napcatSample());
    const r = importFromFolder(t.dir);
    assert.equal(r.kind, 'napcat');
    assert.equal(r.selfId, '20002');
    assert.deepEqual(r.options.map((o) => [o.transport, o.url, o.token]), [
      ['ws-forward', 'ws://127.0.0.1:3001', 'NC-WS-TOKEN'],
      ['http', 'http://127.0.0.1:3000', 'NC-HTTP-TOKEN'],
      ['ws-reverse', 'ws://127.0.0.1:8643/ws', 'NC-REV-TOKEN'],
    ]);
  } finally {
    t.done();
  }
});

test('导入：非本机地址不收；带 BOM 的文件能读；文件夹本身就是 config 目录也认', () => {
  const t = tmp();
  try {
    const sample = snowlumaSample();
    sample.networks.wsServers.push({ host: '192.168.1.5', port: 3001, accessToken: 'REMOTE' });
    const file = put(t.dir, 'onebot_123456.json', sample);
    fs.writeFileSync(file, `\uFEFF${fs.readFileSync(file, 'utf8')}`);
    const r = importFromFolder(t.dir);
    assert.equal(r.options.filter((o) => o.transport === 'ws-forward').length, 1, '远程地址被丢掉');
    assert.equal(r.options[0].url, 'ws://127.0.0.1:3001');
  } finally {
    t.done();
  }
});

test('导入：空文件夹、坏 JSON 都返回 null，不抛错', () => {
  const t = tmp();
  try {
    assert.equal(importFromFolder(t.dir), null);
    assert.equal(importFromFolder(path.join(t.dir, '不存在')), null);
    assert.equal(importFromFolder(''), null);
    fs.writeFileSync(path.join(t.dir, 'onebot_123456.json'), '{bad');
    assert.equal(importFromFolder(t.dir), null);
    assert.equal(readConfigFile(path.join(t.dir, 'onebot_123456.json')), null);
  } finally {
    t.done();
  }
});

// ---------- manager 的 import 动作 ----------

function fixture(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-import-m-'));
  const store = new JsonStore(dir);
  const cipher = { available: async () => true, encrypt: async (s) => Buffer.from(`E:${s}`), decrypt: async (b) => ({ result: b.toString().slice(2) }) };
  const secrets = createSecrets({ store, cipher });
  const logs = [];
  const started = [];
  const fakeRuntime = () => {
    const r = new EventEmitter();
    r.start = async () => started.push('start');
    r.stop = async () => started.push('stop');
    r.info = () => ({ state: 'online' });
    return r;
  };
  const m = createPluginManager({
    store, secrets, daughter: () => ({ replyFrom: async () => ({ text: '好' }), receiveExternal: () => ({ blocked: false }) }),
    dataDir: path.join(dir, 'plugins'), stepMinMs: 0, resolveHost: async () => ({ address: '1.2.3.4' }),
    log: (level, msg) => logs.push(`${level}:${msg}`),
    factories: { qq: fakeRuntime },
  });
  return { dir, store, secrets, m, logs, started, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('导入动作：设置写成“其他协议端 + 正向 WS”，令牌进 secrets；返回值和日志里都没有令牌', async () => {
  const f = fixture();
  const t = tmp();
  try {
    put(t.dir, path.join('config', 'onebot_3568039637.json'), snowlumaSample());
    await f.m.install('qq');
    const r = await f.m.action('qq', 'import', t.dir);
    assert.equal(r.imported.kind, 'snowluma');
    assert.equal(r.imported.transport, 'ws-forward');
    assert.equal(r.imported.url, 'ws://127.0.0.1:3001');
    assert.equal(r.imported.tokenSet, true);
    assert.deepEqual(r.imported.options.map((o) => o.transport), ['ws-forward', 'http', 'ws-reverse']);
    const cfg = f.store.load('settings', {}).channels.qq;
    assert.equal(cfg.provider, 'external');
    assert.equal(cfg.transport, 'ws-forward');
    assert.equal(cfg.wsUrl, 'ws://127.0.0.1:3001');
    assert.equal(await f.secrets.read('channel:qq:token'), 'WS-TOKEN-SECRET', '用的是 WS 那份令牌，不是 HTTP 的');
    const text = JSON.stringify(r) + f.logs.join('\n');
    for (const secret of ['WS-TOKEN-SECRET', 'HTTP-TOKEN-SECRET', 'REV-TOKEN-SECRET']) assert.ok(!text.includes(secret), `令牌泄漏：${secret}`);
    // 开着的插件按导入的设置重启
    await f.m.saveConfig('qq', { ownerQQ: '10001', provider: 'external', transport: 'ws-forward', wsUrl: 'ws://127.0.0.1:3001' });
    await f.m.setEnabled('qq', true);
    f.started.length = 0;
    await f.m.action('qq', 'import', t.dir);
    assert.deepEqual(f.started, ['stop', 'start']);
  } finally {
    f.done();
    t.done();
  }
});

test('导入动作：没找到配置就报错；反向 WS 的导入取地址里的端口', async () => {
  const f = fixture();
  const t = tmp();
  try {
    await f.m.install('qq');
    await assert.rejects(f.m.action('qq', 'import', t.dir), /没找到 OneBot 协议端的设置/);
    const sample = { networks: { wsServers: [], httpServers: [], wsClients: [{ url: 'ws://127.0.0.1:9999/onebot/v11/ws', accessToken: 'R' }] } };
    put(t.dir, path.join('config', 'onebot_123456.json'), sample);
    const r = await f.m.action('qq', 'import', t.dir);
    assert.equal(r.imported.transport, 'ws-reverse');
    assert.equal(f.store.load('settings', {}).channels.qq.reversePort, 9999);
  } finally {
    f.done();
    t.done();
  }
});

// ---------- proc-util ----------

test('proc-util：portBusy 认得被占的端口；findRoot 找到标记目录', async () => {
  const srv = net.createServer();
  await new Promise((r) => srv.listen(0, '127.0.0.1', r));
  const port = srv.address().port;
  try {
    assert.equal(await portBusy(port), true);
  } finally {
    await new Promise((r) => srv.close(r));
  }
  assert.equal(await portBusy(port), false, '刚放开的端口不算占');
  const t = tmp();
  try {
    const inner = path.join(t.dir, 'package', 'LuckyLillia');
    fs.mkdirSync(inner, { recursive: true });
    fs.writeFileSync(path.join(inner, 'LuckyLillia.exe'), '');
    const found = findRoot(path.join(t.dir, 'package'), (d) => fs.existsSync(path.join(d, 'LuckyLillia.exe')));
    assert.equal(found, inner);
    assert.equal(findRoot(path.join(t.dir, '不存在'), () => true), null);
  } finally {
    t.done();
  }
});

test('proc-util：runPowerShell 收集输出，超时杀掉', async () => {
  const spawnImpl = (cmd, args) => {
    assert.equal(cmd, 'powershell.exe');
    assert.ok(args.includes('-NonInteractive'));
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit('close', -1);
    setImmediate(() => {
      child.stdout.emit('data', '你好');
      child.stderr.emit('data', '警告');
      child.emit('close', 0);
    });
    return child;
  };
  const r = await runPowerShell(['-Command', 'Write-Output 你好'], { spawnImpl });
  assert.deepEqual(r, { code: 0, out: '你好', err: '警告' });
  // 一直不退出 → 超时杀掉
  const hang = () => {
    const child = new EventEmitter();
    child.stdout = new EventEmitter();
    child.stderr = new EventEmitter();
    child.kill = () => child.emit('close', -1);
    return child;
  };
  const t = await runPowerShell(['-Command', 'Start-Sleep 999'], { spawnImpl: hang, timeoutMs: 20 });
  assert.equal(t.code, -1);
});