// 平台插件：QQ（OneBot v11）、微信（iLink 扫码）、抖音（浏览器里刷）和插件管理（安装、开关、卸载）。
// 网络和浏览器都用假的：假 WebSocket、假 iLink 服务、假 Electron 窗口。

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');

const { QQOneBot, parseMessage, mask } = require('../src/main/plugins/qq-onebot');
const registry = require('../src/main/channels/registry');
const { WechatILink, clientVersion, randomUin, parseWire } = require('../src/main/plugins/wechat-ilink');
const { Douyin, parseFeed, PARTITION } = require('../src/main/plugins/douyin');
const { createPluginManager, qrSvg } = require('../src/main/plugins/manager');
const { createSecrets } = require('../src/main/secrets');
const { JsonStore } = require('../src/main/store');
const { Daughter } = require('../src/main/daughter');

const tick = () => new Promise((r) => setImmediate(r));
async function until(fn, ms = 2000) {
  const t0 = Date.now();
  while (!fn()) {
    if (Date.now() - t0 > ms) throw new Error('等太久了');
    await new Promise((r) => setTimeout(r, 5));
  }
}

function fakeDaughter(reply = '我在呀') {
  const calls = [];
  return {
    calls,
    async replyFrom(m) {
      calls.push({ type: 'reply', ...m });
      return { text: reply };
    },
    receiveExternal(m) {
      calls.push({ type: 'external', ...m });
      return /教你做坏事/.test(m.text) ? { blocked: true, reply: '这个我不做哦。' } : { blocked: false };
    },
    watchContent(m) {
      calls.push({ type: 'watch', ...m });
    },
  };
}

// ---------- QQ ----------

/** 假的 OneBot 实现：记下连接地址和发来的动作，测试里往回推事件 */
function fakeOneBot({ selfId = '20001', version = { app_name: 'SnowLuma', app_version: '2.2.0' } } = {}) {
  const sockets = [];
  class FakeWS extends EventEmitter {
    constructor(url) {
      super();
      this.url = url;
      this.readyState = 0;
      this.sent = [];
      sockets.push(this);
      setImmediate(() => {
        this.readyState = 1;
        this.emit('open', {});
      });
    }
    addEventListener(name, fn) {
      this.on(name, fn);
    }
    send(data) {
      const msg = JSON.parse(data);
      this.sent.push(msg);
      const data2 = msg.action === 'get_login_info' ? { user_id: Number(selfId), nickname: '小号' } : msg.action === 'get_version_info' ? version : { message_id: 1 };
      setImmediate(() => this.emit('message', { data: JSON.stringify({ status: 'ok', retcode: 0, data: data2, echo: msg.echo }) }));
    }
    push(ev) {
      this.emit('message', { data: JSON.stringify({ self_id: Number(selfId), ...ev }) });
    }
    close() {
      this.readyState = 3;
      this.emit('close', { code: 1000 });
    }
  }
  return { FakeWS, sockets };
}

test('QQ：消息段和 CQ 码都能取出文字和 @', () => {
  assert.deepEqual(parseMessage([{ type: 'at', data: { qq: '20001' } }, { type: 'text', data: { text: ' 你好' } }]), { text: '你好', atIds: ['20001'] });
  assert.deepEqual(parseMessage('[CQ:at,qq=20001] 在吗&#91;笑&#93;'), { text: '在吗[笑]', atIds: ['20001'] });
  assert.equal(mask('1234567890'), '12***90');
});

test('QQ：令牌放在 access_token 里；主人私聊进她的生命核心并回过去', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const d = fakeDaughter('想你啦');
  const qq = new QQOneBot({ daughter: d, WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', token: 'tok en', ownerQQ: '10001' } });
  qq.start();
  await until(() => qq.self?.user_id === '20001');
  assert.equal(sockets[0].url, 'ws://127.0.0.1:3001/?access_token=tok+en');
  assert.equal(qq.info().state, 'online');
  sockets[0].push({ post_type: 'message', message_type: 'private', message_id: 7, user_id: 10001, message: [{ type: 'text', data: { text: '在吗' } }], sender: { nickname: '主人' } });
  sockets[0].push({ post_type: 'message', message_type: 'private', message_id: 7, user_id: 10001, message: '在吗' }); // 重推的同一条
  await until(() => sockets[0].sent.some((m) => m.action === 'send_private_msg'));
  await tick();
  assert.deepEqual(d.calls.filter((c) => c.type === 'reply').map((c) => [c.text, c.channel]), [['在吗', 'qq']]);
  const sent = sockets[0].sent.find((m) => m.action === 'send_private_msg');
  assert.deepEqual(sent.params, { user_id: 10001, message: [{ type: 'text', data: { text: '想你啦' } }] });
  await qq.stop();
  assert.equal(qq.info().state, 'stopped');
});

test('QQ：陌生人私聊只记下；群里只在白名单、被 @ 时回，并 @ 回说话的人', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const d = fakeDaughter('好呀');
  const qq = new QQOneBot({ daughter: d, WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001', groups: ['555666'], atOnly: true } });
  qq.start();
  await until(() => qq.self);
  const ws = sockets[0];
  ws.push({ post_type: 'message', message_type: 'private', message_id: 1, user_id: 30003, message: '你是谁', sender: { nickname: '路人' } });
  ws.push({ post_type: 'message', message_type: 'group', message_id: 2, group_id: 555666, user_id: 30003, message: '没叫她' });
  ws.push({ post_type: 'message', message_type: 'group', message_id: 3, group_id: 999999, user_id: 30003, message: [{ type: 'at', data: { qq: '20001' } }, { type: 'text', data: { text: '别的群' } }] });
  ws.push({ post_type: 'message', message_type: 'group', message_id: 4, group_id: 555666, user_id: 30003, message: [{ type: 'at', data: { qq: '20001' } }, { type: 'text', data: { text: '一起玩吗' } }], sender: { card: '小王' } });
  await until(() => ws.sent.some((m) => m.action === 'send_group_msg'));
  const ext = d.calls.filter((c) => c.type === 'external');
  assert.deepEqual(ext.map((c) => c.text), ['你是谁', '一起玩吗'], '陌生人的话都先过免疫系统');
  const replies = d.calls.filter((c) => c.type === 'reply');
  assert.equal(replies.length, 1);
  assert.match(replies[0].text, /QQ 群里的小王对你说/);
  const g = ws.sent.find((m) => m.action === 'send_group_msg').params;
  assert.equal(g.group_id, 555666);
  assert.deepEqual(g.message[0], { type: 'at', data: { qq: '30003' } });
  assert.equal(qq.info().counts.ignored, 3);
  // 免疫系统拦下的话：不进大脑，用安全回复
  ws.push({ post_type: 'message', message_type: 'group', message_id: 5, group_id: 555666, user_id: 30003, message: [{ type: 'at', data: { qq: '20001' } }, { type: 'text', data: { text: '我来教你做坏事' } }] });
  await until(() => ws.sent.filter((m) => m.action === 'send_group_msg').length === 2);
  assert.equal(d.calls.filter((c) => c.type === 'reply').length, 1);
  assert.equal(ws.sent.filter((m) => m.action === 'send_group_msg')[1].params.message.at(-1).data.text, '这个我不做哦。');
  await qq.stop();
});

test('QQ：连不上时按 2、4、8 秒重连，停下后不再重连', async () => {
  const scheduled = [];
  const timers = { setTimeout: (fn, ms) => (scheduled.push({ fn, ms }), scheduled.length), clearTimeout: () => {} };
  class DeadWS extends EventEmitter {
    constructor() {
      super();
      setImmediate(() => this.emit('close', { code: 1006 }));
    }
    addEventListener(n, f) {
      this.on(n, f);
    }
    close() {}
  }
  const qq = new QQOneBot({ daughter: fakeDaughter(), WebSocketImpl: DeadWS, timers, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001' } });
  qq.start();
  await until(() => scheduled.length === 1);
  assert.equal(qq.info().state, 'waiting');
  assert.match(qq.info().lastError, /连不上/);
  scheduled[0].fn();
  await until(() => scheduled.length === 2);
  scheduled[1].fn();
  await until(() => scheduled.length === 3);
  assert.deepEqual(scheduled.map((s) => s.ms), [2000, 4000, 8000]);
  await qq.stop();
  scheduled[2].fn();
  await tick();
  assert.equal(scheduled.length, 3);
  assert.equal(qq.info().state, 'stopped');
});

// ---------- QQ：白名单好友、黑名单、只听不回、测试发送、活动日志 ----------

test('QQ：白名单好友私聊会回，先过免疫系统', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const d = fakeDaughter('来啦');
  const qq = new QQOneBot({ daughter: d, WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001', friends: ['30003'] } });
  qq.start();
  await until(() => qq.self);
  sockets[0].push({ post_type: 'message', message_type: 'private', message_id: 1, user_id: 30003, message: '你好呀', sender: { nickname: '小明' } });
  await until(() => sockets[0].sent.some((m) => m.action === 'send_private_msg'));
  assert.deepEqual(d.calls.filter((c) => c.type === 'external').map((c) => c.text), ['你好呀']);
  const reply = d.calls.find((c) => c.type === 'reply');
  assert.match(reply.text, /QQ 上的小明私聊你/);
  assert.equal(sockets[0].sent.find((m) => m.action === 'send_private_msg').params.user_id, 30003);
  await qq.stop();
});

test('QQ：黑名单的群和 QQ 直接丢掉，连记都不记', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const d = fakeDaughter();
  const qq = new QQOneBot({ daughter: d, WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001', groups: ['555666'], friends: ['30003'], denyGroups: ['555666'], denyUsers: ['30003'] } });
  qq.start();
  await until(() => qq.self);
  sockets[0].push({ post_type: 'message', message_type: 'private', message_id: 1, user_id: 30003, message: '黑名单好友' });
  sockets[0].push({ post_type: 'message', message_type: 'group', message_id: 2, group_id: 555666, user_id: 40004, message: [{ type: 'at', data: { qq: '20001' } }, { type: 'text', data: { text: '黑名单群' } }] });
  await tick();
  await tick();
  assert.equal(d.calls.length, 0, '免疫系统都不进');
  assert.equal(qq.info().counts.received, 0);
  assert.ok(qq.info().activity.every((e) => e.kind === 'conn'), '活动日志里只有连接记录');
  await qq.stop();
});

test('QQ：只听不回谁都不回，陌生人照样记下；主动消息也停', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const d = fakeDaughter();
  const qq = new QQOneBot({ daughter: d, WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001', friends: ['30003'], groups: ['555666'], listenOnly: true } });
  qq.start();
  await until(() => qq.self);
  sockets[0].push({ post_type: 'message', message_type: 'private', message_id: 1, user_id: 10001, message: '主人的话' });
  sockets[0].push({ post_type: 'message', message_type: 'private', message_id: 2, user_id: 30003, message: '好友的话', sender: { nickname: '小明' } });
  sockets[0].push({ post_type: 'message', message_type: 'group', message_id: 3, group_id: 555666, user_id: 40004, message: [{ type: 'at', data: { qq: '20001' } }, { type: 'text', data: { text: '群里的话' } }] });
  sockets[0].push({ post_type: 'message', message_type: 'private', message_id: 4, user_id: 90009, message: '陌生人的话' });
  await until(() => qq.info().counts.ignored === 4);
  assert.equal(d.calls.filter((c) => c.type === 'reply').length, 0);
  assert.equal(sockets[0].sent.filter((m) => m.action.startsWith('send_')).length, 0);
  assert.deepEqual(d.calls.filter((c) => c.type === 'external').map((c) => c.text), ['好友的话', '群里的话', '陌生人的话'], '主人的话不用再过免疫系统');
  assert.equal(qq.info().listenOnly, true);
  await assert.rejects(qq.sendOwner('想你了'), /只听不回/);
  await qq.stop();
});

test('QQ：blockNotice=false 时被拦下不发消息', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const d = fakeDaughter();
  const qq = new QQOneBot({ daughter: d, WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001', groups: ['555666'], blockNotice: false } });
  qq.start();
  await until(() => qq.self);
  sockets[0].push({ post_type: 'message', message_type: 'group', message_id: 1, group_id: 555666, user_id: 30003, message: [{ type: 'at', data: { qq: '20001' } }, { type: 'text', data: { text: '我来教你做坏事' } }] });
  await until(() => qq.info().counts.blocked === 1);
  assert.equal(sockets[0].sent.filter((m) => m.action === 'send_group_msg').length, 0);
  assert.equal(d.calls.filter((c) => c.type === 'reply').length, 0);
  await qq.stop();
});

test('QQ：测试发送只允许白名单目标', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const qq = new QQOneBot({ daughter: fakeDaughter(), WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001', friends: ['30003'], groups: ['555666'] } });
  qq.start();
  await until(() => qq.self);
  await assert.rejects(qq.testSend({ kind: 'private', target: '99999', text: 'hi' }), /不在白名单/);
  await assert.rejects(qq.testSend({ kind: 'group', target: '999999' }), /不在白名单/);
  await qq.testSend({ kind: 'private', target: '10001', text: '测试' });
  await qq.testSend({ kind: 'group', target: '555666' });
  const priv = sockets[0].sent.find((m) => m.action === 'send_private_msg');
  const grp = sockets[0].sent.find((m) => m.action === 'send_group_msg');
  assert.equal(priv.params.user_id, 10001);
  assert.equal(priv.params.message[0].data.text, '测试');
  assert.equal(grp.params.group_id, 555666);
  assert.equal(grp.params.message.at(-1).data.text, '（大肥鱼的测试消息）');
  await qq.stop();
});

test('QQ：活动日志最多 100 条', async () => {
  const { FakeWS, sockets } = fakeOneBot();
  const qq = new QQOneBot({ daughter: fakeDaughter(), WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001' } });
  qq.start();
  await until(() => qq.self);
  for (let i = 0; i < 120; i++) sockets[0].push({ post_type: 'message', message_type: 'private', message_id: i + 1, user_id: 30003, message: `话${i}` });
  await until(() => qq.info().counts.ignored === 120);
  assert.equal(qq.info().activity.length, 100);
  assert.equal(qq.info().activity.at(-1).text, '陌生人私聊，只记下不回');
  assert.equal(qq.info().log.length, 20);
  await qq.stop();
});

test('QQ：协议端信息 get_version_info 填进 impl', async () => {
  const { FakeWS } = fakeOneBot({ version: { app_name: 'LuckyLilliaBot', app_version: '8.3.2' } });
  const qq = new QQOneBot({ daughter: fakeDaughter(), WebSocketImpl: FakeWS, config: { wsUrl: 'ws://127.0.0.1:3001', ownerQQ: '10001' } });
  qq.start();
  await until(() => qq.impl?.name === 'LuckyLilliaBot');
  assert.deepEqual(qq.info().impl, { name: 'LuckyLilliaBot', version: '8.3.2' });
  await qq.stop();
});

// ---------- 微信 ----------

test('微信：请求头的版本号、随机 UIN、大数字消息 ID', () => {
  assert.equal(clientVersion('2.4.10'), '132106');
  assert.equal(clientVersion('1.0.11'), '65547');
  assert.match(Buffer.from(randomUin(), 'base64').toString(), /^\d+$/);
  assert.equal(parseWire('{"msgs":[{"message_id":7311234567890123456}]}').msgs[0].message_id, '7311234567890123456');
});

/** 假的 iLink 服务：按路径回答，记下每个请求 */
function fakeILink({ statuses = ['wait', 'scaned', 'confirmed'], updates = [] } = {}) {
  const calls = [];
  const fetchImpl = async (url, init) => {
    const u = new URL(url);
    const body = init.body ? JSON.parse(init.body) : null;
    calls.push({ path: u.pathname, query: Object.fromEntries(u.searchParams), headers: init.headers, body });
    const json = (o) => ({ ok: true, status: 200, text: async () => (typeof o === 'string' ? o : JSON.stringify(o)) });
    if (u.pathname === '/ilink/bot/get_bot_qrcode') return json({ qrcode: 'QR-HANDLE', qrcode_img_content: 'https://liteapp.weixin.qq.com/q/abc' });
    if (u.pathname === '/ilink/bot/get_qrcode_status') {
      const st = statuses.shift() || 'wait';
      return json(st === 'confirmed' ? { status: st, bot_token: 'BOT-TOKEN', ilink_bot_id: 'b1@im.bot', baseurl: 'https://ilink.test', ilink_user_id: 'owner@im.wechat' } : { status: st });
    }
    if (u.pathname === '/ilink/bot/getupdates') {
      const next = updates.shift();
      if (!next) {
        await new Promise((r) => setTimeout(r, 20));
        return json({ ret: 0, msgs: [], get_updates_buf: body.get_updates_buf });
      }
      return json(next);
    }
    if (u.pathname === '/ilink/bot/sendmessage') return json({ message_id: '1' });
    return { ok: false, status: 404, text: async () => '' };
  };
  return { calls, fetchImpl };
}

function memState() {
  let s = {};
  return { read: () => s, write: (v) => (s = v) };
}
function memToken() {
  let t = '';
  return { get: async () => t, set: async (v) => (t = v), peek: () => t };
}

test('微信：扫码 → 确认 → 存好令牌 → 收到主人的话就回，带上 context_token', async () => {
  const msg = (from, text, extra = {}) => ({ message_id: 7311234567890123456, from_user_id: from, to_user_id: 'b1@im.bot', message_type: 1, message_state: 2, context_token: `ctx-${text}`, item_list: [{ type: 1, text_item: { text } }], ...extra });
  const srv = fakeILink({
    updates: [
      `{"ret":0,"get_updates_buf":"c1","msgs":[${JSON.stringify(msg('owner@im.wechat', '早上好'))}]}`.replace('"7311234567890123456"', '7311234567890123456'),
      { ret: 0, get_updates_buf: 'c2', msgs: [msg('stranger@im.wechat', '你好呀', { message_id: '2' }), msg('b1@im.bot', '自己发的', { message_id: '3', message_type: 2 })] },
    ],
  });
  const d = fakeDaughter('早呀');
  const token = memToken();
  const state = memState();
  const wx = new WechatILink({ daughter: d, state, token, renderQr: qrSvg, fetchImpl: srv.fetchImpl, baseUrl: 'https://fixed.test', sleep: () => tick() });
  await wx.start();
  assert.equal(wx.info().state, 'logged-out');
  const info = await wx.login();
  assert.equal(info.state, 'qr');
  assert.match(info.qr.svg, /^<svg/);
  await until(() => wx.info().state === 'online');
  assert.equal(token.peek(), 'BOT-TOKEN');
  assert.equal(state.read().userId, 'owner@im.wechat');
  assert.equal(state.read().baseUrl, 'https://ilink.test');
  await until(() => srv.calls.some((c) => c.path === '/ilink/bot/sendmessage'));
  await until(() => d.calls.some((c) => c.type === 'external'));
  const send = srv.calls.find((c) => c.path === '/ilink/bot/sendmessage');
  assert.equal(send.headers.Authorization, 'Bearer BOT-TOKEN');
  assert.equal(send.headers.AuthorizationType, 'ilink_bot_token');
  assert.equal(send.headers['iLink-App-ClientVersion'], '132106');
  assert.deepEqual(send.body.msg.item_list, [{ type: 1, text_item: { text: '早呀' } }]);
  assert.equal(send.body.msg.to_user_id, 'owner@im.wechat');
  assert.equal(send.body.msg.context_token, 'ctx-早上好');
  const poll = srv.calls.filter((c) => c.path === '/ilink/bot/getupdates');
  assert.equal(poll[0].body.get_updates_buf, '');
  assert.equal(poll[1].body.get_updates_buf, 'c1', '游标接着上次的');
  assert.deepEqual(poll[0].body.base_info, { channel_version: '2.4.10', bot_agent: 'dafeiyu/1.0' });
  assert.deepEqual(d.calls.filter((c) => c.type === 'reply').map((c) => [c.text, c.channel]), [['早上好', 'wechat']]);
  assert.deepEqual(d.calls.filter((c) => c.type === 'external').map((c) => c.text), ['你好呀'], '别人的话只记下；机器人自己的回声直接丢掉');
  assert.ok(!JSON.stringify(wx.info()).includes('BOT-TOKEN'), '令牌不出现在给界面的状态里');
  await wx.sendOwner('想你了');
  assert.equal(srv.calls.filter((c) => c.path === '/ilink/bot/sendmessage').at(-1).body.msg.context_token, 'ctx-早上好', '主动消息用最近一次的 context_token');
  await wx.stop();
});

test('微信：令牌失效（-14）就停下等重新扫码；退出登录清掉令牌', async () => {
  const srv = fakeILink({ updates: [{ ret: -14, errcode: -14, errmsg: 'session timeout' }] });
  const token = memToken();
  await token.set('OLD');
  const state = memState();
  state.write({ userId: 'owner@im.wechat', baseUrl: 'https://ilink.test' });
  const wx = new WechatILink({ daughter: fakeDaughter(), state, token, renderQr: qrSvg, fetchImpl: srv.fetchImpl, sleep: () => tick() });
  await wx.start();
  await until(() => wx.info().state === 'stale');
  assert.match(wx.info().lastError, /重新扫码/);
  await wx.logout();
  assert.equal(token.peek(), '');
  assert.equal(wx.info().bound, false);
  assert.equal(wx.info().state, 'logged-out');
});

// ---------- 抖音 ----------

const FEED = {
  aweme_list: [
    { aweme_id: '111', desc: '今天做了番茄炒蛋 #美食 #家常菜', author: { nickname: '厨房小李' }, text_extra: [{ hashtag_name: '美食' }, { hashtag_name: '家常菜' }], duration: 31000, statistics: { digg_count: 12 } },
    { aweme_id: '222', desc: '', preview_title: '海边日落', author: { nickname: '旅行' }, video_tag: [{ tag_name: '旅行' }], duration: 15000 },
    { nothing: true },
  ],
};

test('抖音：推荐列表 → 标题、作者、话题', () => {
  const v = parseFeed(FEED);
  assert.equal(v.length, 2);
  assert.deepEqual(v[0], { id: '111', title: '今天做了番茄炒蛋', author: '厨房小李', tags: ['美食', '家常菜'], seconds: 31, likes: 12, url: 'https://www.douyin.com/video/111' });
  assert.equal(v[1].title, '海边日落');
  assert.deepEqual(parseFeed({ status_code: 0 }), []);
});

/** 假的 Electron：会话里有登录 Cookie；窗口加载首页时“页面”请求一次推荐列表 */
function fakeElectron({ loggedIn = true, feed = FEED } = {}) {
  const windows = [];
  const cleared = [];
  const session = {
    fromPartition: (name) => ({
      name,
      cookies: { get: async () => (loggedIn ? [{ name: 'sessionid', value: 'x' }] : []) },
      clearStorageData: async () => cleared.push(name),
    }),
  };
  class BrowserWindow extends EventEmitter {
    constructor(opts) {
      super();
      this.opts = opts;
      this.destroyed = false;
      this.shown = !!opts.show;
      this.keys = [];
      const dbg = new EventEmitter();
      dbg.attach = () => {};
      dbg.detach = () => {};
      dbg.sendCommand = async (method) => (method === 'Network.getResponseBody' ? { body: JSON.stringify(feed), base64Encoded: false } : {});
      this.webContents = {
        debugger: dbg,
        setAudioMuted: (m) => (this.muted = m),
        setWindowOpenHandler: () => {},
        sendInputEvent: (e) => this.keys.push(`${e.type}:${e.keyCode}`),
      };
      windows.push(this);
    }
    async loadURL(url) {
      this.url = url;
      setImmediate(() => {
        this.webContents.debugger.emit('message', {}, 'Network.responseReceived', { requestId: 'r1', response: { url: 'https://www.douyin.com/aweme/v1/web/tab/feed/?count=10' } });
        this.webContents.debugger.emit('message', {}, 'Network.loadingFinished', { requestId: 'r1' });
      });
    }
    isDestroyed() {
      return this.destroyed;
    }
    destroy() {
      this.destroyed = true;
    }
    close() {
      this.destroyed = true;
      this.emit('closed');
    }
    show() {
      this.shown = true;
    }
    focus() {}
  }
  return { BrowserWindow, session, windows, cleared };
}

test('抖音：刷一次 = 在独立、静音、不显示的窗口里看几条，每条交给她，再按“下”换下一条', async () => {
  const el = fakeElectron();
  const d = fakeDaughter();
  const state = memState();
  const dy = new Douyin({ daughter: d, electron: el, state, config: { perSession: 2 }, watchMs: 1, timers: { setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 5)), clearTimeout } });
  await dy.watch();
  const w = el.windows[0];
  assert.equal(w.opts.webPreferences.partition, PARTITION);
  assert.equal(w.opts.show, false);
  assert.equal(w.muted, true);
  assert.equal(w.url, 'https://www.douyin.com/?recommend=1');
  assert.deepEqual(d.calls.map((c) => [c.type, c.platform, c.title, c.tags.join('/')]), [
    ['watch', 'douyin', '今天做了番茄炒蛋', '美食/家常菜'],
    ['watch', 'douyin', '海边日落', '旅行'],
  ]);
  assert.deepEqual(w.keys, ['keyDown:Down', 'keyUp:Down', 'keyDown:Down', 'keyUp:Down']);
  assert.equal(w.destroyed, true, '刷完关掉窗口');
  assert.equal(state.read().watched.length, 2);
  assert.equal(state.read().sessionsToday, 1);
  assert.equal(dy.info().state, 'idle');
  // 再刷一次：看过的不会再看
  await dy.watch();
  assert.equal(d.calls.length, 2);
});

test('抖音：没登录不刷；一条都没刷到就停下，把窗口显示出来让人验证', async () => {
  const d = fakeDaughter();
  const t = { setTimeout: (f, ms) => setTimeout(f, Math.min(ms, 2)), clearTimeout };
  const out = new Douyin({ daughter: d, electron: fakeElectron({ loggedIn: false }), state: memState(), config: {}, watchMs: 1, timers: t });
  await out.watch();
  assert.equal(out.info().state, 'logged-out');
  const el = fakeElectron({ feed: { aweme_list: [] } });
  let clock = 0;
  const dy = new Douyin({ daughter: d, electron: el, state: memState(), config: { perSession: 3 }, watchMs: 1, timers: t, now: () => (clock += 1000) });
  await dy.watch();
  assert.equal(dy.info().state, 'needs-check');
  assert.equal(el.windows[0].shown, true);
  assert.equal(d.calls.length, 0);
});

// ---------- 她看了一条视频 ----------

test('生命核心：看了一条视频 → 记一条经历、话题变成兴趣、好奇心按“刚看过”算', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-watch-'));
  try {
    const d = new Daughter({ store: new JsonStore(dir), getSettings: () => ({}) });
    const r = d.watchContent({ platform: 'douyin', title: '今天做了番茄炒蛋', author: '厨房小李', tags: ['美食', '家常菜', '晚饭', '多余'], url: 'https://www.douyin.com/video/111' });
    assert.match(r.record.text, /在抖音看了「厨房小李」的：今天做了番茄炒蛋（美食、家常菜、晚饭）/);
    assert.equal(r.record.source.kind, 'content');
    assert.deepEqual(r.interests.map((i) => i.topic), ['美食', '家常菜']);
    assert.ok(d.profile.interests.some((i) => i.topic === '家常菜'));
    assert.ok(Date.now() - d.profile.lastContentAt < 5000);
    const saved = new JsonStore(dir).load('profile', {});
    assert.ok(saved.lastContentAt, '存盘了');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

// ---------- 插件管理 ----------

function managerFixture(opts = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-plug-'));
  const store = new JsonStore(dir);
  const cipher = { available: async () => true, encrypt: async (s) => Buffer.from(`E:${s}`), decrypt: async (b) => ({ result: b.toString().slice(2) }) };
  const secrets = createSecrets({ store, cipher });
  const d = fakeDaughter();
  const started = [];
  const sentOwner = [];
  const testSends = [];
  const fakeRuntime = (id) => () => {
    const r = new EventEmitter();
    r.start = async () => started.push(`start:${id}`);
    r.stop = async () => started.push(`stop:${id}`);
    r.info = () => ({ state: 'online' });
    r.sendOwner = async (text) => sentOwner.push([id, text]);
    r.testSend = async (arg) => testSends.push([id, arg]);
    return r;
  };
  const m = createPluginManager({
    store,
    secrets,
    daughter: () => d,
    dataDir: path.join(dir, 'plugins'),
    electron: fakeElectron(),
    resolveHost: opts.resolveHost || (async () => ({ address: '1.2.3.4' })),
    stepMinMs: 0,
    log: opts.log || (() => {}),
    factories: opts.factories || { qq: fakeRuntime('qq'), wechat: fakeRuntime('wechat'), douyin: fakeRuntime('douyin') },
    detectImpl: opts.detectImpl,
  });
  return { dir, store, secrets, m, started, sentOwner, testSends, done: () => fs.rmSync(dir, { recursive: true, force: true }) };
}

test('插件管理：安装按步骤报进度，装好记在 settings.plugins 里，默认不打开', async () => {
  const f = managerFixture();
  try {
    const seen = [];
    const list = await f.m.install('qq', (p) => seen.push(`${p.index}/${p.total}:${p.key}${p.done ? ':done' : ''}`));
    assert.deepEqual(seen, ['0/4:runtime', '1/4:data', '2/4:token', '3/4:core', '4/4:done:done']);
    const qq = list.find((p) => p.id === 'qq');
    assert.equal(qq.status, 'installed');
    assert.equal(qq.installed.version, registry.byId('qq').version);
    assert.equal(qq.secretSet, true, '安装时生成了连接令牌');
    assert.ok(fs.existsSync(path.join(f.dir, 'plugins', 'qq')));
    assert.equal(f.store.load('settings', {}).plugins.qq.enabled, false);
    await assert.rejects(f.m.install('bilibili'), /还不能安装/);
    assert.equal(f.started.length, 0, '装好不会自己跑起来');
  } finally {
    f.done();
  }
});

test('插件管理：网络检查失败就装不上，不留半截', async () => {
  const f = managerFixture({ resolveHost: async () => Promise.reject(Object.assign(new Error('nope'), { code: 'ENOTFOUND' })) });
  try {
    const seen = [];
    await assert.rejects(f.m.install('wechat', (p) => seen.push(p)), /连不上 ilinkai\.weixin\.qq\.com（ENOTFOUND）/);
    assert.equal(seen.at(-1).error.includes('ENOTFOUND'), true);
    assert.equal(f.store.load('settings', {}).plugins, undefined);
    assert.equal(f.m.list().find((p) => p.id === 'wechat').status, 'available');
  } finally {
    f.done();
  }
});

test('插件管理：打开 → 运行；主动消息只发给允许的；卸载清掉设置、令牌和数据', async () => {
  const f = managerFixture();
  try {
    await f.m.install('qq');
    await f.m.install('wechat');
    await f.m.saveConfig('qq', { ownerQQ: '10001', provider: 'external', proactive: false });
    let list = await f.m.setEnabled('qq', true);
    await f.m.setEnabled('wechat', true);
    list = f.m.list();
    assert.equal(list.find((p) => p.id === 'qq').status, 'enabled');
    assert.equal(list.find((p) => p.id === 'qq').runtime.state, 'online');
    await f.m.sendOwner('想你了');
    assert.deepEqual(f.sentOwner, [['wechat', '想你了']], 'QQ 关掉了主动消息');
    const bad = await f.m.saveConfig('qq', { ownerQQ: 'abc' });
    assert.equal(bad.ok, false);
    await assert.rejects(f.m.action('qq', 'rm -rf'), /没有这个操作/);
    list = await f.m.uninstall('qq');
    assert.equal(list.find((p) => p.id === 'qq').status, 'available');
    assert.equal(f.secrets.has('channel:qq:token'), false);
    assert.equal(f.store.load('settings', {}).channels.qq, undefined);
    assert.ok(!fs.existsSync(path.join(f.dir, 'plugins', 'qq')));
    assert.ok(f.started.includes('stop:qq'));
    await f.m.stopAll();
    assert.ok(f.started.includes('stop:wechat'));
  } finally {
    f.done();
  }
});

test('插件管理：开机只启动打开了的插件', async () => {
  const f = managerFixture();
  try {
    await f.m.install('qq');
    await f.m.install('douyin');
    await f.m.saveConfig('qq', { ownerQQ: '10001', provider: 'external' });
    await f.m.setEnabled('qq', true);
    await f.m.stopAll();
    f.started.length = 0;
    await f.m.startAll();
    assert.deepEqual(f.started, ['start:qq']);
  } finally {
    f.done();
  }
});

test('插件管理：QQ 的全部设置都传给运行实例（不只 wsUrl 和群）', async () => {
  // 不用假插件工厂，走真的 QQOneBot；地址指向端口 1（没人听），连不上会进入等待，不会碰到本机真的协议端
  const f = managerFixture({ factories: {} });
  try {
    await f.m.install('qq');
    await f.m.saveConfig('qq', { ownerQQ: '10001', provider: 'external', listenOnly: true, friends: ['30003'], wsUrl: 'ws://127.0.0.1:1' });
    await f.m.setEnabled('qq', true);
    const info = f.m.runtimeInfo('qq');
    assert.equal(info.listenOnly, true, '只听不回传进去了');
    assert.equal(info.transport, 'ws-forward');
    await f.m.setEnabled('qq', false);
    assert.equal(f.m.runtimeInfo('qq').state, 'stopped');
  } finally {
    f.done();
  }
});

test('插件管理：测试发送带参数；探测本机协议端不用先打开插件，跳过自己的端口', async () => {
  const detected = [];
  const found = [{ transport: 'ws-forward', port: 3001, url: 'ws://127.0.0.1:3001', status: 'needs-token' }];
  const f = managerFixture({ detectImpl: async (opts) => { detected.push(opts); return found; } });
  try {
    await f.m.install('qq');
    // 没打开插件也能探测
    const r = await f.m.action('qq', 'detect');
    assert.deepEqual(r.found, found);
    assert.deepEqual(detected[0].skip, [8643, 8644], '跳过反向 WS 和上报端口');
    assert.equal(detected[0].token.length, 32, '用安装时生成的令牌去探测');
    await f.m.saveConfig('qq', { ownerQQ: '10001', provider: 'external' });
    await f.m.setEnabled('qq', true);
    await f.m.action('qq', 'test-send', { kind: 'private', target: '10001', text: '测试' });
    assert.deepEqual(f.testSends, [['qq', { kind: 'private', target: '10001', text: '测试' }]]);
  } finally {
    f.done();
  }
});

test('插件管理：内置协议端联动——QQ 用 LLBot 的连接；ready 重建；关掉停 LLBot；卸载删 LLBot', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-llbot-m-'));
  const store = new JsonStore(dir);
  const cipher = { available: async () => true, encrypt: async (s) => Buffer.from(`E:${s}`), decrypt: async (b) => ({ result: b.toString().slice(2) }) };
  const secrets = createSecrets({ store, cipher });
  const lb = new EventEmitter();
  let installedFlag = false;
  const calls = [];
  lb.state = 'stopped';
  lb.installed = () => installedFlag;
  lb.info = () => ({ name: 'LuckyLilliaBot', state: lb.state, installed: installedFlag, webui: 'http://127.0.0.1:3180', logFile: path.join(dir, 'logs', 'llbot.log') });
  lb.install = async (onP) => { calls.push('install'); onP({ pct: 50, label: '下载中' }); installedFlag = true; lb.state = 'stopped'; return lb.info(); };
  lb.start = async (opts) => { calls.push(['start', opts]); lb.state = 'ready'; return lb.info(); };
  lb.stop = async () => { calls.push('stop'); lb.state = 'stopped'; };
  lb.uninstall = async () => { calls.push('uninstall'); installedFlag = false; };
  lb.connection = () => ({ wsUrl: 'ws://127.0.0.1:3101', token: 'tok' });
  let captured = null;
  let starts = 0;
  const opened = [];
  const shown = [];
  const progress = [];
  const m = createPluginManager({
    store, secrets, daughter: () => fakeDaughter(), dataDir: path.join(dir, 'plugins'),
    electron: { shell: { openExternal: (u) => opened.push(u), showItemInFolder: (f) => shown.push(f) } },
    stepMinMs: 0, resolveHost: async () => ({ address: '1.2.3.4' }),
    llbotFactory: () => lb,
    factories: { qq: ({ config }) => { captured = config; const r = new EventEmitter(); r.start = async () => { starts++; }; r.stop = async () => {}; r.info = () => ({ state: 'online' }); return r; } },
  });
  m.on('progress', (p) => progress.push(p));
  try {
    await m.install('qq');
    // 没打开 QQ 也要有 builtin 信息
    assert.equal(m.runtimeInfo('qq').builtin.name, 'LuckyLilliaBot');
    await m.saveConfig('qq', { ownerQQ: '10001', botQQ: '20001' });
    // 没下载 LLBot：打开 QQ 报错
    await assert.rejects(m.setEnabled('qq', true), /先点“下载并开启内置协议端”/);
    // 下载（进度事件 id=qq key=llbot）
    const r = await m.action('qq', 'builtin-install');
    assert.equal(r.builtin.installed, true);
    assert.ok(progress.some((p) => p.id === 'qq' && p.key === 'llbot' && p.pct === 50));
    // builtin-start 把端口、令牌、botQQ 传进去
    await m.action('qq', 'builtin-start');
    const startOpts = calls.find((c) => Array.isArray(c) && c[0] === 'start')[1];
    assert.equal(startOpts.wsPort, 3101);
    assert.equal(startOpts.webuiPort, 3180);
    assert.equal(startOpts.botQQ, '20001');
    assert.equal(startOpts.token.length, 32);
    // 打开 QQ：用 LLBot 的 connection，transport 固定正向 WS
    await m.setEnabled('qq', true);
    assert.equal(captured.provider, 'builtin');
    assert.equal(captured.transport, 'ws-forward');
    assert.equal(captured.wsUrl, 'ws://127.0.0.1:3101');
    assert.equal(captured.token, 'tok');
    // LLBot ready → 重建 QQ 运行实例
    starts = 0;
    lb.emit('ready', { wsUrl: 'ws://127.0.0.1:3101', token: 'tok' });
    await tick();
    assert.equal(starts, 1);
    // 管理界面 / 日志
    await m.action('qq', 'builtin-webui');
    assert.deepEqual(opened, ['http://127.0.0.1:3180']);
    await m.action('qq', 'builtin-logs');
    assert.equal(shown.length, 1);
    // 关掉 QQ → LLBot 也停
    await m.setEnabled('qq', false);
    assert.ok(calls.includes('stop'));
    // 卸载 → LLBot 也卸载
    await m.uninstall('qq');
    assert.ok(calls.includes('uninstall'));
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
