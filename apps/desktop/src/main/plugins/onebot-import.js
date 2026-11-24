// “从文件夹导入”：读本机 OneBot 协议端的设置，用户不用自己去翻地址和令牌。
//
// 认识四种目录结构：
//   SnowLuma / NeroNet：<根>/config/onebot_<QQ>.json（或 data/config/），{"networks": {httpServers, httpClients, wsServers, wsClients}}
//   LuckyLilliaBot：  <根>/bin/llbot/data/config_<QQ>.json（登录前是 default_config.json），{"ob11": {"connect": [...]}}
//   NapCat：          <根>/config/onebot11_<QQ>.json，{"network": {httpServers, websocketServers, websocketClients, httpClients}}
//
// 读法参考了 qq-bridge 的 src/snowluma-conn.js（MIT，Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors）：
// 按账号分文件、HTTP 和 WebSocket 的令牌各是一份、只认本机地址。这里按大肥鱼的统一结构重写，没有整段复制。
//
// 返回 { kind, selfId, file, options: [{ transport, url, token }] }，推荐顺序：正向 WS > HTTP > 反向 WS。
// 注意：options 里带令牌原文，只给主进程存 secrets 用；给界面和日志之前必须去掉（manager 的 import 动作负责）。

const fs = require('fs');
const path = require('path');

const LOCAL_HOSTS = ['127.0.0.1', 'localhost', '0.0.0.0', '::1', '[::1]', undefined, null, ''];
const isLocal = (e) => e && LOCAL_HOSTS.includes(e.host);
const loopback = (host) => (!host || host === '0.0.0.0' || host === '::1' || host === '[::1]' ? '127.0.0.1' : host);
const RANK = { 'ws-forward': 0, http: 1, 'ws-reverse': 2 };

function readJson(file) {
  try {
    let text = fs.readFileSync(file, 'utf8');
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1); // Windows 上的配置文件可能带 BOM
    return JSON.parse(text);
  } catch {
    return null;
  }
}

/** 目录里符合正则的最新一个文件（多个账号时取最近改过的） */
function newestMatching(dir, re) {
  let files = [];
  try {
    files = fs.readdirSync(dir).filter((f) => re.test(f));
  } catch {
    return null;
  }
  if (!files.length) return null;
  return files.map((f) => path.join(dir, f)).sort((a, b) => fs.statSync(b).mtimeMs - fs.statSync(a).mtimeMs)[0];
}

const selfIdOf = (file) => (path.basename(file).match(/(?:onebot(?:11)?|config)_(\d+)\.json/) || [])[1] || null;
const sortOptions = (options) => options.sort((a, b) => RANK[a.transport] - RANK[b.transport]);
const pathSuffix = (p) => (p && p !== '/' ? String(p).replace(/\/$/, '') : '');

/** SnowLuma / NeroNet：networks.wsServers / httpServers / wsClients，令牌字段叫 accessToken */
function fromNetworks(j, file, folder) {
  const n = j.networks || {};
  const options = [];
  for (const e of n.wsServers || []) {
    if (!isLocal(e) || !e.port || e.enable === false) continue;
    options.push({ transport: 'ws-forward', url: `ws://${loopback(e.host)}:${e.port}${pathSuffix(e.path)}`, token: String(e.accessToken || '') });
  }
  for (const e of n.httpServers || []) {
    if (!isLocal(e) || !e.port || e.enable === false) continue;
    options.push({ transport: 'http', url: `http://${loopback(e.host)}:${e.port}${pathSuffix(e.path)}`, token: String(e.accessToken || '') });
  }
  for (const e of n.wsClients || []) {
    if (!e.url || e.enable === false) continue;
    options.push({ transport: 'ws-reverse', url: String(e.url), token: String(e.accessToken || '') });
  }
  return { kind: /neronet/i.test(folder || '') ? 'neronet' : 'snowluma', selfId: selfIdOf(file), file, options: sortOptions(options) };
}

/** LuckyLilliaBot：ob11.connect[]，type = ws / ws-reverse / http / http-post，令牌字段叫 token */
function fromLLBot(j, file) {
  const options = [];
  for (const c of j.ob11?.connect || []) {
    if (!c || c.enable === false) continue;
    const token = String(c.token || '');
    if (c.type === 'ws' && c.port) options.push({ transport: 'ws-forward', url: `ws://127.0.0.1:${c.port}`, token });
    else if (c.type === 'http' && c.port) options.push({ transport: 'http', url: `http://127.0.0.1:${c.port}`, token });
    else if (c.type === 'ws-reverse' && c.url) options.push({ transport: 'ws-reverse', url: String(c.url), token });
    // http-post 是协议端往别处上报，不是我们能连的接口，跳过
  }
  return { kind: 'llbot', selfId: selfIdOf(file), file, options: sortOptions(options) };
}

/** NapCat：network.websocketServers / httpServers / websocketClients，令牌字段叫 token */
function fromNapCat(j, file) {
  const n = j.network || {};
  const options = [];
  for (const e of n.websocketServers || []) {
    if (!isLocal(e) || !e.port || e.enable === false) continue;
    options.push({ transport: 'ws-forward', url: `ws://${loopback(e.host)}:${e.port}${pathSuffix(e.path)}`, token: String(e.token || '') });
  }
  for (const e of n.httpServers || []) {
    if (!isLocal(e) || !e.port || e.enable === false) continue;
    options.push({ transport: 'http', url: `http://${loopback(e.host)}:${e.port}${pathSuffix(e.path)}`, token: String(e.token || '') });
  }
  for (const e of n.websocketClients || []) {
    if (!e.url || e.enable === false) continue;
    options.push({ transport: 'ws-reverse', url: String(e.url), token: String(e.token || '') });
  }
  return { kind: 'napcat', selfId: selfIdOf(file), file, options: sortOptions(options) };
}

/** 读一个配置文件：按内容形状认出是哪种协议端 */
function readConfigFile(file, folder = '') {
  const j = readJson(file);
  if (!j) return null;
  if (j.networks) return fromNetworks(j, file, folder);
  if (j.ob11) return fromLLBot(j, file);
  if (j.network) return fromNapCat(j, file);
  return null;
}

/**
 * 用户选的文件夹 → 找协议端配置。依次试：
 *   SnowLuma/NeroNet 的 config/、data/config/；LLBot 的 bin/llbot/data/；NapCat 的 config/；
 *   文件夹本身就是 config 目录的情况。返回统一结构（带令牌，只给主进程用）或 null。
 */
function importFromFolder(folder) {
  if (!folder || !fs.existsSync(folder)) return null;
  const spots = [
    [path.join(folder, 'config'), /^onebot_\d+\.json$/],
    [path.join(folder, 'data', 'config'), /^onebot_\d+\.json$/],
    [path.join(folder, 'bin', 'llbot', 'data'), /^config_\d+\.json$/],
    [path.join(folder, 'bin', 'llbot', 'data'), /^default_config\.json$/],
    [path.join(folder, 'config'), /^onebot11_\d+\.json$/],
    [folder, /^onebot_\d+\.json$/],
    [folder, /^onebot11_\d+\.json$/],
    [folder, /^config_\d+\.json$/],
    [folder, /^default_config\.json$/],
  ];
  for (const [dir, re] of spots) {
    const file = newestMatching(dir, re);
    if (!file) continue;
    const r = readConfigFile(file, folder);
    if (r && r.options.length) return r;
  }
  return null;
}

module.exports = { importFromFolder, readConfigFile, selfIdOf };