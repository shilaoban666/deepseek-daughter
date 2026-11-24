// 发现探索 › 平台插件：她能住进的地方。
// 卡片上的“+”是安装（进度条显示安装的每一步），装好以后自动进详情页：打开开关、登录或扫码、填设置。
// 平台清单、校验规则、安装和运行都在主进程（src/main/channels/registry.js、src/main/plugins/），界面完全照它画。

import { esc } from '../util.js';
import { lead } from './ui.js';
import * as kernel from './kernel.js';

/** 运行状态 → 人话 */
const STATE_TEXT = {
  stopped: '没打开',
  connecting: '连接中…',
  online: '已连接',
  waiting: '等待连接…',
  error: '出错了',
  'logged-out': '需要登录',
  qr: '等你扫码',
  scanned: '已扫码，等你在手机上确认',
  stale: '登录失效，需要重新扫码',
  idle: '已登录 · 空闲',
  watching: '正在刷',
  'needs-check': '需要你看一下',
  installing: '安装中…',
  disabled: '没打开',
  'not-installed': '还没下载',
  downloading: '下载中…',
  starting: '启动中…',
  ready: '已登录',
  stopping: '停止中…',
};
const STATE_CLASS = { online: 'online', ready: 'online', idle: 'online', watching: 'online', connecting: 'connecting', installing: 'connecting', downloading: 'connecting', starting: 'connecting', stopping: 'connecting', waiting: 'connecting', qr: 'connecting', scanned: 'connecting', error: 'error', stale: 'error', 'needs-check': 'error', 'logged-out': 'saved', 'not-installed': 'saved' };

let platforms = null; // 主进程给的清单
let loading = null;
let detailId = null; // 打开的详情页
const drafts = {}; // 还没保存的输入：页面每次心跳都会重画，不能把用户刚输入的弄丢
const errors = {}; // 每个平台每个字段的错误
const progress = {}; // 安装进度 {id: {index,total,label,pct,error}}
let qqDetected = null; // 探测到的本机协议端列表
let qqDetecting = false;
let qqTestDraft = { kind: 'private', target: '', text: '你好，这是一条测试消息' };
let qqAgoTimer = null;
let subscribed = false;
let currentEl = null, currentCtx = null;

const byId = (id) => platforms?.find((p) => p.id === id);
const draftOf = (p) =>
  (drafts[p.id] ||= Object.fromEntries(Object.entries(p.values).map(([k, v]) => [k, Array.isArray(v) ? v.join(', ') : v])));

function statusOf(p) {
  if (progress[p.id] && !progress[p.id].error && !progress[p.id].done) return { key: 'installing', text: '安装中…' };
  if (p.status === 'planned') return { key: 'planned', text: `未开放 · ${p.stage}` };
  if (p.status === 'available') return { key: 'off', text: '还没安装' };
  if (!p.enabled) return { key: 'off', text: '已安装 · 没打开' };
  const st = p.runtime?.state || 'stopped';
  let text = STATE_TEXT[st] || st;
  if (p.id === 'qq' && st === 'online' && p.runtime.self?.user_id) text = `已连接 · ${p.runtime.self.nickname || ''}（${p.runtime.self.user_id}）`;
  if (p.id === 'douyin' && st === 'watching' && p.runtime.current) text = `正在看：${p.runtime.current.title.slice(0, 18)}`;
  if (st === 'error' && p.runtime?.lastError) text = `出错了：${p.runtime.lastError}`;
  return { key: STATE_CLASS[st] || 'saved', text };
}

// ---------- 列表页 ----------
function progressBar(id) {
  const pr = progress[id];
  if (!pr) return '';
  return `<span class="plug-prog${pr.error ? ' bad' : ''}" data-prog="${esc(id)}"><span class="plug-prog-t">${esc(pr.error ? `安装失败：${pr.error}` : `${pr.label}（${Math.min(pr.index + 1, pr.total)}/${pr.total}）`)}</span><span class="plug-prog-bar"><i style="width:${pr.error ? 100 : pr.pct}%"></i></span></span>`;
}

function card(p) {
  const st = statusOf(p);
  const ready = p.availability === 'ready';
  const installing = st.key === 'installing';
  const badge = p.status === 'planned' ? `<span class="plat-badge later">${esc(p.stage)}</span>` : p.installed ? `<span class="plat-badge saved">✓ 已安装</span>` : '';
  // 安装中不显示“+”，进度条占满那一行
  const plus = ready && !p.installed && !installing ? `<button class="plug-add" data-install="${esc(p.id)}" aria-label="安装${esc(p.name)}" title="安装">+</button>` : '';
  const go = p.status === 'planned' ? '看看她会做什么' : p.installed ? (p.enabled ? '查看和设置' : '打开它') : '点 + 安装';
  return `<div class="plat-card${ready ? ' feat' : ' later'}" role="button" tabindex="0" data-open="${esc(p.id)}" style="--pc:${p.color}" aria-label="${esc(p.name)}：${esc(st.text)}">
    <span class="plat-mark" style="background:${p.color}">${esc(p.mark)}</span>
    <span class="plat-body"><b>${esc(p.name)}</b><span class="plat-st st-${st.key}">${['installing', 'connecting'].includes(st.key) ? '<i class="dot"></i>' : ''}${esc(st.text)}</span><span class="dim sm">${esc(p.desc)}</span>
      ${ready ? `<span class="plat-does">${p.does.slice(0, 3).map((x) => `<i>${esc(x)}</i>`).join('')}</span>` : ''}
      ${progressBar(p.id) || `<span class="plat-go">${go} ›</span>`}</span>
    ${badge}${plus}
  </div>`;
}

function page() {
  const installed = platforms.filter((p) => p.installed).length;
  const ready = platforms.filter((p) => p.availability === 'ready' && !p.installed).length;
  const planned = platforms.filter((p) => p.availability === 'planned').length;
  const group = (g, title) => `<div class="plat-group"><div class="plat-group-t">${title}</div><div class="plat-grid">${platforms.filter((p) => p.group === g).map(card).join('')}</div></div>`;
  return (
    lead('她能住进的地方', '点卡片上的 + 安装，装好以后在详情页登录、设置') +
    `<div class="p plat-hero">
      <div class="stats plat-stats"><div class="stat"><b class="ok">${installed}</b><span>已安装</span></div><div class="stat"><b>${ready}</b><span>可以安装</span></div><div class="stat"><b class="dim">${planned}</b><span>以后开放</span></div></div>
      <div class="plat-road">${[['v0.3', '插件页、设置', 'done'], ['现在 v0.4', 'QQ、微信、抖音', 'next'], ['阶段 4', 'B 站、小说', ''], ['阶段 5', '小红书、X、YouTube', '']].map(([t, d, c]) => `<div class="road-step ${c}"><i></i><b>${t}</b><span>${d}</span></div>`).join('')}</div>
      <div class="plat-hero-foot">${kernel.kernelLine(kernel.kernelStatus())}<span class="dim sm">每个平台都连着她的同一个生命核心，她在哪里说话都是同一个她。</span></div>
    </div>` +
    group('chat', '聊天') +
    group('content', '内容')
  );
}

// ---------- 详情页 ----------
function field(p, f) {
  const d = draftOf(p);
  if (f.when && !Object.entries(f.when).every(([k, v]) => d[k] === v)) return '';
  const err = errors[p.id]?.[f.key];
  const id = `ch-${p.id}-${f.key}`;
  const errHtml = `<div class="field-err" id="${id}-err" ${err ? '' : 'hidden'}>${esc(err || '')}</div>`;
  const hintText = f.hint
    ? f.hint.replace('{reversePort}', d.reversePort || f.default || 8643).replace('{postPort}', d.postPort || f.default || 8644)
    : '';
  const hintUrl = hintText.match(/https?:\/\/\S+|wss?:\/\/\S+/)?.[0] || '';
  const hintHtml = hintText
    ? `<div class="dim sm plug-hint">${esc(hintText)}${hintUrl ? ` <button type="button" class="link" data-copy-text="${esc(hintUrl)}">复制</button>` : ''}</div>`
    : '';
  if (f.type === 'bool') {
    return `<label class="toggle"><input type="checkbox" id="${id}" data-field="${f.key}" ${d[f.key] ? 'checked' : ''}><span>${esc(f.label)}</span></label>${hintHtml}`;
  }
  if (f.type === 'choice') {
    return `<label class="field" for="${id}"><span>${esc(f.label)}</span><select id="${id}" data-field="${f.key}">${f.options.map(([k, label]) => `<option value="${esc(k)}" ${d[f.key] === k ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>${hintHtml}`;
  }
  const value = d[f.key] ?? '';
  const numeric = ['port', 'digits', 'int'].includes(f.type);
  return `<label class="field" for="${id}"><span>${esc(f.label)}${f.required ? ' <em>必填</em>' : ''}</span>
    <input id="${id}" data-field="${f.key}" value="${esc(value)}" placeholder="${esc(f.placeholder || (f.default != null && typeof f.default !== 'boolean' ? String(f.default) : ''))}" ${numeric ? 'inputmode="numeric"' : ''} autocomplete="off" aria-describedby="${id}-err" aria-invalid="${err ? 'true' : 'false'}"></label>${hintHtml}${errHtml}`;
}

function guideHtml(p) {
  const d = draftOf(p);
  const steps = (p.id === 'wechat' && d.mode === 'hook' ? p.hookGuide : p.guide) || [];
  if (!steps.length) return '';
  const port = d.port || 11229;
  const items = steps
    .map((g) => {
      const text = typeof g === 'string' ? g : g.text;
      const link = typeof g === 'object' && g.link ? ` <button class="link" data-ext="${esc(g.link.url)}">${esc(g.link.label)}</button>` : '';
      return `<li>${esc(text.replace('{port}', port))}${link}</li>`;
    })
    .join('');
  return `<section class="dr-sec"><h4>接入步骤</h4><ol class="guide">${items}</ol></section>`;
}

const btn = (act, label, cls = 'btn') => `<button class="${cls}" data-act="${esc(act)}">${esc(label)}</button>`;

/** 连接面板：插件运行时的实时状态和动作。状态变化时只重画这一块 */
function livePanel(p) {
  if (!p.installed) return '';
  if (!p.enabled) return `<div class="plug-live-empty">打开右上角的开关，她就会住进${esc(p.name)}。</div>`;
  const r = p.runtime || { state: 'stopped' };
  const st = statusOf(p);
  const head = `<div class="plug-live-st plat-st st-${st.key}">${['connecting', 'installing'].includes(st.key) ? '<i class="dot"></i>' : ''}${esc(st.text)}</div>`;
  const err = r.lastError && st.key !== 'error' ? `<div class="dr-error">${esc(r.lastError)}</div>` : '';
  const counts = r.counts ? `<div class="plug-counts"><span>收到 <b>${r.counts.received}</b></span><span>回复 <b>${r.counts.replied}</b></span><span>只记下 <b>${r.counts.ignored}</b></span></div>` : '';
  let body = '';
  if (p.id === 'qq') {
    body = `${counts}<div class="btns">${btn('reconnect', '重新连接')}</div>`;
  } else if (p.id === 'wechat' && p.values.mode !== 'hook') {
    if (r.qr) {
      body = `<div class="plug-qr"><div class="plug-qr-img">${r.qr.svg}</div><div><b>${r.state === 'scanned' ? '已扫码，请在手机上点“确认”' : '用你的微信扫这个码'}</b><div class="dim sm">二维码几分钟后会过期，过期会自动换一张。</div><div class="btns">${btn('cancel-login', '取消')}</div></div></div>`;
    } else if (r.bound && r.state !== 'stale') {
      body = `${counts}<div class="btns">${btn('logout', '退出登录')}</div>`;
    } else {
      body = `<div class="btns">${btn('login', r.state === 'stale' ? '重新扫码' : '扫码登录', 'primary')}</div>`;
    }
  } else if (p.id === 'douyin') {
    const next = r.nextAt ? new Date(r.nextAt) : null;
    const watched = (r.watched || [])
      .slice(0, 8)
      .map((v) => `<li><a class="link" data-ext="${esc(v.url)}">${esc(v.title)}</a><span class="dim sm">${esc(v.author || '')}${v.tags?.length ? ` · ${esc(v.tags.slice(0, 3).join('、'))}` : ''}</span></li>`)
      .join('');
    body = r.loggedIn
      ? `<div class="plug-counts"><span>今天刷了 <b>${r.sessionsToday || 0}</b> 次</span>${next ? `<span>下次 <b>${String(next.getHours()).padStart(2, '0')}:${String(next.getMinutes()).padStart(2, '0')}</b></span>` : ''}</div>
        <div class="btns">${r.state === 'watching' ? '' : btn('watch', '现在去刷', 'primary')}${btn('show', '打开窗口看看')}${btn('logout', '退出抖音')}</div>
        ${watched ? `<h5 class="plug-sub">她最近看的</h5><ul class="plug-watched">${watched}</ul>` : '<div class="dim sm">还没看过，等她去刷，或者点“现在去刷”。</div>'}`
      : `<div class="btns">${btn('login', '登录抖音', 'primary')}</div><div class="dim sm">会打开一个抖音窗口，用抖音 App 扫码，登录好关掉窗口就行。</div>`;
  } else {
    body = counts;
  }
  const log = r.log?.length ? `<details class="plug-log" data-k="log-${p.id}"><summary>最近日志</summary><pre class="dr-log">${esc(r.log.join('\n'))}</pre></details>` : '';
  return head + err + body + log;
}

function headAction(p) {
  if (p.availability !== 'ready') return `<span class="plat-badge later">${esc(p.stage)}开放</span>`;
  if (!p.installed) {
    const pr = progress[p.id];
    if (pr && !pr.error && !pr.done) return progressBar(p.id);
    return `${pr?.error ? progressBar(p.id) : ''}<button class="primary" data-install="${esc(p.id)}">+ 安装</button>`;
  }
  return `<label class="switch" title="${p.enabled ? '关掉' : '打开'}"><input type="checkbox" data-enable ${p.enabled ? 'checked' : ''}><span></span><b>${p.enabled ? '已打开' : '没打开'}</b></label>`;
}

// ---------- QQ 专属详情页（对照 qq-bridge 控制台结构） ----------
const splitListUi = (v) => String(Array.isArray(v) ? v.join(',') : v ?? '').split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);
const qqAgoText = (ts) => (ts ? `最近一次收到事件：${Math.max(0, Math.floor((Date.now() - ts) / 1000))} 秒前` : '还没收到上游事件');
const ACT_TAG = { in: '收到', out: '回复', ignored: '只记下', blocked: '拦下', conn: '连接', error: '出错' };

function qqOverviewHtml(p) {
  const r = p.runtime || { state: 'stopped' };
  const st = p.enabled ? statusOf(p) : { key: 'off', text: '没打开' };
  const c = r.counts || { received: 0, replied: 0, ignored: 0, blocked: 0 };
  const impl = r.impl?.name
    ? `${r.impl.name}${r.impl.version ? ` ${r.impl.version}` : ''}`
    : (draftOf(p).provider === 'builtin' ? '内置 LuckyLilliaBot' : '其他协议端');
  const selfText = r.self?.user_id ? `${r.self.nickname || '小号'}（${r.self.user_id}）` : '还没连上';
  return `<div class="qq-cards">
    <div class="p qq-card">
      <div class="qq-card-k">连接</div>
      <div class="plat-st st-${st.key}">${['connecting', 'installing'].includes(st.key) ? '<i class="dot"></i>' : ''}${esc(st.text)}</div>
      <div class="dim sm qq-mono">${esc(r.endpoint || '保存并打开开关后开始连接')}</div>
      ${r.lastError && st.key !== 'error' ? `<div class="dr-error">${esc(r.lastError)}</div>` : ''}
    </div>
    <div class="p qq-card">
      <div class="qq-card-k">协议端</div>
      <div class="qq-card-v">${esc(impl)}</div>
      <div class="dim sm" data-qq-ago="${r.lastEventAt || 0}">${esc(qqAgoText(r.lastEventAt))}</div>
    </div>
    <div class="p qq-card">
      <div class="qq-card-k">登录的 QQ</div>
      <div class="qq-card-v">${esc(selfText)}</div>
      <div class="dim sm">${p.enabled ? (r.state === 'online' ? '运行正常 · 接收中' : '等待协议端就绪') : '打开右上角开关后登录'}</div>
    </div>
    <div class="p qq-card">
      <div class="qq-card-k">今天</div>
      <div class="qq-counts">
        <span>收到 <b>${c.received || 0}</b></span>
        <span>回复 <b>${c.replied || 0}</b></span>
        <span>只记下 <b>${c.ignored || 0}</b></span>
        <span>拦下 <b>${c.blocked || 0}</b></span>
      </div>
    </div>
  </div>`;
}

function qqBuiltinLiveHtml(p) {
  const b = p.runtime?.builtin || { state: 'not-installed', installed: false, license: 'GPL-2.0', repo: 'https://github.com/LLOneBot/LuckyLilliaBot' };
  const pr = progress['qq-llbot'];
  if (pr && !pr.error && !pr.done) {
    return `<div class="plug-prog" data-prog="qq-llbot"><span class="plug-prog-t">${esc(pr.label || '下载中…')}</span><span class="plug-prog-bar"><i style="width:${pr.pct}%"></i></span></div>`;
  }
  if (!b.installed) {
    const err = pr?.error ? `<div class="dr-error">${esc(pr.error)}</div>` : '';
    return `${err}
      <div class="dim sm">大小 ${esc(p.builtin?.size || '约 91 MB')} · 许可 ${esc(b.license || 'GPL-2.0')} · <button type="button" class="link" data-ext="${esc(b.repo)}">官方仓库</button></div>
      <div class="btns"><button type="button" class="primary" data-qq-act="builtin-install">下载并开启</button></div>`;
  }
  const st = b.state || 'stopped';
  const stText = STATE_TEXT[st] || st;
  const stCls = STATE_CLASS[st] || 'saved';
  const running = ['starting', 'qr', 'ready'].includes(st);
  const qrImg = b.qr?.dataUrl ? `<img src="${esc(b.qr.dataUrl)}" alt="QQ 登录二维码">` : (b.qr?.svg || '');
  return `
    <div class="plat-st st-${stCls}">${['starting', 'downloading', 'stopping', 'qr'].includes(st) ? '<i class="dot"></i>' : ''}${esc(stText)}${b.version ? ` · v${esc(b.version)}` : ''}${b.fromApi === false ? '（内置记录版本）' : ''}</div>
    ${b.detail ? `<div class="dim sm">${esc(b.detail)}</div>` : ''}
    ${b.self?.user_id ? `<div class="dim sm">已登录：${esc(b.self.nickname || '')}（${esc(b.self.user_id)}）</div>` : ''}
    ${b.qr ? `<div class="plug-qr"><div class="plug-qr-img">${qrImg}</div><div><b>用 QQ 小号扫码登录</b><div class="dim sm">也可以点下方“打开管理界面”在网页里扫码。</div></div></div>` : ''}
    <div class="btns">
      ${running ? `<button type="button" class="btn" data-qq-act="builtin-stop">停止</button>` : `<button type="button" class="primary" data-qq-act="builtin-start">启动</button>`}
      <button type="button" class="btn" data-qq-act="builtin-webui">打开管理界面</button>
      <button type="button" class="btn" data-qq-act="builtin-logs">查看日志</button>
    </div>
    ${!running && st === 'stopped' ? '<div class="dim sm">如果之前拉起了 QQ 窗口，需要的话请自己关掉。</div>' : ''}`;
}

function qqActivityHtml(p) {
  const list = [...(p.runtime?.activity || [])].reverse();
  if (!list.length) return '<div class="dim sm">还没有活动记录。收到或发出消息后会在这里按时间显示（不显示聊天内容）。</div>';
  return `<div class="qq-act-list">${list.slice(0, 100).map((a) => {
    const t = new Date(a.at || Date.now());
    const hhmmss = `${String(t.getHours()).padStart(2, '0')}:${String(t.getMinutes()).padStart(2, '0')}:${String(t.getSeconds()).padStart(2, '0')}`;
    const tag = a.type || 'conn';
    return `<div class="qq-act-row">
      <span class="qq-act-time">${hhmmss}</span>
      <span class="qq-tag qq-tag-${esc(tag)}">${esc(ACT_TAG[tag] || tag)}</span>
      <span class="qq-act-target">${esc(a.target || '-')}</span>
      <span class="dim sm">${esc(a.summary || '')}</span>
    </div>`;
  }).join('')}</div>`;
}

function detailQQ(p) {
  const d = draftOf(p);
  const meta = p.installed ? `v${esc(p.installed.version)} · ${new Date(p.installed.installedAt).toLocaleDateString()} 安装` : `v${esc(p.version)} · 内置插件，还没安装`;
  const bySec = (sec, adv = false) => p.fields.filter((f) => f.section === sec && !!f.advanced === adv);
  const renderFields = (list) => list.map((f) => field(p, f)).join('');
  const provider = d.provider || 'builtin';
  const transport = d.transport || 'ws-forward';
  const builtinBasic = renderFields(bySec('conn', false).filter((f) => f.key !== 'provider' && f.when?.provider === 'builtin'));
  const builtinAdv = renderFields(bySec('conn', true).filter((f) => f.when?.provider === 'builtin'));
  const extFields = renderFields(bySec('conn', false).filter((f) => f.when?.provider === 'external' && f.key !== 'transport'));
  const accessBasic = renderFields(bySec('access', false));
  const accessAdv = renderFields(bySec('access', true));
  const behaviorFields = renderFields(bySec('behavior', false).filter((f) => f.key !== 'listenOnly'));
  const listenOnlyField = p.fields.find((f) => f.key === 'listenOnly');
  const groupsN = splitListUi(d.groups).length;
  const friendsN = splitListUi(d.friends).length;
  const detectTable = qqDetected
    ? (qqDetected.length
      ? `<div class="qq-detect-list">${qqDetected.map((item, idx) => `<div class="qq-detect-row">
          <div><b class="qq-mono">${esc(item.url)}</b><span class="dim sm"> · ${esc(item.transport === 'ws-forward' ? '正向 WS' : 'HTTP')} · ${item.needsToken ? '需要令牌' : '无需令牌'}${item.self?.user_id ? ` · ${esc(item.self.nickname || '')}（${esc(item.self.user_id)}）` : ''}</span></div>
          <button type="button" class="btn" data-qq-use="${idx}">用这个</button>
        </div>`).join('')}</div>`
      : '<div class="dim sm">本机常见端口（3000/3001/3002/3100/5700/8080/6099）没探测到运行中的 OneBot 协议端。</div>')
    : '';

  return `<div class="plug-detail qq-detail" style="--pc:${p.color}">
    <button class="link plug-back" data-back>‹ 平台插件</button>
    <header class="plug-head"><span class="plat-mark" style="background:${p.color}">${esc(p.mark)}</span>
      <div class="plug-title">
        <div class="qq-title-row"><b>${esc(p.name)}</b><span id="qq-silent-badge" class="qq-silent-badge" ${d.listenOnly ? '' : 'hidden'}>静默中</span></div>
        <span class="dim sm">${meta}</span><span class="dim sm">${esc(p.desc)}</span>
      </div>
      <div class="plug-head-act">${headAction(p)}</div>
    </header>

    <section id="qq-overview">${qqOverviewHtml(p)}</section>

    <div class="plug-cols qq-cols">
      <div class="plug-main">
        <section class="p plug-sec">
          <h4>协议端</h4>
          <div class="qq-providers">
            <div class="qq-mode-card${provider === 'builtin' ? ' on' : ''}">
              <label class="qq-mode-head"><input type="radio" name="qq-provider" value="builtin" ${provider === 'builtin' ? 'checked' : ''}><div><b>内置 LuckyLilliaBot</b><div class="dim sm">大肥鱼自己下载并管理，扫码登录 QQ 小号</div></div></label>
              <div class="qq-mode-body" ${provider === 'builtin' ? '' : 'hidden'}>
                <div id="qq-builtin-live">${qqBuiltinLiveHtml(p)}</div>
                <div class="plug-form">${builtinBasic}
                  ${builtinAdv ? `<details data-k="qq-builtin-adv"><summary>高级（无头模式、端口）</summary>${builtinAdv}</details>` : ''}
                </div>
              </div>
            </div>
            <div class="qq-mode-card${provider === 'external' ? ' on' : ''}">
              <label class="qq-mode-head"><input type="radio" name="qq-provider" value="external" ${provider === 'external' ? 'checked' : ''}><div><b>连接其他协议端</b><div class="dim sm">SnowLuma、NeroNet、NapCat、Lagrange 等</div></div></label>
              <div class="qq-mode-body" ${provider === 'external' ? '' : 'hidden'}>
                <div class="qq-transports">
                  ${(p.transports || []).map((t) => `<label class="qq-tr-card${transport === t.key ? ' on' : ''}">
                    <input type="radio" name="qq-transport" value="${esc(t.key)}" ${transport === t.key ? 'checked' : ''}>
                    <b>${esc(t.name)}</b>
                    <span class="dim sm">${esc(t.impl)}</span>
                  </label>`).join('')}
                </div>
                <div class="plug-form">${extFields}</div>
                <div class="btns qq-ext-btns">
                  <button type="button" class="btn" data-qq-import>从文件夹导入</button>
                  <button type="button" class="btn" data-qq-detect ${qqDetecting ? 'disabled' : ''}>${qqDetecting ? '探测中…' : '探测本机协议端'}</button>
                </div>
                ${detectTable}
              </div>
            </div>
          </div>
          <div class="secret-row qq-secret">
            <span>${esc(p.secret.label)}：<b>${p.secretSet ? '已设置' : '还没设置'}</b><div class="dim sm">${esc(p.secret.hint)}</div></span>
            <div class="qq-secret-ctl">
              <div class="qq-secret-paste">
                <input type="password" id="qq-secret-input" placeholder="粘贴协议端访问令牌" autocomplete="off">
                <button type="button" class="btn" data-qq-secret-save>保存令牌</button>
              </div>
              <span class="btns">
                ${p.secretSet ? '<button type="button" class="btn" data-secret="copy">复制</button><button type="button" class="btn" data-secret="generate">重新生成</button>' : '<button type="button" class="btn" data-secret="generate">生成</button>'}
              </span>
            </div>
          </div>
        </section>

        <section class="p plug-sec plug-form">
          <h4>访问与安全</h4>
          ${accessBasic}
          ${accessAdv ? `<details data-k="qq-access-adv"><summary>高级（黑名单）</summary>${accessAdv}</details>` : ''}
          <div class="dim sm qq-acl-foot">管理员 ${esc(d.ownerQQ || '未设置')} · ${groupsN} 个白名单群 · ${friendsN} 位白名单好友</div>
        </section>

        <section class="p plug-sec plug-form">
          <h4>行为</h4>
          ${behaviorFields}
          ${listenOnlyField ? `<div class="qq-silent-box">${field(p, listenOnlyField)}<div class="dim sm">本机还有别的机器人（比如 qq-bridge）连着同一个协议端时，先打开这个，避免两边一起回。</div></div>` : ''}
          <div class="plug-save"><button class="primary" data-save>保存设置</button>${p.installed && p.enabled ? '<span class="dim sm">保存后会按新设置重新连接</span>' : ''}</div>
        </section>
      </div>

      <div class="plug-side">
        <section class="p plug-sec plug-form">
          <h4>测试发送</h4>
          <div class="dim sm">只允许发给上面白名单里的群或私聊 QQ。</div>
          <div class="qq-test-grid">
            <label class="field"><span>类型</span><select id="qq-test-kind"><option value="private" ${qqTestDraft.kind === 'private' ? 'selected' : ''}>私聊</option><option value="group" ${qqTestDraft.kind === 'group' ? 'selected' : ''}>群聊</option></select></label>
            <label class="field"><span>目标号</span><input id="qq-test-target" value="${esc(qqTestDraft.target)}" placeholder="QQ 号或群号" inputmode="numeric"></label>
          </div>
          <label class="field"><span>内容</span><input id="qq-test-text" value="${esc(qqTestDraft.text)}"></label>
          <div class="plug-save"><button type="button" class="btn" data-qq-test-send>发送测试</button></div>
        </section>

        <section class="p plug-sec">
          <h4>活动日志（最近 100 条）</h4>
          <div id="qq-activity">${qqActivityHtml(p)}</div>
        </section>

        <section class="p plug-sec">${guideHtml(p).replace('<section class="dr-sec">', '').replace('</section>', '')}</section>
        <section class="p plug-sec dr-risk"><h4>风险</h4><p>${esc(p.risk)}</p></section>
        ${p.installed ? `<section class="p plug-sec"><h4>卸载</h4><p class="dim sm">停止插件与内置协议端，删掉它的设置、令牌和登录信息。她记住的东西不会删。</p><button class="ghost danger" data-uninstall>卸载${esc(p.name)}</button></section>` : ''}
      </div>
    </div>
  </div>`;
}

function detail(p) {
  if (p.id === 'qq') return detailQQ(p);
  const basic = p.fields.filter((f) => !f.advanced).map((f) => field(p, f)).join('');
  const adv = p.fields.filter((f) => f.advanced).map((f) => field(p, f)).join('');
  const meta = p.installed ? `v${esc(p.installed.version)} · ${new Date(p.installed.installedAt).toLocaleDateString()} 安装` : p.availability === 'ready' ? `v${esc(p.version)} · 内置插件，还没安装` : '以后开放';
  return `<div class="plug-detail" style="--pc:${p.color}">
    <button class="link plug-back" data-back>‹ 平台插件</button>
    <header class="plug-head"><span class="plat-mark" style="background:${p.color}">${esc(p.mark)}</span>
      <div class="plug-title"><b>${esc(p.name)}</b><span class="dim sm">${meta}</span><span class="dim sm">${esc(p.desc)}</span></div>
      <div class="plug-head-act">${headAction(p)}</div></header>
    <div class="plug-cols">
      <div class="plug-main">
        ${p.installed ? `<section class="p plug-sec"><h4>连接</h4><div id="plug-live">${livePanel(p)}</div></section>` : ''}
        <section class="p plug-sec"><h4>她会在这里做什么</h4><ul class="does">${p.does.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>${p.login ? `<div class="dim sm plug-login">登录方式：${esc(p.login)}</div>` : ''}</section>
        ${p.availability === 'ready' ? `<section class="p plug-sec">${guideHtml(p).replace('<section class="dr-sec">', '').replace('</section>', '')}</section>` : ''}
      </div>
      <div class="plug-side">
        <section class="p plug-sec plug-form"><h4>设置</h4>${basic}
          ${adv ? `<details data-k="adv-${p.id}"><summary>高级</summary>${adv}</details>` : ''}
          ${p.secret ? `<div class="secret-row"><span>${esc(p.secret.label)}：<b>${p.secretSet ? '已生成' : '还没生成'}</b><div class="dim sm">${esc(p.secret.hint)}</div></span>
            <span class="btns">${p.secretSet ? '<button class="btn" data-secret="copy">复制</button><button class="btn" data-secret="generate">重新生成</button>' : '<button class="btn" data-secret="generate">生成</button>'}</span></div>` : ''}
          <div class="plug-save"><button class="primary" data-save>保存设置</button>${p.installed && p.enabled ? '<span class="dim sm">保存后会按新设置重新连接</span>' : ''}</div>
        </section>
        <section class="p plug-sec dr-risk"><h4>风险</h4><p>${esc(p.risk)}</p></section>
        ${p.installed ? `<section class="p plug-sec"><h4>卸载</h4><p class="dim sm">停止插件，删掉它的设置、令牌和登录信息。她记住的东西不会删。</p><button class="ghost danger" data-uninstall>卸载${esc(p.name)}</button></section>` : ''}
      </div>
    </div>
  </div>`;
}

// ---------- 校验（和主进程同样的规则，失去焦点时先提示一遍；保存时以主进程为准） ----------
function checkField(p, key) {
  const f = p.fields.find((x) => x.key === key);
  const v = String(draftOf(p)[key] ?? '').trim();
  let msg = '';
  if (f.type === 'digits') {
    if (!v) msg = f.required ? `请填${f.label.replace(/（.*）/, '')}` : '';
    else if (!/^\d+$/.test(v) || v.length < f.min || v.length > f.max) msg = `QQ 号是 ${f.min} 到 ${f.max} 位数字`;
  } else if (f.type === 'digits-list') {
    const bad = v.split(/[,，、\s]+/).filter(Boolean).filter((x) => !/^\d+$/.test(x) || x.length < f.min || x.length > f.max);
    if (bad.length) msg = `群号是 ${f.min} 到 ${f.max} 位数字，这些不对：${bad.slice(0, 3).join('、')}`;
  } else if (f.type === 'text-list') {
    if (v && v.split(/[,，、\s]+/).some((x) => x.length > 128)) msg = '单个 ID 不能超过 128 个字符';
  } else if (f.type === 'port' && v) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < 1024 || n > 65535) msg = '端口要在 1024 到 65535 之间';
  } else if (f.type === 'int' && v) {
    const n = Number(v);
    if (!Number.isInteger(n) || n < f.min || n > f.max) msg = `要在 ${f.min} 到 ${f.max} 之间`;
  } else if (f.type === 'ws-url' && v) {
    if (!/^wss?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/.*)?$/.test(v)) msg = '只能是本机的地址，比如 ws://127.0.0.1:3001';
  } else if (f.type === 'http-url' && v) {
    if (!/^https?:\/\/(127\.0\.0\.1|localhost|\[::1\])(:\d+)?(\/.*)?$/.test(v)) msg = '只能是本机的地址，比如 http://127.0.0.1:3000';
  }
  (errors[p.id] ||= {})[key] = msg;
  return msg;
}

// ---------- 渲染与事件 ----------
function paint() {
  const el = currentEl;
  if (!el || !platforms) return;
  const p = detailId && byId(detailId);
  // 详情页里展开的 <details> 重画后保持展开
  const open = new Set([...el.querySelectorAll('details[open][data-k]')].map((d) => d.dataset.k));
  el.innerHTML = p ? detail(p) : page();
  el.querySelectorAll('details[data-k]').forEach((d) => open.has(d.dataset.k) && (d.open = true));
  bind(el, p);
}

function bind(el, p) {
  const ctx = currentCtx;
  el.querySelectorAll('[data-install]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      install(b.dataset.install);
    }),
  );
  el.querySelectorAll('[data-ext]').forEach((b) =>
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      ctx.fish.openExternal(b.dataset.ext);
    }),
  );
  if (!p) {
    el.querySelectorAll('[data-open]').forEach((c) => {
      c.addEventListener('click', () => open(c.dataset.open));
      c.addEventListener('keydown', (e) => {
        if (e.target === c && (e.key === 'Enter' || e.key === ' ')) {
          e.preventDefault();
          open(c.dataset.open);
        }
      });
    });
    return;
  }
  el.querySelector('[data-back]').addEventListener('click', close);
  bindLive(el, p);
  el.querySelector('[data-enable]')?.addEventListener('change', async (e) => {
    e.target.disabled = true;
    const r = await ctx.fish.pluginEnable(p.id, e.target.checked);
    platforms = r.list || platforms;
    if (!r.ok) ctx.toast(r.error);
    paint();
  });
  el.querySelector('[data-uninstall]')?.addEventListener('click', async () => {
    if (!confirm(`卸载${p.name}？会删掉它的设置、令牌和登录信息。`)) return;
    const r = await ctx.fish.pluginUninstall(p.id);
    platforms = r.list || platforms;
    delete drafts[p.id];
    delete progress[p.id];
    ctx.toast(r.ok ? `已卸载${p.name}` : r.error);
    paint();
  });
  el.querySelectorAll('[data-field]').forEach((input) => {
    const key = input.dataset.field;
    const kind = input.type === 'checkbox' ? 'change' : input.tagName === 'SELECT' ? 'change' : 'input';
    input.addEventListener(kind, () => {
      draftOf(p)[key] = input.type === 'checkbox' ? input.checked : input.value;
      if (input.tagName === 'SELECT') paint(); // 连接方式变了，下面的字段跟着变
    });
    if (input.type !== 'checkbox' && input.tagName !== 'SELECT')
      input.addEventListener('blur', () => {
        const msg = checkField(p, key);
        const box = el.querySelector(`#${input.id}-err`);
        if (box) {
          box.textContent = msg;
          box.hidden = !msg;
        }
        input.setAttribute('aria-invalid', msg ? 'true' : 'false');
      });
  });
  el.querySelectorAll('[data-secret]').forEach((b) =>
    b.addEventListener('click', async () => {
      const r = await ctx.fish.channelsSecret(p.id, b.dataset.secret);
      platforms = r.list;
      ctx.toast(b.dataset.secret === 'copy' ? (r.ok ? '已复制到剪贴板' : '还没有令牌') : '已生成新的连接令牌');
      paint();
    }),
  );
  el.querySelector('[data-save]')?.addEventListener('click', save);
  el.querySelectorAll('[data-copy-text]').forEach((b) =>
    b.addEventListener('click', () => {
      navigator.clipboard?.writeText(b.dataset.copyText).then(() => ctx.toast('已复制到剪贴板')).catch(() => {});
    }),
  );
  if (p.id === 'qq') bindQQ(el, p);
}

function bindQQ(el, p) {
  const ctx = currentCtx;
  el.querySelectorAll('input[name="qq-provider"]').forEach((r) =>
    r.addEventListener('change', () => {
      draftOf(p).provider = r.value;
      paint();
    }),
  );
  el.querySelectorAll('input[name="qq-transport"]').forEach((r) =>
    r.addEventListener('change', () => {
      draftOf(p).transport = r.value;
      paint();
    }),
  );
  el.querySelectorAll('#qq-builtin-live [data-qq-act]').forEach((b) =>
    b.addEventListener('click', async () => {
      const act = b.dataset.qqAct;
      b.disabled = true;
      let r = await ctx.fish.pluginAction('qq', act);
      if (!r.ok && act === 'builtin-start' && /已经开着一个 QQ/.test(r.error || '')) {
        if (confirm(r.error)) r = await ctx.fish.pluginAction('qq', act, { confirmQQ: true });
      }
      if (r.list) platforms = r.list;
      if (act === 'builtin-install') delete progress['qq-llbot'];
      if (!r.ok) ctx.toast(r.error);
      patchLive();
    }),
  );
  el.querySelectorAll('#qq-builtin-live [data-ext]').forEach((b) =>
    b.addEventListener('click', () => ctx.fish.openExternal(b.dataset.ext)),
  );
  el.querySelector('[data-qq-import]')?.addEventListener('click', async () => {
    const pick = await ctx.fish.pluginPickFolder();
    if (!pick?.ok || !pick.path) return;
    const r = await ctx.fish.pluginAction('qq', 'import', pick.path);
    if (r.list) platforms = r.list;
    if (!r.ok) return ctx.toast(r.error);
    delete drafts.qq;
    const im = r.info?.imported;
    ctx.toast(`已从 ${im?.kind || '协议端'} 导入（${im?.transport || ''} ${im?.url || ''}）`);
    paint();
  });
  el.querySelector('[data-qq-detect]')?.addEventListener('click', async () => {
    qqDetecting = true;
    paint();
    const r = await ctx.fish.pluginAction('qq', 'detect');
    qqDetecting = false;
    if (r.list) platforms = r.list;
    if (!r.ok) ctx.toast(r.error);
    else qqDetected = r.info?.found || [];
    paint();
  });
  el.querySelectorAll('[data-qq-use]').forEach((b) =>
    b.addEventListener('click', () => {
      const item = qqDetected?.[Number(b.dataset.qqUse)];
      if (!item) return;
      const d = draftOf(p);
      d.provider = 'external';
      d.transport = item.transport;
      if (item.transport === 'ws-forward') d.wsUrl = item.url;
      else if (item.transport === 'http') d.httpUrl = item.url;
      ctx.toast(`已填入 ${item.url}，记得点“保存设置”`);
      paint();
    }),
  );
  el.querySelector('[data-qq-secret-save]')?.addEventListener('click', async () => {
    const inp = el.querySelector('#qq-secret-input');
    const val = inp?.value.trim();
    if (!val) return ctx.toast('先粘贴访问令牌');
    const r = await ctx.fish.channelsSecret('qq', 'set', val);
    platforms = r.list || platforms;
    if (inp) inp.value = '';
    ctx.toast(r.ok ? '已保存访问令牌' : '保存失败');
    paint();
  });
  const kindSel = el.querySelector('#qq-test-kind');
  const targetInp = el.querySelector('#qq-test-target');
  const textInp = el.querySelector('#qq-test-text');
  kindSel?.addEventListener('change', () => (qqTestDraft.kind = kindSel.value));
  targetInp?.addEventListener('input', () => (qqTestDraft.target = targetInp.value));
  textInp?.addEventListener('input', () => (qqTestDraft.text = textInp.value));
  el.querySelector('[data-qq-test-send]')?.addEventListener('click', async () => {
    const r = await ctx.fish.pluginAction('qq', 'test-send', { ...qqTestDraft });
    if (r.list) platforms = r.list;
    ctx.toast(r.ok ? '测试消息已发出' : r.error);
    patchLive();
  });
}

function bindLive(el, p) {
  el.querySelectorAll('#plug-live [data-act]').forEach((b) =>
    b.addEventListener('click', async () => {
      b.disabled = true;
      const r = await currentCtx.fish.pluginAction(p.id, b.dataset.act);
      if (r.list) platforms = r.list;
      if (!r.ok) currentCtx.toast(r.error);
      patchLive();
    }),
  );
  el.querySelectorAll('#plug-live [data-ext]').forEach((b) => b.addEventListener('click', () => currentCtx.fish.openExternal(b.dataset.ext)));
}

/** 只重画连接面板和头部状态（不碰正在填的表单） */
function patchLive() {
  const el = currentEl;
  const p = detailId && byId(detailId);
  if (!el || !p) return;
  if (p.id === 'qq') {
    const ov = el.querySelector('#qq-overview');
    if (ov) ov.innerHTML = qqOverviewHtml(p);
    const bl = el.querySelector('#qq-builtin-live');
    if (bl) {
      bl.innerHTML = qqBuiltinLiveHtml(p);
      el.querySelectorAll('#qq-builtin-live [data-qq-act]').forEach((b) =>
        b.addEventListener('click', async () => {
          const act = b.dataset.qqAct;
          b.disabled = true;
          let r = await currentCtx.fish.pluginAction('qq', act);
          if (!r.ok && act === 'builtin-start' && /已经开着一个 QQ/.test(r.error || '')) {
            if (confirm(r.error)) r = await currentCtx.fish.pluginAction('qq', act, { confirmQQ: true });
          }
          if (r.list) platforms = r.list;
          if (act === 'builtin-install') delete progress['qq-llbot'];
          if (!r.ok) currentCtx.toast(r.error);
          patchLive();
        }),
      );
      el.querySelectorAll('#qq-builtin-live [data-ext]').forEach((b) =>
        b.addEventListener('click', () => currentCtx.fish.openExternal(b.dataset.ext)),
      );
    }
    const actBox = el.querySelector('#qq-activity');
    if (actBox) actBox.innerHTML = qqActivityHtml(p);
    const badge = el.querySelector('#qq-silent-badge');
    if (badge) badge.hidden = !draftOf(p).listenOnly;
    return;
  }
  const box = el.querySelector('#plug-live');
  if (box) {
    const openLog = box.querySelector('details[open]');
    box.innerHTML = livePanel(p);
    if (openLog) box.querySelector('details')?.setAttribute('open', '');
    bindLive(el, p);
  }
}

async function save() {
  const p = byId(detailId);
  const d = draftOf(p);
  const r = await currentCtx.fish.channelsSave(p.id, { ...d });
  platforms = r.list;
  errors[p.id] = r.ok ? {} : r.errors;
  if (r.ok) {
    delete drafts[p.id];
    currentCtx.toast('已保存');
  }
  paint();
  if (!r.ok) currentEl.querySelector('[aria-invalid="true"]')?.focus();
}

async function install(id) {
  const p = byId(id);
  if (!p || progress[id]?.done === false) return;
  progress[id] = { index: 0, total: p.installSteps.length, label: p.installSteps[0]?.label || '准备', pct: 0 };
  paint();
  const r = await currentCtx.fish.pluginInstall(id);
  if (!r.ok) {
    progress[id] = { ...(progress[id] || {}), error: r.error };
    currentCtx.toast(`${p.name}没装上：${r.error}`);
    platforms = r.list || platforms;
    return paint();
  }
  platforms = r.list;
  delete progress[id];
  currentCtx.toast(`${p.name}装好了`);
  open(id);
}

function onProgress(pr) {
  if (!pr?.id || !platforms) return;
  const key = pr.key === 'llbot' ? 'qq-llbot' : pr.id;
  progress[key] = pr;
  // 只改进度条，不整页重画
  const bars = currentEl?.querySelectorAll(`[data-prog="${key}"]`);
  if (bars?.length) {
    bars.forEach((b) => (b.outerHTML = key === 'qq-llbot'
      ? `<div class="plug-prog" data-prog="qq-llbot"><span class="plug-prog-t">${esc(pr.label || '下载中…')}</span><span class="plug-prog-bar"><i style="width:${pr.pct}%"></i></span></div>`
      : progressBar(key)));
  } else if (key === 'qq-llbot' && detailId === 'qq') {
    patchLive();
  } else paint();
}

function onStatus(id, info) {
  const p = byId(id);
  if (!p) return;
  p.runtime = info;
  if (detailId === id) patchLive();
  else if (!detailId && currentEl?.querySelector('.plat-grid')) {
    const c = currentEl.querySelector(`.plat-card[data-open="${id}"]`);
    if (c) {
      c.outerHTML = card(p);
      bind(currentEl, null);
    }
  }
}

function open(id) {
  detailId = id;
  if (qqAgoTimer) { clearInterval(qqAgoTimer); qqAgoTimer = null; }
  if (id === 'qq') {
    qqAgoTimer = setInterval(() => {
      const ago = currentEl?.querySelector('[data-qq-ago]');
      if (!ago) return;
      const ts = Number(ago.dataset.qqAgo || 0);
      if (ts) ago.textContent = qqAgoText(ts);
    }, 1000);
  }
  paint();
  currentEl.scrollTop = 0;
  currentEl.querySelector('.plug-back')?.focus();
}

function close() {
  detailId = null;
  if (qqAgoTimer) { clearInterval(qqAgoTimer); qqAgoTimer = null; }
  paint();
}

document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && detailId && currentEl?.querySelector('.plug-detail') && !/INPUT|SELECT|TEXTAREA/.test(document.activeElement?.tagName || '')) close();
});

export function render(el, tab, ctx) {
  if (tab === 'kernel') return kernel.render(el, ctx);
  currentEl = el;
  currentCtx = ctx;
  if (!subscribed) {
    subscribed = true;
    ctx.fish.onPluginProgress?.(onProgress);
    ctx.fish.onPluginStatus?.(onStatus);
  }
  // 顶部那行内核状态：拿一次，之后跟着变化重画那一行
  kernel.ensureKernel(ctx, () => {
    const line = currentEl?.querySelector('.kernel-line');
    if (line) line.outerHTML = kernel.kernelLine(kernel.kernelStatus());
  }).then(() => {
    if (currentEl === el && el.querySelector('.plat-grid') && !el.querySelector('.kernel-line')) paint();
  });
  // 页面心跳：已经画好的页面不重画（不然正在填的表单、滚动位置会被打断）；状态变化由事件局部更新
  if (el.querySelector('.plug-detail') || el.querySelector('.plat-grid')) return;
  if (!platforms) {
    el.innerHTML = lead('她能住进的地方', '读取中…');
    loading ||= ctx.fish.channelsList().then((list) => {
      platforms = list;
      if (currentEl === el && el.isConnected) paint();
    });
    return;
  }
  paint();
}

/** 开发用：直接打开某个插件的详情页 */
window.__channelOpen = (id) => {
  if (platforms) open(id);
};
