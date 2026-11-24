const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const { JsonStore } = require('../src/main/store');
const { createPersonas, selectRoleText } = require('../src/main/personas');
const { buildMessages } = require('../src/main/persona');

const tmpStore = () => new JsonStore(fs.mkdtempSync(path.join(os.tmpdir(), 'dfy-personas-')));

test('人格：新建、同名覆盖、非法名字拦截、列表统计', () => {
  const pm = createPersonas(tmpStore());
  assert.throws(() => pm.save({ name: '坏/名字!', text: 'abc' }), /名字只能用/);
  const r1 = pm.save({ name: '小鲸鱼', text: '# 小鲸鱼\n\n## 语气\n温柔口语。' });
  assert.equal(r1.list.length, 1);
  assert.equal(r1.list[0].name, '小鲸鱼');
  // 同名保存覆盖
  const r2 = pm.save({ name: '小鲸鱼', text: '# 小鲸鱼\n\n## 语气\n更新后的语气。' });
  assert.equal(r2.list.length, 1);
  assert.match(r2.list[0].text, /更新后的语气/);
});

test('人格：启用、停用、删除会清掉 active', () => {
  const pm = createPersonas(tmpStore());
  const r1 = pm.save({ name: '测试角色', text: '性格开朗。' });
  pm.setActive(r1.id);
  assert.match(pm.activeText(), /性格开朗/);
  pm.setActive(null);
  assert.equal(pm.activeText(), '');
  pm.setActive(r1.id);
  pm.remove(r1.id);
  assert.equal(pm.list().active, null);
  assert.equal(pm.activeText(), '');
});

test('人格：过滤仿真/协议小节，并按段落边界在 limit 内截断', () => {
  const md = [
    '# 主角',
    '',
    '## 身份',
    'A'.repeat(400),
    '',
    '## 仿真协议',
    '这段只给 QQ 仿真用，不该注入。',
    '',
    '## 补充',
    'B'.repeat(400),
  ].join('\n');
  const out = selectRoleText(md, 500);
  assert.ok(!out.includes('仿真协议'));
  assert.ok(out.length <= 500);
  assert.ok(out.includes('## 身份'));
});

test('人格：预设导入与注入 buildMessages 的【你的人设】小节', () => {
  const pm = createPersonas(tmpStore());
  const r = pm.importPreset('xiaojingyu');
  pm.setActive(r.id);
  const msgs = buildMessages({ settings: { name: '鱼鱼' }, personaText: pm.activeText() });
  assert.match(msgs[0].content, /【你的人设（主人写的，优先于上面的默认描述）】/);
  assert.match(msgs[0].content, /小鲸鱼/);
  const noPersona = buildMessages({ settings: { name: '鱼鱼' }, personaText: '' });
  assert.ok(!noPersona[0].content.includes('【你的人设'));
});
