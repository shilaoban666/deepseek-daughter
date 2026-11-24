// 生命网关：从 DSH 发来的请求里，取出要她回答的那句话。
// 两种格式都认：DeepSeek/OpenAI 的 /chat/completions，和 DSH 0.2 用的 Anthropic Messages（/v1/messages）。
// DSH 的系统提示词和它自己维护的会话历史一律不要：她有自己的人设、身体和记忆。
// 请求长什么样见 docs/notes/dsh-spike.md 和 test/fixtures/dsh-chat-request.json。

/** 多模态内容（数组）只取文字部分 */
function textOf(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .filter((p) => p && (p.type === 'text' || p.type === 'input_text') && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n');
  }
  return '';
}

/**
 * @param {{messages?: Array}} body  DeepSeek 格式的请求体
 * @param {Record<string,string|string[]|undefined>} [headers]  请求头（小写键名）
 * @returns {{kind:'chat', text:string} | {kind:'other', reason:string}}
 *   以后（阶段 G）chat 会多一个 from 字段：QQ 群里是谁在说话。这一期所有聊天都来自内核页，也就是主人本人。
 */
function parseRequest(body, headers = {}) {
  // DSH 的压缩插件发的摘要请求带这个头（我们没装压缩插件，留着以防以后装上）
  if (headers['x-deepseek-harness-compact']) return { kind: 'other', reason: 'compaction' };
  if (!body || !Array.isArray(body.messages)) return { kind: 'other', reason: 'no-messages' };
  if (body.response_format) return { kind: 'other', reason: 'structured' };
  const msgs = body.messages;
  const last = msgs[msgs.length - 1];
  // 最后一条不是用户说的（比如工具结果）就不是有人在跟她说话。网关从不返回 tool_calls，正常不会出现。
  if (!last || last.role !== 'user') return { kind: 'other', reason: last ? `last-is-${last.role}` : 'empty' };
  const text = textOf(last.content).trim();
  if (!text) return { kind: 'other', reason: 'empty-text' };
  return { kind: 'chat', text };
}

/** DSH 0.2 会在用户消息后面附一段 <system-reminder>（当前目录等运行信息），不是有人在说话，去掉 */
const REMINDER = /^\s*<system-reminder>[\s\S]*<\/system-reminder>\s*$/;

/**
 * Anthropic Messages 格式（DSH 0.2 的 DeepSeek 适配器）。
 * @param {{messages?: Array, system?: unknown}} body
 * @returns {{kind:'chat', text:string} | {kind:'other', reason:string}}
 */
function parseMessagesRequest(body, headers = {}) {
  if (headers['x-deepseek-harness-compact']) return { kind: 'other', reason: 'compaction' };
  if (!body || !Array.isArray(body.messages)) return { kind: 'other', reason: 'no-messages' };
  if (body.output_format || body.tool_choice?.type === 'tool') return { kind: 'other', reason: 'structured' };
  const last = body.messages[body.messages.length - 1];
  if (!last || last.role !== 'user') return { kind: 'other', reason: last ? `last-is-${last.role}` : 'empty' };
  const blocks = typeof last.content === 'string' ? [{ type: 'text', text: last.content }] : Array.isArray(last.content) ? last.content : [];
  // 工具结果不是有人在跟她说话。网关从不返回 tool_use，正常不会出现。
  if (blocks.some((b) => b && b.type === 'tool_result')) return { kind: 'other', reason: 'tool-result' };
  const text = blocks
    .filter((b) => b && b.type === 'text' && typeof b.text === 'string' && !REMINDER.test(b.text))
    .map((b) => b.text)
    .join('\n')
    .trim();
  if (!text) return { kind: 'other', reason: 'empty-text' };
  return { kind: 'chat', text };
}

module.exports = { parseRequest, parseMessagesRequest, textOf };
