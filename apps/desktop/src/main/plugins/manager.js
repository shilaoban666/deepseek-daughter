// 平台插件管理：安装（带进度）、卸载、开关、保存设置、运行、插件自己的动作。
//
// 插件代码都内置在大肥鱼里。“安装”做的是真实的检查和初始化（检查运行环境和网络、建数据目录、生成令牌、
// 准备独立的浏览器空间），每一步通过 onProgress 报给界面画进度条。装好的插件记在 settings.plugins 里：
//   { [id]: { version, installedAt, enabled } }
// 设置还是存在 settings.channels[id]（和以前一样），令牌这类东西存在 secrets 里（系统加密）。
// 只有“已安装并打开”的插件才会运行、才会碰网络。

const { EventEmitter } = require('events');
const fs = require('fs');
const path = require('path');
const dns = require('dns');
const crypto = require('crypto');

const registry = require('../channels/registry');
const { QQOneBot } = require('./qq-onebot');
const { detect } = require('./onebot-transports');
const { importFromFolder } = require('./onebot-import');
const { LLBot } = require('./llbot');
const { WechatILink } = require('./wechat-ilink');
const { WechatChannel } = require('../channels/wechat-onebot');
const { Douyin, PARTITION } = require('./douyin');

const STEP_MIN_MS = 350; // 每一步至少停这么久，进度条看得清
const HOSTS = { wechat: 'ilinkai.weixin.qq.com', douyin: 'www.douyin.com' };

/** 插件自己的数据文件（游标、看过的视频这类不敏感的状态） */
function jsonFile(file) {
  return {
    read() {
      try {
        return JSON.parse(fs.readFileSync(file, 'utf8'));
      } catch {
        return {};
      }
    },
    write(data) {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
      fs.renameSync(tmp, file);
    },
  };
}

/** 二维码：链接 → SVG */
function qrSvg(text) {
  const qrcode = require('qrcode-generator');
  const q = qrcode(0, 'M');
  q.addData(String(text));
  q.make();
  return q.createSvgTag({ cellSize: 4, margin: 2, scalable: true });
}

function lookup(host, timeoutMs = 6000) {
  return Promise.race([
    dns.promises.lookup(host),
    new Promise((_, reject) => setTimeout(() => reject(new Error('超时')), timeoutMs)),
  ]);
}

/**
 * @param {object} deps
 * @param {{load:Function, save:Function}} deps.store  settings.json 所在的存储
 * @param {{read:Function, save:Function, has:Function}} deps.secrets
 * @param {()=>object|null} deps.daughter
 * @param {string} deps.dataDir  <userData>/plugins
 * @param {{BrowserWindow:any, session:any}} [deps.electron]
 */
function createPluginManager({ store, secrets, daughter, dataDir, electron = null, log = () => {}, resolveHost = lookup, renderQr = qrSvg, stepMinMs = STEP_MIN_MS, factories = {}, detectImpl = detect, llbotFactory = null } = {}) {
  const ev = new EventEmitter();
  const runtimes = new Map(); // id → 运行中的插件
  const installing = new Map(); // id → 进度
  const raw = () => store.load('settings', {});
  const installedOf = () => raw().plugins || {};
  const configOf = (id) => ({ ...registry.validate(id, {}).values, ...(raw().channels?.[id] || {}) });
  const secretName = (id, key) => `channel:${id}:${key}`;

  // QQ 的内置协议端 LuckyLilliaBot：进程归大肥鱼管，状态随时给界面（即使 QQ 运行实例没起来）
  const llbot = llbotFactory
    ? llbotFactory()
    : new LLBot({ dir: path.join(dataDir, 'qq', 'llbot'), logFile: path.join(dataDir, '..', 'logs', 'llbot.log'), renderQr, log });
  llbot.on('status', () => ev.emit('status', 'qq', runtimeInfo('qq')));
  llbot.on('ready', () => {
    // 登录好了：QQ 插件开着的话按最新令牌重建运行实例
    if (installedOf().qq?.enabled) startOne('qq').catch((err) => log('warn', `[plugins] QQ 按内置协议端重建失败：${err.message}`));
  });

  function runtimeInfo(id) {
    const r = runtimes.get(id);
    let info;
    if (installing.has(id)) info = { state: 'installing', progress: installing.get(id) };
    else if (!r) info = { state: 'stopped' };
    else {
      const i = r.info();
      // 本机 Hook 版微信的状态字段叫 status，统一一下
      info = i.state ? i : { ...i, state: i.status === 'connected' ? 'online' : i.status };
    }
    if (id === 'qq') info = { ...info, builtin: llbot.info() };
    return info;
  }

  function list() {
    return registry.list(raw().channels || {}, (n) => secrets.has(n), installedOf(), runtimeInfo);
  }

  function writeInstalled(id, value) {
    const s = raw();
    s.plugins = { ...(s.plugins || {}) };
    if (value) s.plugins[id] = value;
    else delete s.plugins[id];
    store.save('settings', s);
  }

  // ---------- 安装 ----------
  const STEP_ACTIONS = {
    async runtime() {
      if (typeof globalThis.WebSocket !== 'function') throw new Error('这个版本的运行环境没有 WebSocket');
    },
    async data(id) {
      fs.mkdirSync(path.join(dataDir, id), { recursive: true });
    },
    async token(id) {
      const name = secretName(id, 'token');
      if (!secrets.has(name)) await secrets.save(name, crypto.randomBytes(24).toString('base64url').slice(0, 32));
    },
    async network(id) {
      try {
        await resolveHost(HOSTS[id]);
      } catch (err) {
        throw new Error(`连不上 ${HOSTS[id]}（${err.code || err.message}），检查一下网络`);
      }
    },
    async qr() {
      if (!/^<svg/.test(renderQr('https://example.com/dafeiyu'))) throw new Error('二维码画不出来');
    },
    async partition() {
      if (!electron?.session) throw new Error('这个运行环境不能开浏览器窗口');
      electron.session.fromPartition(PARTITION);
    },
    async core(id) {
      const d = daughter();
      if (!d) throw new Error('她的生命核心还没准备好');
      const need = id === 'douyin' ? 'watchContent' : 'replyFrom';
      if (typeof d[need] !== 'function') throw new Error(`生命核心缺少 ${need}`);
    },
  };

  async function install(id, onProgress = () => {}) {
    const def = registry.byId(id);
    if (!def || def.availability !== 'ready') throw new Error('这个插件还不能安装');
    if (installing.has(id)) throw new Error('正在安装');
    if (installedOf()[id]) return list();
    const steps = def.install || [];
    const report = (index, extra = {}) => {
      const p = { id, index, total: steps.length, key: steps[index]?.key || 'done', label: steps[index]?.label || '安装完成', pct: Math.round((index / steps.length) * 100), ...extra };
      installing.set(id, p);
      onProgress(p);
      ev.emit('progress', p);
    };
    try {
      for (let i = 0; i < steps.length; i++) {
        report(i);
        const t0 = Date.now();
        await STEP_ACTIONS[steps[i].key](id);
        const left = stepMinMs - (Date.now() - t0);
        if (left > 0) await new Promise((r) => setTimeout(r, left));
      }
      writeInstalled(id, { version: def.version, installedAt: Date.now(), enabled: false });
      report(steps.length, { pct: 100, done: true });
      log('info', `[plugins] 装好了 ${def.name}`);
      return list();
    } catch (err) {
      const p = installing.get(id);
      const failed = { ...(p || { id, index: 0, total: steps.length }), error: err.message };
      onProgress(failed);
      ev.emit('progress', failed);
      throw err;
    } finally {
      installing.delete(id);
    }
  }

  async function uninstall(id) {
    await stopOne(id);
    if (id === 'qq') await llbot.uninstall().catch((err) => log('warn', `[llbot] 卸载出错：${err.message}`));
    const s = raw();
    if (s.plugins) delete s.plugins[id];
    if (s.channels) delete s.channels[id];
    store.save('settings', s);
    const def = registry.byId(id);
    if (def?.secret) await secrets.save(secretName(id, def.secret.key), '');
    if (id === 'wechat') await secrets.save(secretName('wechat', 'botToken'), '');
    if (id === 'douyin' && electron?.session) await electron.session.fromPartition(PARTITION).clearStorageData().catch(() => {});
    fs.rmSync(path.join(dataDir, id), { recursive: true, force: true });
    log('info', `[plugins] 卸载了 ${def?.name || id}`);
    return list();
  }

  // ---------- 运行 ----------
  async function create(id) {
    const d = daughter();
    let cfg = configOf(id);
    const pluginLog = (level, msg) => log(level, msg);
    // QQ：前置检查 + 把令牌和实际连接地址并进配置（测试工厂拿到的也是这份有效配置）
    if (id === 'qq') {
      if (!cfg.ownerQQ) throw new Error('先在设置里填你的 QQ 号');
      const token = await secrets.read(secretName('qq', 'token'));
      if (cfg.provider === 'builtin') {
        if (!llbot.installed()) throw new Error('先点“下载并开启内置协议端”');
        // 启动内置协议端（已经在跑/等扫码就直接用）；登录好了 ready 事件会重建这个运行实例
        await llbot.start({ wsPort: cfg.builtinWsPort, webuiPort: cfg.builtinWebuiPort, token, botQQ: cfg.botQQ || '', headless: !!cfg.headless });
        const conn = llbot.connection();
        cfg = { ...cfg, transport: 'ws-forward', wsUrl: conn.wsUrl, token: conn.token || token };
      } else {
        cfg = { ...cfg, token };
      }
    }
    if (factories[id]) return factories[id]({ daughter: d, config: cfg });
    if (id === 'qq') return new QQOneBot({ daughter: d, log: pluginLog, config: cfg });
    if (id === 'wechat' && cfg.mode === 'hook') {
      const ch = new WechatChannel({
        daughter: d,
        log: (m) => log('warn', m),
        config: { ownerWxid: cfg.ownerWxid || '', whitelist: { private: cfg.private || [], groups: cfg.groups || [] }, server: { host: '127.0.0.1', port: cfg.port || 11229, path: '/ws', token: '' } },
      });
      return ch;
    }
    if (id === 'wechat') {
      return new WechatILink({
        daughter: d,
        log: pluginLog,
        renderQr,
        state: jsonFile(path.join(dataDir, 'wechat', 'state.json')),
        token: { get: () => secrets.read(secretName('wechat', 'botToken')), set: (v) => secrets.save(secretName('wechat', 'botToken'), v) },
      });
    }
    if (id === 'douyin') {
      if (!electron) throw new Error('这个运行环境不能开浏览器窗口');
      return new Douyin({ daughter: d, electron, log: pluginLog, config: cfg, state: jsonFile(path.join(dataDir, 'douyin', 'state.json')) });
    }
    throw new Error('没有这个插件');
  }

  async function startOne(id) {
    await stopOne(id);
    let r;
    try {
      r = await create(id);
    } catch (err) {
      ev.emit('status', id, { state: 'error', lastError: err.message });
      throw err;
    }
    runtimes.set(id, r);
    r.on('status', () => ev.emit('status', id, runtimeInfo(id)));
    await r.start();
    ev.emit('status', id, runtimeInfo(id));
  }

  async function stopOne(id) {
    const r = runtimes.get(id);
    if (!r) return;
    runtimes.delete(id);
    await r.stop().catch((err) => log('warn', `[plugins] 停止 ${id} 出错：${err.message}`));
    ev.emit('status', id, runtimeInfo(id));
  }

  async function setEnabled(id, on) {
    const inst = installedOf()[id];
    if (!inst) throw new Error('还没安装');
    if (on) {
      await startOne(id); // 起不来（比如没填 QQ 号）就不记成打开
      writeInstalled(id, { ...inst, enabled: true });
    } else {
      writeInstalled(id, { ...inst, enabled: false });
      await stopOne(id);
      // QQ 关掉时内置协议端也跟着停（它拉起的 QQ 不自动关，界面上提示）
      if (id === 'qq') await llbot.stop().catch((err) => log('warn', `[llbot] 停止出错：${err.message}`));
    }
    return list();
  }

  async function saveConfig(id, values) {
    const res = registry.validate(String(id), values || {});
    if (!res.ok) return { ok: false, errors: res.errors, list: list() };
    const s = raw();
    s.channels = { ...(s.channels || {}), [id]: res.values };
    store.save('settings', s);
    // 开着的插件按新设置重启
    if (installedOf()[id]?.enabled) await startOne(id).catch((err) => log('warn', `[plugins] ${id} 按新设置重启失败：${err.message}`));
    return { ok: true, list: list() };
  }

  /** 插件自己的动作：微信扫码、抖音登录和刷、QQ 重连 / 测试发送 / 探测本机协议端 / 从文件夹导入 */
  async function action(id, name, arg) {
    const allowed = { qq: ['reconnect', 'test-send', 'detect', 'import', 'builtin-install', 'builtin-start', 'builtin-stop', 'builtin-webui', 'builtin-logs'], wechat: ['login', 'cancel-login', 'logout'], douyin: ['login', 'watch', 'show', 'logout'] }[id] || [];
    if (!allowed.includes(name)) throw new Error('没有这个操作');
    // 探测本机协议端：配置的时候就要用，插件没打开也能探
    if (name === 'detect') {
      const cfg = configOf(id);
      const token = (await secrets.read(secretName(id, 'token'))) || '';
      return { found: await detectImpl({ token, skip: [cfg.reversePort, cfg.postPort] }) };
    }
    // 从文件夹导入协议端设置：也是配置时用的，不用先打开插件。返回值和日志里都不带令牌原文
    if (name === 'import') {
      const found = importFromFolder(String(arg || ''));
      if (!found || !found.options.length) throw new Error('这个文件夹里没找到 OneBot 协议端的设置（支持 SnowLuma / NeroNet / LuckyLilliaBot / NapCat 的目录）');
      const best = found.options[0]; // 推荐顺序：正向 WS > HTTP > 反向 WS
      const cfg = { ...configOf(id), provider: 'external', transport: best.transport };
      if (best.transport === 'ws-forward') cfg.wsUrl = best.url;
      else if (best.transport === 'http') cfg.httpUrl = best.url;
      else if (best.transport === 'ws-reverse') {
        try { cfg.reversePort = Number(new URL(best.url).port) || cfg.reversePort; } catch { /* 地址不对就保持原端口 */ }
      }
      const s = raw();
      s.channels = { ...(s.channels || {}), [id]: cfg };
      store.save('settings', s);
      if (best.token) await secrets.save(secretName(id, 'token'), best.token);
      if (installedOf()[id]?.enabled) await startOne(id).catch((err) => log('warn', `[plugins] ${id} 按导入的设置重启失败：${err.message}`));
      log('info', `[plugins] 从 ${found.kind} 导入了 QQ 协议端设置（${best.transport} ${best.url}）`);
      return {
        imported: {
          kind: found.kind,
          selfId: found.selfId,
          file: found.file,
          transport: best.transport,
          url: best.url,
          tokenSet: !!best.token,
          options: found.options.map((o) => ({ transport: o.transport, url: o.url, tokenSet: !!o.token })),
        },
      };
    }
    // 内置协议端 LuckyLilliaBot 的动作：下载（带进度）、启动、停止、打开管理界面、查看日志。都不用先打开 QQ 插件
    if (name === 'builtin-install') {
      const info = await llbot.install((p) => ev.emit('progress', { id: 'qq', key: 'llbot', ...p }));
      return { builtin: info };
    }
    if (name === 'builtin-start') {
      const cfg = configOf(id);
      const token = (await secrets.read(secretName(id, 'token'))) || '';
      const info = await llbot.start({ wsPort: cfg.builtinWsPort, webuiPort: cfg.builtinWebuiPort, token, botQQ: cfg.botQQ || '', headless: !!cfg.headless, confirmQQ: !!(arg && arg.confirmQQ) });
      return { builtin: info };
    }
    if (name === 'builtin-stop') {
      await llbot.stop();
      return { builtin: llbot.info() };
    }
    if (name === 'builtin-webui') {
      if (!electron?.shell) throw new Error('这个运行环境打不开浏览器');
      electron.shell.openExternal(llbot.info().webui);
      return { builtin: llbot.info() };
    }
    if (name === 'builtin-logs') {
      if (!electron?.shell) throw new Error('这个运行环境打不开文件夹');
      electron.shell.showItemInFolder(llbot.info().logFile);
      return { builtin: llbot.info() };
    }
    const r = runtimes.get(id);
    if (!r) throw new Error('先打开这个插件');
    if (name === 'reconnect') {
      await startOne(id);
      return runtimeInfo(id);
    }
    if (name === 'test-send') {
      if (typeof r.testSend !== 'function') throw new Error('这个插件不支持测试发送');
      await r.testSend(arg || {});
      return runtimeInfo(id);
    }
    if (name === 'login') {
      if (typeof r.login !== 'function') throw new Error('本机 Hook 模式不用扫码');
      await r.login();
    } else if (name === 'cancel-login') r.cancelLogin();
    else if (name === 'logout') await r.logout();
    else if (name === 'watch') r.watch().catch((err) => log('warn', `[douyin] ${err.message}`));
    else if (name === 'show') r.showWindow();
    return runtimeInfo(id);
  }

  /** 开机：把已经打开的插件跑起来 */
  async function startAll() {
    for (const [id, inst] of Object.entries(installedOf())) {
      if (!inst.enabled || !registry.byId(id)) continue;
      await startOne(id).catch((err) => log('warn', `[plugins] ${id} 没能启动：${err.message}`));
    }
  }

  async function stopAll() {
    await Promise.all([...runtimes.keys()].map((id) => stopOne(id)));
  }

  /** 她主动找主人：发到每个打开了、并且允许主动消息的聊天插件 */
  function sendOwner(text) {
    const out = [];
    for (const [id, r] of runtimes) {
      if (typeof r.sendOwner !== 'function' || configOf(id).proactive === false) continue;
      out.push(
        r.sendOwner(text).catch((err) => log('warn', `[${id}] 主动消息失败：${err.message}`)),
      );
    }
    return Promise.all(out);
  }

  /** 令牌：生成、手动设置、读出来复制（界面拿不到明文，复制由主进程写剪贴板） */
  async function secret(id, act, val) {
    const def = registry.byId(id);
    if (!def?.secret) return { ok: false };
    const name = secretName(id, def.secret.key);
    if (act === 'generate') {
      await secrets.save(name, crypto.randomBytes(24).toString('base64url').slice(0, 32));
      if (installedOf()[id]?.enabled) await startOne(id).catch(() => {});
      return { ok: true };
    }
    if (act === 'set') {
      const next = String(val || '').trim();
      if (!next) return { ok: false };
      await secrets.save(name, next);
      if (installedOf()[id]?.enabled) await startOne(id).catch(() => {});
      return { ok: true };
    }
    if (act === 'read') {
      const v = await secrets.read(name);
      return v ? { ok: true, value: v } : { ok: false };
    }
    return { ok: false };
  }

  return {
    list,
    install,
    uninstall,
    setEnabled,
    saveConfig,
    action,
    startAll,
    stopAll,
    sendOwner,
    secret,
    runtimeInfo,
    on: (name, fn) => ev.on(name, fn),
  };
}

module.exports = { createPluginManager, jsonFile, qrSvg };
