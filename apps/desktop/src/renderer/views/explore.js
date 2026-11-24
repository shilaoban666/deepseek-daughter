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
};
const STATE_CLASS = { online: 'online', idle: 'online', watching: 'online', connecting: 'connecting', installing: 'connecting', waiting: 'connecting', qr: 'connecting', scanned: 'connecting', error: 'error', stale: 'error', 'needs-check': 'error', 'logged-out': 'saved' };

let platforms = null; // 主进程给的清单
let loading = null;
let detailId = null; // 打开的详情页
const drafts = {}; // 还没保存的输入：页面每次心跳都会重画，不能把用户刚输入的弄丢
const errors = {}; // 每个平台每个字段的错误
const progress = {}; // 安装进度 {id: {index,total,label,pct,error}}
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
  if (f.type === 'bool') {
    return `<label class="toggle"><input type="checkbox" id="${id}" data-field="${f.key}" ${d[f.key] ? 'checked' : ''}><span>${esc(f.label)}</span></label>`;
  }
  if (f.type === 'choice') {
    return `<label class="field" for="${id}"><span>${esc(f.label)}</span><select id="${id}" data-field="${f.key}">${f.options.map(([k, label]) => `<option value="${esc(k)}" ${d[f.key] === k ? 'selected' : ''}>${esc(label)}</option>`).join('')}</select></label>`;
  }
  const value = d[f.key] ?? '';
  const numeric = ['port', 'digits', 'int'].includes(f.type);
  return `<label class="field" for="${id}"><span>${esc(f.label)}${f.required ? ' <em>必填</em>' : ''}</span>
    <input id="${id}" data-field="${f.key}" value="${esc(value)}" placeholder="${esc(f.placeholder || (f.default != null && typeof f.default !== 'boolean' ? String(f.default) : ''))}" ${numeric ? 'inputmode="numeric"' : ''} autocomplete="off" aria-describedby="${id}-err" aria-invalid="${err ? 'true' : 'false'}"></label>${errHtml}`;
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

function detail(p) {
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
  progress[pr.id] = pr;
  // 只改进度条，不整页重画
  const bars = currentEl?.querySelectorAll(`[data-prog="${pr.id}"]`);
  if (bars?.length) bars.forEach((b) => (b.outerHTML = progressBar(pr.id)));
  else paint();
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
  paint();
  currentEl.scrollTop = 0;
  currentEl.querySelector('.plug-back')?.focus();
}

function close() {
  detailId = null;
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
