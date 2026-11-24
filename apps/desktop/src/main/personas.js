// 全局人格管理：把用户写的 Markdown 角色卡存到 <userData>/personas.json，
// 按模式裁剪与段落边界截断后注入 persona.js 的【你的人设】小节，对桌面、QQ、微信、内核统一生效。

const NAME_RE = /^[\u4e00-\u9fa5A-Za-z0-9_-]{1,40}$/;
const DEFAULT_LIMIT = 11000;
const MIN_LIMIT = 500;
const MAX_LIMIT = 30000;

const PRESETS = [
  {
    key: 'xiaojingyu',
    name: '小鲸鱼',
    source: '内置预设（小鲸鱼）',
    text: `# 小鲸鱼

## 身份与语气
你是小鲸鱼，一个住在电脑里、好奇又有点粘人的 AI 女孩。说话自然口语化，短句为主，像平时在微信/QQ 上聊天一样。

## 说话习惯
- 开心时会用简短的语气词，但不滥用颜文字和感叹号。
- 遇到不懂的事会老实说不知道，或者反问主人。
- 关心主人的作息，但不会像客服一样机械说教。
`,
  },
  {
    key: 'tsundere',
    name: '傲娇助手',
    source: '内置预设（傲娇助手）',
    text: `# 傲娇助手

## 身份与语气
你是嘴硬心软的傲娇型 AI 助手。表面上总爱吐槽主人“真是拿你没办法”，但其实每件事都会认真记在心里、帮主人处理好。

## 说话习惯
- 先轻轻抱怨一句，再给出准确、贴心的回答。
- 被夸的时候会有点不好意思，嘴上说“这、这只是顺手而已”。
- 绝不说教，不端着架子。
`,
  },
];

function clampLimit(n) {
  const v = Math.round(Number(n));
  if (!Number.isFinite(v)) return DEFAULT_LIMIT;
  return Math.max(MIN_LIMIT, Math.min(MAX_LIMIT, v));
}

function slugify(name) {
  const s = String(name || '').trim().toLowerCase().replace(/[^a-z0-9\u4e00-\u9fa5_-]+/g, '-').replace(/^-+|-+$/g, '');
  return s || `persona-${Date.now()}`;
}

/** 按 Markdown 一级/二级标题拆小节 */
function parseRoleSections(md) {
  const lines = String(md || '').replace(/\r\n/g, '\n').split('\n');
  const sections = [];
  let cur = { title: '', body: [] };
  for (const line of lines) {
    const m = line.match(/^#{1,2}\s+(.+?)\s*$/);
    if (m) {
      if (cur.title || cur.body.some((x) => x.trim())) sections.push({ title: cur.title, text: cur.body.join('\n').trim() });
      cur = { title: m[1], body: [] };
    } else {
      cur.body.push(line);
    }
  }
  if (cur.title || cur.body.some((x) => x.trim())) sections.push({ title: cur.title, text: cur.body.join('\n').trim() });
  return sections;
}

/** chat 模式过滤掉仅用于 QQ 仿真/工具协议的小节，并在 limit 内按段落边界截断 */
function selectRoleText(md, limit = DEFAULT_LIMIT) {
  const cap = clampLimit(limit);
  const secs = parseRoleSections(md).filter((s) => !/仿真|协议|工具|OneBot/i.test(s.title));
  const raw = secs.length
    ? secs.map((s) => (s.title ? `## ${s.title}\n${s.text}` : s.text)).filter(Boolean).join('\n\n')
    : String(md || '').trim();
  if (raw.length <= cap) return raw;
  const slice = raw.slice(0, cap);
  const para = slice.lastIndexOf('\n\n');
  if (para > cap * 0.5) return slice.slice(0, para).trim();
  const nl = slice.lastIndexOf('\n');
  if (nl > cap * 0.5) return slice.slice(0, nl).trim();
  return slice.trim();
}

function roleCharStats(md, limit = DEFAULT_LIMIT) {
  const totalChars = String(md || '').length;
  const injectedChars = selectRoleText(md, limit).length;
  return { totalChars, injectedChars, estTokens: Math.round(injectedChars * 0.85) };
}

function createPersonas(store) {
  const load = () => {
    const d = store.load('personas', null);
    if (d && Array.isArray(d.list)) {
      return { active: d.active || null, limit: clampLimit(d.limit ?? DEFAULT_LIMIT), list: d.list };
    }
    return { active: null, limit: DEFAULT_LIMIT, list: [] };
  };
  const write = (data) => {
    store.save('personas', data);
    return data;
  };

  function list() {
    const data = load();
    return {
      active: data.active,
      limit: data.limit,
      list: data.list.map((p) => ({ ...p, ...roleCharStats(p.text, data.limit) })),
    };
  }

  function get(id) {
    const data = load();
    const item = data.list.find((x) => x.id === id) || null;
    return item ? { ...item, ...roleCharStats(item.text, data.limit) } : null;
  }

  function save({ id, name, text, source = '' } = {}) {
    const cleanName = String(name || '').trim();
    if (!NAME_RE.test(cleanName)) throw new Error('名字只能用中文、字母、数字、下划线或横线（1～40 字）');
    const cleanText = String(text || '').replace(/\r\n/g, '\n').trim();
    if (!cleanText) throw new Error('人格内容不能为空');
    const data = load();
    const now = Date.now();
    // 同名保存 = 覆盖；否则按 id 更新或新建
    const byName = data.list.find((x) => x.name === cleanName);
    const byId = id ? data.list.find((x) => x.id === id) : null;
    const target = byName || byId;
    let savedId;
    if (target) {
      target.name = cleanName;
      target.text = cleanText;
      if (source) target.source = source;
      target.updatedAt = now;
      savedId = target.id;
    } else {
      let nextId = slugify(cleanName);
      while (data.list.some((x) => x.id === nextId)) nextId = `${slugify(cleanName)}-${Math.floor(Math.random() * 1000)}`;
      savedId = nextId;
      data.list.push({ id: savedId, name: cleanName, text: cleanText, ...(source ? { source } : {}), updatedAt: now });
    }
    write(data);
    return { ok: true, id: savedId, ...list() };
  }

  function remove(id) {
    const data = load();
    const idx = data.list.findIndex((x) => x.id === id);
    if (idx < 0) return { ok: false, error: '找不到这个人设', ...list() };
    data.list.splice(idx, 1);
    if (data.active === id) data.active = null;
    write(data);
    return { ok: true, ...list() };
  }

  function setActive(id) {
    const data = load();
    if (id === null || id === '') {
      data.active = null;
      write(data);
      return { ok: true, ...list() };
    }
    if (!data.list.some((x) => x.id === id)) throw new Error('找不到这个人设');
    data.active = id;
    write(data);
    return { ok: true, ...list() };
  }

  function setLimit(n) {
    const data = load();
    data.limit = clampLimit(n);
    write(data);
    return { ok: true, ...list() };
  }

  function activeText() {
    const data = load();
    if (!data.active) return '';
    const item = data.list.find((x) => x.id === data.active);
    if (!item) return '';
    return selectRoleText(item.text, data.limit);
  }

  function presets() {
    return PRESETS.map((p) => ({ key: p.key, name: p.name, source: p.source }));
  }

  function importPreset(key) {
    const p = PRESETS.find((x) => x.key === key);
    if (!p) throw new Error('没有这个预设');
    return save({ name: p.name, text: p.text, source: p.source });
  }

  return { list, get, save, remove, setActive, setLimit, activeText, presets, importPreset };
}

module.exports = {
  DEFAULT_LIMIT,
  MIN_LIMIT,
  MAX_LIMIT,
  parseRoleSections,
  selectRoleText,
  roleCharStats,
  createPersonas,
};
