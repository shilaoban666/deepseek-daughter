// 设置 › 人格与角色：写全局人格（Markdown），启用后注入她的系统提示词，对桌面、QQ、微信、内核都生效。

import { esc } from '../util.js';
import { lead } from './ui.js';

let state = null;
let loading = null;
let draft = { id: null, name: '', text: '' };
let currentEl = null;
let currentCtx = null;

function syncDraft(item) {
  draft = item ? { id: item.id, name: item.name, text: item.text } : { id: null, name: '', text: '' };
}

function liveStats() {
  const chars = draft.text.length;
  const limit = state?.limit || 11000;
  const injected = Math.min(chars, limit);
  const tokens = Math.round(injected * 0.85);
  return { chars, injected, tokens, limit };
}

function paint() {
  const el = currentEl;
  if (!el || !state) return;
  const st = liveStats();
  const activeId = state.active;
  const list = state.list || [];
  const presets = state.presets || [];

  el.innerHTML =
    lead('人格与角色', '这里写的人设对桌面、QQ、微信和内核都生效') +
    `<div class="p persona-note">
      <b>两层机制的区别：</b>人设（这里写的）= 她是谁、什么性格、怎么说话；性格模型（“意识和记忆 › 人格”页里那些）= 她和你相处中自己长出来的。两者都会交给模型。
    </div>
    <div class="persona-layout">
      <div class="persona-side">
        <section class="p plug-sec">
          <div class="persona-bar">
            <h4>人格列表（${list.length}）</h4>
            <button type="button" class="btn" data-p-new>新建</button>
          </div>
          <div class="persona-list">
            ${list.length ? list.map((item) => {
              const on = item.id === activeId;
              const sel = item.id === draft.id;
              return `<div class="persona-card${on ? ' on' : ''}${sel ? ' sel' : ''}" data-p-pick="${esc(item.id)}" role="button" tabindex="0">
                <div class="persona-card-top"><b>${esc(item.name)}</b>${on ? '<span class="plat-badge saved">启用中</span>' : ''}</div>
                <div class="dim sm">${item.totalChars} 字 · 注入 ${item.injectedChars} 字（约 ${item.estTokens} tok）</div>
                ${item.source ? `<div class="dim sm">${esc(item.source)}</div>` : ''}
              </div>`;
            }).join('') : '<div class="dim sm">还没有自定人格。可以从右侧新建，或点下方导入预设。</div>'}
          </div>
          <div class="persona-imports">
            <button type="button" class="btn" data-p-import-file>从文件导入（.md）</button>
            ${presets.map((pr) => `<button type="button" class="btn" data-p-preset="${esc(pr.key)}">导入预设：${esc(pr.name)}</button>`).join('')}
          </div>
        </section>

        <section class="p plug-sec plug-form">
          <h4>注入上限</h4>
          <label class="field"><span>最多注入字符数（500～30000，默认 11000）</span>
            <input id="p-limit" type="number" min="500" max="30000" value="${esc(state.limit || 11000)}">
          </label>
          <div class="dim sm">约 ${Math.round((state.limit || 11000) * 0.85)} tokens（每 1000 字约 0.7k～1k token），超出上限会在段落边界截断。</div>
          <div class="plug-save"><button type="button" class="btn" data-p-limit>保存上限</button></div>
        </section>
      </div>

      <section class="p plug-sec persona-editor">
        <h4>编辑人格</h4>
        <label class="field"><span>名字（中文、字母、数字、下划线或横线）</span>
          <input id="p-name" value="${esc(draft.name)}" placeholder="例如 小鲸鱼" autocomplete="off">
        </label>
        <label class="field"><span>Markdown 内容</span>
          <textarea id="p-text" rows="14" placeholder="# 角色卡&#10;&#10;## 身份与语气&#10;...">${esc(draft.text)}</textarea>
        </label>
        <div class="dim sm" id="p-stats">当前 ${st.chars} 字 · 预计注入 ${st.injected} 字（约 ${st.tokens} tokens）</div>
        <div class="btns persona-actions">
          <button type="button" class="primary" data-p-save>保存</button>
          <button type="button" class="btn" data-p-save-as>另存为副本</button>
          ${draft.id && draft.id !== activeId ? '<button type="button" class="btn" data-p-enable>设为启用</button>' : ''}
          ${draft.id && draft.id === activeId ? '<button type="button" class="btn" data-p-disable>停用</button>' : ''}
          <button type="button" class="btn" data-p-clear>清空表单</button>
          ${draft.id ? '<button type="button" class="ghost danger" data-p-del>删除</button>' : ''}
        </div>
      </section>
    </div>`;

  bind(el);
}

function bind(el) {
  const ctx = currentCtx;
  const nameEl = el.querySelector('#p-name');
  const textEl = el.querySelector('#p-text');
  const statsEl = el.querySelector('#p-stats');
  const refreshStats = () => {
    const st = liveStats();
    if (statsEl) statsEl.textContent = `当前 ${st.chars} 字 · 预计注入 ${st.injected} 字（约 ${st.tokens} tokens）`;
  };
  nameEl?.addEventListener('input', () => { draft.name = nameEl.value; });
  textEl?.addEventListener('input', () => {
    draft.text = textEl.value;
    textEl.style.height = 'auto';
    textEl.style.height = `${Math.min(520, Math.max(240, textEl.scrollHeight))}px`;
    refreshStats();
  });

  el.querySelectorAll('[data-p-pick]').forEach((card) =>
    card.addEventListener('click', () => {
      const found = (state.list || []).find((x) => x.id === card.dataset.pPick);
      syncDraft(found);
      paint();
    }),
  );
  el.querySelector('[data-p-new]')?.addEventListener('click', () => {
    syncDraft(null);
    paint();
    el.querySelector('#p-name')?.focus();
  });
  el.querySelector('[data-p-clear]')?.addEventListener('click', () => {
    syncDraft(null);
    paint();
  });
  el.querySelector('[data-p-save]')?.addEventListener('click', async () => {
    const r = await ctx.fish.personasSave({ id: draft.id, name: draft.name, text: draft.text });
    if (!r.ok) return ctx.toast(r.error || '保存失败');
    state = r;
    syncDraft((r.list || []).find((x) => x.id === r.id));
    ctx.toast('已保存人格');
    paint();
  });
  el.querySelector('[data-p-save-as]')?.addEventListener('click', async () => {
    const base = (draft.name || '新人格').trim();
    const copyName = `${base}-副本`.slice(0, 40);
    const r = await ctx.fish.personasSave({ name: copyName, text: draft.text });
    if (!r.ok) return ctx.toast(r.error || '另存失败');
    state = r;
    syncDraft((r.list || []).find((x) => x.id === r.id));
    ctx.toast(`已另存为「${copyName}」`);
    paint();
  });
  el.querySelector('[data-p-enable]')?.addEventListener('click', async () => {
    if (!draft.id) return;
    const r = await ctx.fish.personasActive(draft.id);
    if (!r.ok) return ctx.toast(r.error || '启用失败');
    state = r;
    ctx.toast('已设为全局启用');
    paint();
  });
  el.querySelector('[data-p-disable]')?.addEventListener('click', async () => {
    const r = await ctx.fish.personasActive(null);
    if (!r.ok) return ctx.toast(r.error || '停用失败');
    state = r;
    ctx.toast('已停用自定人格，恢复默认性格');
    paint();
  });
  el.querySelector('[data-p-del]')?.addEventListener('click', async () => {
    if (!draft.id || !confirm(`删除人格「${draft.name}」？`)) return;
    const r = await ctx.fish.personasRemove(draft.id);
    state = r;
    syncDraft(null);
    ctx.toast('已删除');
    paint();
  });
  el.querySelector('[data-p-limit]')?.addEventListener('click', async () => {
    const v = Number(el.querySelector('#p-limit')?.value);
    const r = await ctx.fish.personasLimit(v);
    state = r;
    ctx.toast(`注入上限已设为 ${r.limit} 字`);
    paint();
  });
  el.querySelector('[data-p-import-file]')?.addEventListener('click', async () => {
    const r = await ctx.fish.personasImportFile();
    if (!r?.ok) {
      if (r?.error) ctx.toast(r.error);
      return;
    }
    draft = { id: null, name: r.name, text: r.text };
    ctx.toast('已载入文件内容，检查后点“保存”即可');
    paint();
  });
  el.querySelectorAll('[data-p-preset]').forEach((b) =>
    b.addEventListener('click', async () => {
      const r = await ctx.fish.personasImportPreset(b.dataset.pPreset);
      if (!r.ok) return ctx.toast(r.error || '导入失败');
      state = r;
      syncDraft((r.list || []).find((x) => x.id === r.id));
      ctx.toast('已导入预设人格');
      paint();
    }),
  );
}

export function render(el, ctx) {
  currentEl = el;
  currentCtx = ctx;
  if (el.querySelector('.persona-layout')) return;
  if (!state) {
    el.innerHTML = lead('人格与角色', '读取中…');
    loading ||= ctx.fish.personasList().then((r) => {
      state = r;
      if (r.active && !draft.id) syncDraft((r.list || []).find((x) => x.id === r.active));
      if (currentEl === el && el.isConnected) paint();
    });
    return;
  }
  paint();
}
