// 她能住进的平台：插件清单。界面（发现探索 › 平台插件）完全照这张表画。
//
// 插件都内置在大肥鱼里，点“+”是安装：按 install 里的步骤做检查和初始化（进度条显示的就是这些步骤），
// 装好以后进详情页填设置、登录、连接。没装的插件不会运行，也不会碰网络。
// availability：ready = 现在就能装；planned = 以后开放，只能先看看。

const LLONEBOT_URL = 'https://github.com/LLOneBot/LuckyLilliaBot';
/** 旧名字，外部链接白名单还在用 */
const NAPCAT_URL = 'https://github.com/NapNeko/NapCatQQ';

/** 内容平台共用的两个开关 */
const contentFields = (canWrite = true) => [
  { key: 'read', label: '允许她来这里看内容', type: 'bool', default: true },
  ...(canWrite ? [{ key: 'write', label: '允许她发言（每次发之前要你同意）', type: 'bool', default: false }] : []),
];

const PLATFORMS = [
  {
    id: 'qq',
    name: 'QQ',
    group: 'chat',
    availability: 'ready',
    stage: 'v0.4',
    version: '1.1.0',
    color: '#1d9bf0',
    mark: 'Q',
    desc: '用你的 QQ 小号和她聊天，她也会主动找你。支持所有 OneBot 11 协议端。',
    does: ['和你私聊', '在你指定的群里，被 @ 时回复', '想你了主动在 QQ 上找你'],
    risk: '登录的是你自己的 QQ 号，腾讯会打击第三方客户端，有被风控、封号的可能，一定要用小号。SnowLuma 已下架、NapCat 已停止发布；已经装好的照样能用，新装推荐 LuckyLilliaBot。如果本机还有别的机器人（比如 qq-bridge）连着同一个协议端，它们会一起回复，可以先打开“只听不回”。',
    login: '内置 LuckyLilliaBot（点“开启”才从官方发布页下载，扫码登录小号），或者连接其他任何 OneBot 11 协议端（SnowLuma、NeroNet、NapCat、Lagrange……），四种网络方式都支持',
    builtin: { name: 'LuckyLilliaBot', repo: 'https://github.com/LLOneBot/LuckyLilliaBot', license: 'GPL-2.0', size: '约 91 MB' },
    transports: [
      { key: 'ws-forward', name: '正向 WebSocket', hint: '大肥鱼连协议端的 WebSocket 服务器', impl: 'wsServers / WebSocket 服务器' },
      { key: 'ws-reverse', name: '反向 WebSocket', hint: '协议端连大肥鱼开的 WebSocket', impl: 'wsClients / WebSocket 客户端' },
      { key: 'http', name: 'HTTP', hint: '大肥鱼调协议端的 HTTP 接口，协议端把事件 POST 过来', impl: 'httpServers + httpClients / HTTP 服务器 + HTTP 客户端' },
    ],
    fields: [
      { key: 'provider', label: '协议端', type: 'choice', default: 'builtin', options: [['builtin', '内置 LuckyLilliaBot'], ['external', '连接其他协议端']], section: 'conn' },
      { key: 'botQQ', label: '机器人 QQ 号（小号，可选，填了下次自动登录）', type: 'digits', min: 5, max: 12, placeholder: '比如 87654321', section: 'conn', when: { provider: 'builtin' } },
      { key: 'headless', label: '无头模式（不需要 QQ 客户端，但官方说有掉线风险）', type: 'bool', default: false, advanced: true, section: 'conn', when: { provider: 'builtin' } },
      { key: 'builtinWsPort', label: '内置协议端的 WebSocket 端口', type: 'port', default: 3101, advanced: true, section: 'conn', when: { provider: 'builtin' } },
      { key: 'builtinWebuiPort', label: '内置协议端管理界面端口', type: 'port', default: 3180, advanced: true, section: 'conn', when: { provider: 'builtin' } },
      { key: 'transport', label: '连接方式', type: 'choice', default: 'ws-forward', options: [['ws-forward', '正向 WebSocket'], ['ws-reverse', '反向 WebSocket'], ['http', 'HTTP（接口 + 上报）']], section: 'conn', when: { provider: 'external' } },
      { key: 'wsUrl', label: '协议端的 WebSocket 地址', type: 'ws-url', default: 'ws://127.0.0.1:3001', section: 'conn', when: { provider: 'external', transport: 'ws-forward' } },
      { key: 'reversePort', label: '大肥鱼监听的端口', type: 'port', default: 8643, section: 'conn', when: { provider: 'external', transport: 'ws-reverse' }, hint: '在协议端的“WebSocket 客户端”里填 ws://127.0.0.1:{reversePort}/onebot/v11/ws' },
      { key: 'httpUrl', label: '协议端的 HTTP 地址', type: 'http-url', default: 'http://127.0.0.1:3000', section: 'conn', when: { provider: 'external', transport: 'http' } },
      { key: 'postPort', label: '大肥鱼接收上报的端口', type: 'port', default: 8644, section: 'conn', when: { provider: 'external', transport: 'http' }, hint: '在协议端的“HTTP 客户端 / 上报”里填 http://127.0.0.1:{postPort}/onebot/v11/event' },
      { key: 'ownerQQ', label: '你的 QQ 号（大号，管理员）', type: 'digits', min: 5, max: 12, required: true, placeholder: '比如 12345678', section: 'access' },
      { key: 'groups', label: '允许她说话的群（群号，逗号分开）', type: 'digits-list', min: 5, max: 12, placeholder: '不填就不进任何群', section: 'access' },
      { key: 'friends', label: '允许私聊她的其他 QQ（逗号分开）', type: 'digits-list', min: 5, max: 12, placeholder: '不填就只回你一个人', section: 'access' },
      { key: 'denyGroups', label: '拒绝的群（黑名单，连记都不记）', type: 'digits-list', min: 5, max: 12, placeholder: '', section: 'access', advanced: true },
      { key: 'denyUsers', label: '拒绝的 QQ（黑名单，连记都不记）', type: 'digits-list', min: 5, max: 12, placeholder: '', section: 'access', advanced: true },
      { key: 'atOnly', label: '群里只有被 @ 才回', type: 'bool', default: true, section: 'behavior' },
      { key: 'blockNotice', label: '别人想教她做坏事被拦下时，在群里回一句', type: 'bool', default: true, section: 'behavior' },
      { key: 'proactive', label: '允许她主动在 QQ 上找你', type: 'bool', default: true, section: 'behavior' },
      { key: 'listenOnly', label: '只听不回（静默：只记下，谁都不回）', type: 'bool', default: false, section: 'behavior' },
    ],
    secret: { key: 'token', label: '访问令牌', hint: '和协议端里设的 access token 一致。协议端已经设好了，就把它粘贴进来；还没设，就点“生成”再复制过去', paste: true },
    guide: [
      '内置协议端：点“下载并开启 LuckyLilliaBot”（约 91 MB，从官方 GitHub Release 下载并校验）。它会自己拉起一个 QQ，用给她的小号扫码登录（别和你正在用的 QQ 是同一个号）。',
      '已经在用别的协议端（SnowLuma、NeroNet、NapCat……）：选“连接其他协议端”，点“从文件夹导入”选它的目录，或者“探测本机协议端”。',
      '填你自己的 QQ 号（大号），打开右上角的开关。',
      '用大号给小号发一句话。看到“已连接”并收到她的回复，就成功了。',
    ],
    externalGuide: { text: '其他协议端推荐 LuckyLilliaBot（GPL-2.0，还在更新）。', link: { label: 'LuckyLilliaBot 仓库', url: LLONEBOT_URL } },
    install: [
      { key: 'runtime', label: '检查运行环境' },
      { key: 'data', label: '准备插件数据目录' },
      { key: 'token', label: '生成访问令牌' },
      { key: 'core', label: '接到她的生命核心' },
    ],
  },
  {
    id: 'wechat',
    name: '微信',
    group: 'chat',
    availability: 'ready',
    stage: 'v0.4',
    version: '1.0.0',
    color: '#07c160',
    mark: '微',
    desc: '在微信里和你聊天。走腾讯的微信机器人接口，扫码登录。',
    does: ['和你私聊', '想你了主动在微信上找你'],
    risk: '扫码授权的是你自己的微信，授权可以随时在手机上解除。微信机器人接口还在测试阶段，可能随时调整；只有扫码的那个微信能和她说话。',
    login: '微信扫码（腾讯 iLink 机器人接口）；也可以在“高级”里改用本机 Hook',
    fields: [
      { key: 'mode', label: '连接方式', type: 'choice', default: 'ilink', options: [['ilink', '扫码登录（推荐）'], ['hook', '本机 Hook（OneBot）']], advanced: true },
      { key: 'proactive', label: '允许她主动在微信上找你', type: 'bool', default: true },
      { key: 'ownerWxid', label: '你的微信 wxid', type: 'text', placeholder: '例如 wxid_xxxxxxxxxxxx', when: { mode: 'hook' } },
      { key: 'private', label: '允许接收的私聊 ID（逗号分隔）', type: 'text-list', placeholder: '留空则不接收私聊', when: { mode: 'hook' } },
      { key: 'groups', label: '允许接收的群 ID（逗号分隔）', type: 'text-list', placeholder: '留空则不接收群聊', when: { mode: 'hook' } },
      { key: 'port', label: 'OneBot 监听端口', type: 'port', default: 11229, advanced: true, when: { mode: 'hook' } },
    ],
    guide: [
      '打开右上角的开关，点“扫码登录”。',
      '用你自己的微信扫码，在手机上确认。',
      '扫码以后，用这个微信给她发一句话，她就会回你。',
    ],
    hookGuide: [
      '准备与微信客户端版本匹配、且你有合法使用许可的 WeChat-Hook，并启动微信登录账号。',
      '在 Hook 的 OneBot 设置里填写 ws://127.0.0.1:{port}/ws。',
      '填入自己的 wxid 和允许的私聊或群 ID，打开右上角的开关。',
    ],
    install: [
      { key: 'network', label: '检查能否连到微信服务' },
      { key: 'data', label: '准备插件数据目录' },
      { key: 'qr', label: '准备扫码登录' },
      { key: 'core', label: '接到她的生命核心' },
    ],
  },
  { id: 'bilibili', name: 'B 站', group: 'content', availability: 'planned', stage: '阶段 4', color: '#fb7299', mark: 'B', desc: '自己刷视频、看字幕“吃饭”，把看到的有意思的东西讲给你听。', does: ['看视频、读字幕和弹幕', '发评论（要你同意）'], risk: '用的是你提供的账号，发言过多可能触发风控。', fields: contentFields() },
  { id: 'novel', name: '小说', group: 'content', availability: 'planned', stage: '阶段 4', color: '#c9853f', mark: '书', desc: '读你推荐的小说，读完写读后感，记住剧情和人物。', does: ['读本地 txt、epub 或你给的链接', '每章写读书笔记'], risk: '只读你给她的书。', fields: contentFields(false) },
  {
    id: 'douyin',
    name: '抖音',
    group: 'content',
    availability: 'ready',
    stage: 'v0.4',
    version: '1.0.0',
    color: '#25f4ee',
    mark: '抖',
    desc: '她自己刷抖音，看到的东西会记住，喜欢的话题会变成她的兴趣。',
    does: ['刷推荐视频，记住标题、作者和话题', '喜欢的话题变成她的兴趣，好奇心得到满足', '留言（以后开放，每次要你同意）'],
    risk: '抖音没有开放接口，她是在大肥鱼里的一个独立浏览器窗口里刷，登录的是你扫码的账号。刷得太频繁可能遇到验证码，需要你在窗口里点一下；建议用小号。',
    login: '在大肥鱼里打开抖音网页，用抖音 App 扫码',
    fields: [
      { key: 'watch', label: '让她自己去刷', type: 'bool', default: true },
      { key: 'perSession', label: '每次刷几条', type: 'int', min: 1, max: 20, default: 6 },
      { key: 'sessionsPerDay', label: '每天最多刷几次', type: 'int', min: 1, max: 12, default: 3 },
      { key: 'showWindow', label: '刷的时候把窗口显示出来', type: 'bool', default: false, advanced: true },
    ],
    guide: [
      '打开右上角的开关，点“登录抖音”。',
      '在弹出的抖音窗口里用抖音 App 扫码登录，登录好关掉窗口就行。',
      '之后她会按下面的设置自己去刷；也可以点“现在去刷”。',
    ],
    install: [
      { key: 'partition', label: '准备独立的浏览器空间' },
      { key: 'network', label: '检查能否连到抖音' },
      { key: 'data', label: '准备插件数据目录' },
      { key: 'core', label: '接到她的生命核心' },
    ],
  },
  { id: 'xiaohongshu', name: '小红书', group: 'content', availability: 'planned', stage: '阶段 5', color: '#ff2442', mark: '红', desc: '看笔记、收藏喜欢的东西。', does: ['看笔记', '评论（要你同意）'], risk: '没有开放接口，只能模拟网页操作，风控风险高。', fields: contentFields() },
  { id: 'x', name: 'X', group: 'content', availability: 'planned', stage: '阶段 5', color: '#8899a6', mark: 'X', desc: '关注感兴趣的话题。', does: ['刷动态', '发帖和回复（要你同意）'], risk: '读取需要付费的官方接口。', fields: contentFields() },
  { id: 'youtube', name: 'YouTube', group: 'content', availability: 'planned', stage: '阶段 5', color: '#ff0033', mark: '▶', desc: '看视频、学东西。', does: ['看视频、读字幕', '发评论（要你同意）'], risk: '发评论消耗每日配额。', fields: contentFields() },
];

const byId = (id) => PLATFORMS.find((p) => p.id === id);

/** 字段在当前设置下是否生效（when: {mode:'hook'} 这种） */
function active(f, values) {
  if (!f.when) return true;
  return Object.entries(f.when).every(([k, v]) => values[k] === v);
}

const splitList = (v) => String(Array.isArray(v) ? v.join(',') : v ?? '').split(/[,，、\s]+/).map((x) => x.trim()).filter(Boolean);

/** 用户填的值 → 规范后的值；错误用人话写 */
function validate(id, values = {}) {
  const p = byId(id);
  if (!p) return { ok: false, errors: { _: '没有这个平台' }, values: {} };
  const out = {};
  const errors = {};
  // 先定下 choice 字段，后面按 when 决定哪些字段生效
  for (const f of p.fields.filter((x) => x.type === 'choice')) {
    const v = values[f.key];
    out[f.key] = f.options.some(([k]) => k === v) ? v : f.default;
  }
  for (const f of p.fields) {
    if (f.type === 'choice') continue;
    const v = values[f.key];
    const on = active(f, out);
    if (f.type === 'bool') {
      out[f.key] = v == null ? !!f.default : !!v;
    } else if (f.type === 'text') {
      const s = String(v ?? '').trim();
      if (s) out[f.key] = s.slice(0, 200);
    } else if (f.type === 'text-list') {
      const list = splitList(v);
      if (on && list.some((x) => x.length > 128)) { errors[f.key] = '单个 ID 不能超过 128 个字符'; continue; }
      out[f.key] = [...new Set(list)];
    } else if (f.type === 'digits') {
      const s = String(v ?? '').trim();
      if (!s) { if (f.required && on) errors[f.key] = `请填${f.label.replace(/（.*）/, '')}`; continue; }
      if (!/^\d+$/.test(s) || s.length < f.min || s.length > f.max) { errors[f.key] = `QQ 号是 ${f.min} 到 ${f.max} 位数字`; continue; }
      out[f.key] = s;
    } else if (f.type === 'digits-list') {
      const list = splitList(v);
      const bad = list.filter((x) => !/^\d+$/.test(x) || x.length < f.min || x.length > f.max);
      if (bad.length) { errors[f.key] = `群号是 ${f.min} 到 ${f.max} 位数字，这些不对：${bad.slice(0, 3).join('、')}`; continue; }
      out[f.key] = [...new Set(list)];
    } else if (f.type === 'port') {
      const n = v == null || v === '' ? f.default : Number(v);
      if (!Number.isInteger(n) || n < 1024 || n > 65535) { errors[f.key] = '端口要在 1024 到 65535 之间'; continue; }
      out[f.key] = n;
    } else if (f.type === 'int') {
      const n = v == null || v === '' ? f.default : Number(v);
      if (!Number.isInteger(n) || n < f.min || n > f.max) { errors[f.key] = `要在 ${f.min} 到 ${f.max} 之间`; continue; }
      out[f.key] = n;
    } else if (f.type === 'ws-url' || f.type === 'http-url') {
      const s = String(v ?? '').trim() || f.default;
      let u = null;
      try { u = new URL(s); } catch { /* 下面报错 */ }
      // 只连本机：令牌和聊天内容都不出这台电脑
      const proto = f.type === 'ws-url' ? /^wss?:$/ : /^https?:$/;
      if (!u || !proto.test(u.protocol) || !['127.0.0.1', 'localhost', '[::1]'].includes(u.hostname) || u.username || u.password) {
        errors[f.key] = `只能是本机的地址，比如 ${f.default}`;
        continue;
      }
      out[f.key] = s.replace(/\/$/, '');
    }
  }
  return { ok: !Object.keys(errors).length, errors, values: out };
}

/**
 * 给界面的清单：定义 + 安装状态 + 当前设置 + 运行状态。令牌只给“有没有”，不给内容。
 * @param {object} saved  settings.channels（各平台的设置）
 * @param {(name:string)=>boolean} hasSecret
 * @param {object} [installed]  settings.plugins：{ [id]: { version, installedAt, enabled } }
 * @param {(id:string)=>object|null} [runtime]  插件运行状态
 */
function list(saved = {}, hasSecret = () => false, installed = {}, runtime = () => null) {
  return PLATFORMS.map((p) => {
    const values = saved[p.id] || null;
    const inst = installed[p.id] || null;
    const status = p.availability === 'planned' ? 'planned' : !inst ? 'available' : inst.enabled ? 'enabled' : 'installed';
    const defaults = validate(p.id, {}).values;
    const { install, ...def } = p;
    return {
      ...def,
      installSteps: install || [],
      values: { ...defaults, ...(values || {}) },
      configured: !!values,
      installed: inst ? { version: inst.version, installedAt: inst.installedAt } : null,
      enabled: !!inst?.enabled,
      status,
      runtime: inst ? runtime(p.id) : null,
      secretSet: p.secret ? hasSecret(`channel:${p.id}:${p.secret.key}`) : false,
    };
  });
}

module.exports = { PLATFORMS, NAPCAT_URL, LLONEBOT_URL, byId, validate, list, active };
