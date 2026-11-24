// 开发用：用 Electron 依次截下三个界面，输出到 apps/desktop/.shots/。
// 数据目录用系统临时目录，不会碰到你自己的存档。

const { spawn } = require('child_process');
const path = require('path');
const fs = require('fs');

const electron = require('electron');
const root = path.resolve(__dirname, '..');
const out = path.join(root, '.shots');
const data = path.join(root, '.shots-data');
fs.mkdirSync(out, { recursive: true });

const env = { ...process.env };
delete env.ELECTRON_RUN_AS_NODE; // 有些终端（比如被包装过的 Agent 环境）会设这个变量，Electron 会退化成纯 Node

const args = ['.'];
// 无显卡/远程桌面环境可以用 DFY_DISABLE_GPU=1 跑通截图
if (process.env.DFY_DISABLE_GPU) args.push('--disable-gpu', '--no-sandbox');

// DFY_SHOT_PREVIEW=1：插件页的一组截图（总览、安装中、各插件详情页、打开以后的状态），不截别的页面。
// 不会去连真的 QQ、微信、抖音：安装时只查一下域名，QQ 连本机的 OneBot（没开就显示“等待连接”），微信、抖音不点登录。
const set = `const set = (k, v) => { const i = document.querySelector('[data-field="' + k + '"]'); i.value = v; i.dispatchEvent(new Event('input')); };`;
const PREVIEW_SCENES = [
  {
    name: '01-插件页总览',
    // 隐藏窗口只在截屏时才推进动画，截图时关掉动画
    js: `document.head.insertAdjacentHTML('beforeend', '<style>*{animation:none!important;transition:none!important}</style>'); window.__channelOpen(null)`,
  },
  { name: '02-QQ安装中', wait: 500, js: `document.querySelector('[data-install="qq"]').click()` },
  { name: '03-QQ详情-刚装好', wait: 2200, js: `1` },
  { name: '04-QQ详情-填错了', js: `(async () => { ${set} set('ownerQQ', '1234'); set('groups', '10001, abc'); document.querySelector('[data-save]').click(); })()` },
  {
    name: '05-QQ详情-打开以后',
    wait: 2500,
    js: `(async () => { ${set} set('ownerQQ', '12345678'); set('groups', '10001，20002'); document.querySelector('[data-save]').click();
      await new Promise((r) => setTimeout(r, 500)); const sw = document.querySelector('[data-enable]'); sw.checked = true; sw.dispatchEvent(new Event('change')); })()`,
  },
  {
    name: '05b-QQ详情-其他协议端',
    wait: 500,
    js: `(() => { const r = document.querySelector('input[name="qq-provider"][value="external"]'); r.checked = true; r.dispatchEvent(new Event('change')); })()`,
  },
  {
    name: '05c-QQ详情-HTTP方式',
    wait: 500,
    js: `(() => { const r = document.querySelector('input[name="qq-transport"][value="http"]'); r.checked = true; r.dispatchEvent(new Event('change')); })()`,
  },
  {
    name: '05d-QQ详情-只听不回',
    wait: 500,
    js: `(() => { const c = document.querySelector('[data-field="listenOnly"]'); c.checked = true; c.dispatchEvent(new Event('change')); document.querySelector('[data-save]').click(); })()`,
  },
  { name: '06-微信详情-没装', js: `window.__channelOpen('wechat')` },
  { name: '07-微信安装中', wait: 600, js: `document.querySelector('[data-install="wechat"]').click()` },
  { name: '08-微信详情-打开以后', wait: 3000, js: `(async () => { await new Promise((r) => setTimeout(r, 1500)); const sw = document.querySelector('[data-enable]'); sw.checked = true; sw.dispatchEvent(new Event('change')); })()` },
  { name: '09-抖音详情-打开以后', wait: 3500, js: `(async () => { window.__channelOpen('douyin'); await new Promise((r) => setTimeout(r, 300)); document.querySelector('[data-install="douyin"]').click(); await new Promise((r) => setTimeout(r, 2200)); const sw = document.querySelector('[data-enable]'); sw.checked = true; sw.dispatchEvent(new Event('change')); })()` },
  { name: '10-B站详情', js: `window.__channelOpen('bilibili')` },
  { name: '11-插件页总览-装好以后', js: `document.querySelector('[data-back]').click()` },
];
const preview = process.env.DFY_SHOT_PREVIEW === '1';
if (preview) fs.rmSync(data, { recursive: true, force: true }); // 每次从“还没设置”开始
fs.mkdirSync(data, { recursive: true });

const child = spawn(electron, args, {
  cwd: root,
  env: {
    ...env,
    DFY_SHOT: out,
    DFY_DATA_DIR: data,
    DFY_SHOT_VIEWS: preview ? 'explore/platforms' : process.env.DFY_SHOT_VIEWS || '',
    DFY_SHOT_SCENES: preview ? JSON.stringify(PREVIEW_SCENES) : process.env.DFY_SHOT_SCENES || '',
    DFY_SHOT_SAY: process.env.DFY_SHOT_SAY || '',
  },
  stdio: 'inherit',
});
child.on('exit', (code) => {
  if (code === 0) console.log(`截图输出到 ${out}`);
  process.exit(code ?? 0);
});
