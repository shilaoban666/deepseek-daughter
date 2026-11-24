const test = require('node:test');
const assert = require('node:assert/strict');
const { WechatChannel, onebotId, translateHookError } = require('../src/main/channels/wechat-onebot');

function channelFor(config = {}) {
  const calls = [];
  const daughter = {
    receiveExternal: (message) => calls.push({ type: 'external', message }),
    replyFrom: async (message) => { calls.push({ type: 'owner', message }); return { text: '收到啦' }; },
  };
  const channel = new WechatChannel({ daughter, config: { ownerWxid: 'wxid-owner', whitelist: { private: ['wxid-owner', 'wxid-other'], groups: ['group-1'] }, ...config } });
  channel.send = async (...args) => calls.push({ type: 'send', args });
  return { channel, calls };
}

test('微信通道：主人私聊进入生命核心并回发 OneBot 消息', async () => {
  const { channel, calls } = channelFor();
  channel.receive({ post_type: 'message', message_type: 'private', user_id: 'wxid-owner', message: '你好', sender: { nickname: '主人' } });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls[0].type, 'owner');
  assert.equal(calls[0].message.channel, 'wechat');
  assert.equal(calls[1].type, 'send');
  assert.equal(calls[1].args[0], 'private');
  assert.equal(calls[1].args[1], 'wxid-owner');
});

test('微信通道：非主人消息只进入外部消息口，不触发回复', () => {
  const { channel, calls } = channelFor();
  channel.receive({ post_type: 'message', message_type: 'private', user_id: 'wxid-other', message: '你好', sender: { nickname: '陌生人' } });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].type, 'external');
  assert.equal(calls[0].message.platform, 'wechat');
});

test('微信通道：未在白名单的消息被丢弃', () => {
  const { channel, calls } = channelFor();
  channel.receive({ post_type: 'message', message_type: 'private', user_id: 'wxid-denied', message: '你好' });
  channel.receive({ post_type: 'message', message_type: 'group', group_id: 'group-denied', message: '你好' });
  assert.equal(calls.length, 0);
});

test('微信通道：相同 message_id 只处理一次，主人主动消息使用稳定的 OneBot ID', async () => {
  const { channel, calls } = channelFor();
  const event = { post_type: 'message', message_type: 'private', user_id: 'wxid-owner', message_id: 'm-1', message: '你好' };
  channel.receive(event);
  channel.receive(event);
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(calls.filter(item => item.type === 'owner').length, 1);
  assert.equal(onebotId('wxid-owner'), onebotId('wxid-owner'));
  assert.ok(onebotId('wxid-owner') > 0);
});

test('微信通道：WeChat-Hook 错误码翻译成中文提示', () => {
  assert.match(translateHookError('BACKEND_UNAVAILABLE'), /Hook 后端没启动/);
  assert.match(translateHookError('HOOK_VERSION_MISMATCH'), /版本.*不匹配/);
  assert.match(translateHookError('HOOK_ACCOUNT_NOT_READY'), /还没登录/);
  assert.match(translateHookError('NO_NEW_SERVER_RECEIPT'), /回执超时/);
  assert.equal(translateHookError('其他网络错误'), '其他网络错误');
});
