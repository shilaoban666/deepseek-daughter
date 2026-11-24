# QQ / 微信 / 抖音插件 · 执行计划（交接给执行 Agent）

> 写于 2026-11-24。读者：接手干活的 AI Agent（GPT 系）。请**从头到尾读完再动手**，按阶段顺序做，每个阶段做完都要跑测试、提交一次。
> 遇到本文没写到的情况，先看第 6 节“遇到什么情况怎么做”；还没有答案就**停下来问用户**，不要猜。

> **执行进度（2026-11-24，执行 Agent 更新）**：
> - ✅ 阶段 A 已提交 `61099e9`：传输层四种网络方式 + 29 条新测试。
> - ✅ 阶段 B 已提交 `b5418eb`：拆掉 NeroNet，`onebot-import.js` / `proc-util.js`，导入动作与选文件夹 IPC，11 条新测试；经用户同意用本机 SnowLuma 真机验证（只读导入 + 只听不回连 3001，成功，未写用户存档）。
> - 🔶 阶段 C 代码和单元测试已写完（`llbot.js`、manager/registry 接线、`test/llbot.test.js` 12 条 + manager 联动 1 条，全套 252 条除已知 pet 失败外全过），**但 C0 实测核对没做完**：LLBot CLI zip 下载到约 78% 时按用户要求停下（要先把进度推上远程），临时文件已删。接手时从 C0 重新问用户同意下载开始；`llbot.js` 顶部标了“以 C0 实测为准”的常量（EXE 名、CLI 参数、二维码/登录成功正则）需要实测后核对修正，`docs/notes/llbot-spike.md` 还没写。C 阶段未提交的内容都在本分支的工作区提交里。
> - ⬜ 阶段 D～H 未开始。
> - 测试命令注意：本机 PowerShell 执行策略挡 `npm.ps1`，用 `npm.cmd test`；沙箱里 `node --test` 派生子进程会 EPERM，可以 `node test/<文件>.test.js` 逐文件跑。

---

## 0. 先读：规矩（违反任何一条都算失败）

### 0.1 仓库与分支

- 仓库：`E:\Project\new game`（GitHub `shilaoban666/deepseek-daughter`）。桌面程序在 `apps/desktop/`。
- 分支流向（单向）：`feature/*` → `dev` → `release` → `prod` → `master`。
- **当前工作分支：`feature/platform-plugins`**（从 `dev` 切出，已有 2 个提交，见第 1 节）。所有工作都在这个分支上继续。
- **不要**合并到 `dev`、**不要** `git push`、**不要**动 `master/prod/release`，除非用户在对话里明确说“合并”“推送”。
- 每个阶段结束提交一次。提交信息用英文、祈使句标题，正文说明做了什么、为什么，结尾加一行：
  `Co-Authored-By: <你的模型名> <noreply@...>`（按你的环境规定）。
- 换行符：仓库是 LF。Windows 上用脚本写文件时一定要写 LF（Python 用 `open(p, 'w', encoding='utf-8', newline='\n')`）。提交前跑 `git diff --stat`，如果某个文件整文件都变了（几百行改动但你只改了几行），就是换行符被改了，改回去。

### 0.2 运行和测试

```powershell
cd "E:\Project\new game\apps\desktop"
npm test                      # 全部单元测试（node --test test/*.test.js），约 2～3 分钟
node --test test/plugins.test.js test/channels.test.js   # 只跑插件相关
npx electron .                # 启动程序（用用户真实数据；先确认 ELECTRON_RUN_AS_NODE 没被设置）
```

- 截图检查界面（不碰用户存档，用临时数据目录）：
  `cmd /c "set DFY_SHOT_PREVIEW=1 && node scripts/shots.js"` → 图片输出到 `apps/desktop/.shots/`。场景定义在 `scripts/shots.js` 的 `PREVIEW_SCENES`，界面改了就同步改场景。
- **已知的、与本工作无关的失败**：`test/pet.test.js` 里“选片：节日当天时节动画的比重变大”这一条本来就失败（不改代码也失败）。不要去修它，报告里写一句即可。除这一条外，**所有测试必须通过**才能提交。
- 本机 Node 是 22.x；DSH 内核需要 Node ≥ 24.9，内核相关的端到端验证要用 Electron 自带的 Node：
  `$env:ELECTRON_RUN_AS_NODE=1; node_modules\electron\dist\electron.exe <脚本>`。

### 0.3 安全规矩

- **绝不**替用户输入任何密码、登录任何账号（QQ、微信、抖音、GitHub、SnowLuma/LLBot 的 WebUI）。需要登录或扫码时，把界面做出来、告诉用户怎么做，让用户自己扫码 / 输入。
- **下载或运行任何外部程序前先问用户**：说清楚文件名、来源 URL、大小、要做什么（只看文件 / 运行 `--help` / 真正启动）。用户同意了才做。下载后必须校验 SHA-256（GitHub Release 接口返回的 `digest` 字段）。
- 用户本机正在运行的东西**不要停、不要改、不要重启**：官方 QQ（`E:\ruanjian\QQ.exe`）、SnowLuma（`E:\ruanjian\SnowLuma`，端口 3000/3001/5099）、qq-bridge（`E:\ruanjian\qq-bridge`，端口 3100）、DeepSeek Harness 桌面版、用户自己的 `~/.dsh`。只读它们的配置文件可以，**令牌不要打印到日志、对话或截图里**（显示时打码，例如 `<43 位>`）。
- 所有网络监听只绑 `127.0.0.1`。所有“协议端地址”只允许本机地址（`registry.validate` 已经限制，保持）。

### 0.4 许可证规矩（项目本身是 Apache-2.0）

- **可以复制代码（必须保留署名，并在 `docs/第三方许可.md` 登记）**：MIT / BSD / Apache-2.0 / ISC 的项目。本计划里可以复用代码的：
  - `E:\Project\qq-bridge`（MIT，Copyright (c) 2026 Derpyu520 and qq-bridge / QSH contributors）
  - `xcisxc29/dsh-wechat`（MIT）
  - WeChatAgent 里标注 MIT 的子集：`components/qq-bridge`（同上 MIT）、`components/weflow-cli`（MIT）
- **只能参考思路，不能复制代码**：AGPL、GPL（LuckyLilliaBot 是 GPL-2.0——我们只下载它的官方发布包、作为独立进程运行，不复制它的代码进仓库）、PolyForm Noncommercial（NeroNet、SnowLuma）、CC BY-NC（任何“禁止商用”的东西）、许可不明的（WeChatAgent 根目录整体是“SEE LICENSES.md”，只用它明确标 MIT 的部分）。
- 第三方程序（LuckyLilliaBot、NeroNet、SnowLuma、WeChat-Hook、微信、QQ）**不打进安装包、不放进仓库**。LuckyLilliaBot 只在用户点“开启”时从官方 Release 下载。

### 0.5 怎么跟用户说话

- 用户说中文，回复用中文、简洁、先说结论。
- 每个阶段做完：一段话说做了什么、测试结果（几条通过几条失败、失败的是哪条）、没验证的东西是什么。
- 需要用户动手（扫码、登录、同意下载）时，一次只问一件事，说清楚为什么。

---

## 1. 现在的状态（截至 2026-11-24）

### 1.1 已提交（分支 `feature/platform-plugins`）

| 提交 | 内容 |
| --- | --- |
| `6f3652d` | 把 GitHub 上改的 README 标语合进 dev（分支起点） |
| `5c1415c` | DSH 内核从 0.0.1-rc.5 升到 0.2.2-rc.5：只装 14 个插件（约 48 MB），入口 `apps/desktop/dsh/entry.mjs`，用 `--expose-internals` 解析插件名；生命网关加了 `POST /v1/messages`（Anthropic Messages 格式） |
| `fd0f39a` | 一键安装的 QQ / 微信 / 抖音插件：卡片“+”安装（进度条）→ 详情页；QQ 走 OneBot 11 正向 WebSocket；微信走腾讯 iLink 扫码（另有本机 Hook 模式）；抖音在隐藏窗口里刷推荐；`Daughter.watchContent` |

### 1.2 没提交的改动（上一个 Agent 做到一半）

| 文件 | 状态 | 说明 |
| --- | --- | --- |
| `apps/desktop/src/main/plugins/onebot-transports.js` | 新文件，**没有测试** | OneBot 11 四种网络方式统一成一个接口：`ForwardWS`（正向 WS，自动重连）、`ReverseWS`（反向 WS，复用 `channels/wechat-onebot.js` 的 `ReverseWebSocket`）、`HttpTransport`（HTTP 接口 + HTTP 上报，验 `Authorization`/`access_token`/`X-Signature`）、`createTransport(config)`、`detect()`（探测本机常见端口） |
| `apps/desktop/src/main/plugins/qq-onebot.js` | 改写，旧测试大部分能过 | 改成用传输层；加了白名单好友 `friends`、黑名单 `denyGroups/denyUsers`、`listenOnly`（只听不回）、`blockNotice`、`testSend()`、协议端信息 `impl`、100 条活动日志 `activity` |
| `apps/desktop/src/main/channels/registry.js` | 改了 QQ 那一条 | QQ 版本 1.1.0；新增字段 `provider`（`builtin`/`external`）、`transport`、`wsUrl`、`reversePort`、`httpUrl`、`postPort`、`friends`、`denyGroups`、`denyUsers`、`blockNotice`、`listenOnly`；新字段类型 `http-url`；字段新属性 `section`（`conn`/`access`/`behavior`）、`hint`；`secret.paste: true`；`builtin` 信息目前写的是 **NeroNet，要改成 LuckyLilliaBot**（见阶段 C） |
| `apps/desktop/src/main/plugins/neronet.js` | 新文件，**要拆掉** | 用户最终选了 LuckyLilliaBot 作为内置协议端。这个文件里的 `readOneBotConfig()`、`importFromFolder()`、`portBusy()`、`findRoot()`、`runPowerShell()` 要保留下来挪到别处（阶段 B），NeroNet 下载/启动部分删掉 |

当前测试：`plugins.test.js` + `channels.test.js` 23 条里 1 条失败——“插件管理：安装按步骤报进度…”，原因是 QQ 版本从 `1.0.0` 改成了 `1.1.0`，测试里写死了 `1.0.0`。

### 1.3 用户的决定（不要再问、不要改）

1. 插件**内置在程序里**，卡片上的“+”是安装（真实的检查和初始化步骤 + 进度条），装好进详情页。
2. QQ **只做个人号**（OneBot 11），不做 QQ 官方机器人。
3. QQ 要**支持所有 OneBot 11 网络方式**：正向 WebSocket、反向 WebSocket、HTTP 接口、HTTP 上报（SnowLuma/NapCat/LLBot 配置里叫 `httpServers / httpClients / wsServers / wsClients`，用户说的“neronet/network”就是这个）。
4. **内置协议端 = LuckyLilliaBot（LLBot）**，用户点“开启”才下载；同时**可以选择“连接其他协议端”**（SnowLuma、NeroNet、NapCat……），并且能“从文件夹导入”它们的地址和令牌。
5. QQ 详情页**照 qq-bridge 控制台的样子**来设计（第 2.1 节）。
6. qq-bridge 的“人格与角色”页要搬过来，做成**她的全局人格**（对桌面、QQ、微信都生效），不是只给 QQ。
7. 微信继续：扫码登录（iLink）为默认，保留本机 Hook 模式，参考 WeChatAgent。

---

## 2. 参考资料（读哪里、拿什么）

### 2.1 qq-bridge（QQ 的主要参考，MIT，可以复用代码）

- 源码：`E:\Project\qq-bridge`（干净的源码，用这个读）。用户实际在跑的副本：`E:\ruanjian\qq-bridge`（有 `config.json`、日志——**只读，别改**）。
- 控制台正在运行：`http://127.0.0.1:3100/?token=qqbridge-2026-local`（用户给的地址，可以用浏览器打开看界面；不要点“重启桥接”“清空工作区”“保存”这类按钮）。
- 重点文件：
  | 文件 | 拿什么 |
  | --- | --- |
  | `public/console.html`（5081 行） | 控制台全部界面。页面：`overview` 运行总览、`sessions` 会话与审批、`persona` 人格与角色、`access` 访问与安全、`operations` 调试与运维、`usage` 令牌与花费、`slang` 黑话词库、`reference` 工具参考。**照它的信息结构和文案风格**做 QQ 详情页和人格页 |
  | `src/snowluma-conn.js`（223 行） | 自动发现本机协议端：`snowLumaHomeCandidates`、`readOneBotTokens(homeDir)`、`readOneBotHttpTokens`、`probe(baseUrl, token)`、`discoverSnowLumaConnection`。**导入/探测功能照这个写**，可以复用代码（注明来源） |
  | `src/role-card.js`（108 行） | 人格卡（Markdown）按小节解析、按模式挑小节、字数统计：`parseRoleSections`、`selectRoleText`、`roleSectionReport`、`roleCharStats`。人格页的“注入字数”统计照这个 |
  | `roles/小鲸鱼.md`、`roles/傲娇助手.md` | 人格卡示例（MIT 仓库里的文件，可以作为预设导入，保留来源） |
  | `src/state-acl.mjs` | 白名单 / 黑名单 / 管理员的判定逻辑 |
  | `src/bridge.js`（12075 行） | 很大，只在需要查某个行为时搜索，不要通读 |
- 控制台“运行总览”页有这些块（QQ 详情页要有对应的）：
  1. 四张状态卡：DSH 连接 / 上游协议端（“正常 · 接收中，最近一份上游事件包在 N 秒前”）/ 当前运行模式 / 已建立会话数；另有“待处理请求”。
  2. 运行模式卡片（单选）：聊天模式、封闭 Agent、一代仿真、二代仿真。
  3. 活动日志（最近 100 条，每条带时间、会话（`group:群号` / `private:QQ号`）、类型标签）。
  4. 静默开关（开启静默 / 恢复正常）。
  5. 页脚：管理员 QQ · N 个白名单群 · N 位白名单好友 · “管理访问范围 →”。
- “访问与安全”页：允许的群号、允许的私聊 QQ、管理员 QQ（ownerQQ，留空 = 没有管理员，fail-closed）、拒绝的群号（黑名单）、拒绝的私聊 QQ（黑名单）、“拦截时在群里发提示”、控制台访问令牌（显示 / 保存 / 生成随机）。
- “调试与运维”页：测试发送（群 / 私聊 + 目标 + 内容，目标必须在白名单内）、重启桥接、给某个会话投递“后台提醒”。
- “人格与角色”页：两层提示词的说明（仿真提示词 = 行为与协议；人格提示词 = 人设与语气）、人格列表（名字、字数、注入字数、启用中）、编辑人格（名字 + Markdown）、注入上限（字符，默认 11000）、新建 / 另存为副本 / 删除 / 清空表单 / 切换启用。

### 2.2 QQ 协议端

| 名字 | 现状 | 我们怎么用 |
| --- | --- | --- |
| **LuckyLilliaBot（LLBot）** | GPL-2.0，3800+ 星，持续更新。v8.3.2（2026-10-12）。文档 https://luckylillia.com/guide/introduction | **内置协议端**（阶段 C）。只下载官方发布包、作为独立进程运行，不复制代码 |
| SnowLuma | 仓库已 404（2026-11 下架），用户本机有 v2.2.0 在跑：`E:\ruanjian\SnowLuma`，配置 `config\onebot_<机器人QQ>.json` | “连接其他协议端”+“从文件夹导入” |
| NeroNet | PolyForm 非商用，2026-11-16 才建的仓库，和 SnowLuma 结构一样 | 同上，只作为“其他协议端” |
| NapCat | README 只剩“告一段落”，不再发布 | 同上 |

LLBot 已知信息（来自官方文档和 GitHub 接口，**都要在阶段 C0 实际核对**）：

- 发布包（v8.3.2，GitHub Release `LLOneBot/LuckyLilliaBot`，API `https://api.github.com/repos/LLOneBot/LuckyLilliaBot/releases/latest`，每个资产有 `digest: "sha256:..."`）：
  - `LuckyLillia-CLI-win-x64.zip`，91.3 MB，`sha256:3b29f2bdaafbbb1e0e494e42d81da7566aeb16114e9eb42a5d168c59dbcadcb7`
  - `LuckyLillia-Desktop-win-x64.zip`，62.7 MB，`sha256:38fde3cc61d76fc9bfcfabcc7b0b362a5c938016d8b57a1665d4173492d3981f`
- 两种模式：**有头**（通过 PMHQ，由 LLBot 自己拉起官方 64 位 NTQQ；“有头模式必须由 LLBot 拉起 QQ”；“不要安装第三方 QQ 插件”）和**无头**（自己实现 NTQQ 协议，不需要 QQ 客户端；官方提示“无头模式有掉线风险，号体质不佳的慎用”）。
- 配置：`bin/llbot/data/config_<QQ号>.json`；登录前用 `default_config.json` 的默认值。PMHQ 配置 `bin/pmhq/pmhq_config.json`，键 `headless`（是否无头）、`quick_login_qq`（快速登录的号）。
- OneBot 11 配置结构：`"ob11": {"enable": true, "connect": [ ... ]}`，每一项有 `type`：
  - `"ws"`（正向 WS 服务器）：`enable, port(3001), heartInterval(60000), token, reportSelfMessage, reportOfflineMessage, messageFormat("array"), debug`
  - `"ws-reverse"`（反向 WS 客户端）：`enable, url, heartInterval, token, ...`
  - `"http"`（HTTP 服务器）：`enable, port(3000), token, ...`
  - `"http-post"`（HTTP 上报）：`enable, url, enableHeart, heartInterval, token, ...`
  - 令牌放在 `Authorization: Bearer <token>`；没有单独的 `secret` 键。
  - 其他：`"webui": {"enable": true, "port": 3080}`、`"onlyLocalhost": true`、`milky`（3010）、`satori`（5600）。
- 登录：二维码的**链接和图片路径会打印在终端**；也可以在 WebUI `http://localhost:3080` 扫码；登录过的号下次自动登录。
- 文档里的示例 JSON 带 `//` 注释，不是合法 JSON——**写配置时生成合法 JSON**。
- CLI 参数文档没写（Windows CLI 说明只说运行 `LuckyLillia.exe` 或 `LuckyLillia.exe --help`，`--update` 在线更新）。**C0 阶段要实际 `--help` 核对**。

### 2.3 微信参考

- 本机两份 WeChatAgent：`E:\Project\wechatagent-review`（v0.4.5，较新，**以这份为准**）和 `E:\dsh work home\WeChatAgent`（v0.4.1）。根目录许可是“SEE LICENSES.md”：**只有标了 MIT 的子集能复用代码**（`components/qq-bridge`、`components/weflow-cli`），其余只参考。
- 重点文件（在 `E:\Project\wechatagent-review` 下）：
  | 文件 | 拿什么 |
  | --- | --- |
  | `scripts/hook-onebot.mjs` | Hook → OneBot 11 的适配：反向 WS 地址、路径、令牌头、事件字段（`wechatagent.senderWxid`、合成数字 ID 的算法）。我们的 `channels/wechat-onebot.js` 要和它**逐项对齐**（阶段 F2） |
  | `docs/WECHAT_HOOK.md`、`docs/WECHAT_4_2_0_12.md`、`docs/WECHAT_4_1_15_13.md`、`docs/WECHAT_CLIENT_SELECTION.md` | Hook 的版本要求、健康检查 `/WeChatAgent/health`、错误码 `BACKEND_UNAVAILABLE / HOOK_VERSION_MISMATCH / HOOK_ACCOUNT_NOT_READY / NO_NEW_SERVER_RECEIPT`。详情页要能把这些错误翻译成人话 |
  | `docs/PROACTIVE_CHAT.md`、`docs/TEXT_DELIVERY.md`、`docs/SEND_QUEUE_RECOVERY.md`、`docs/OFFLINE_RECOVERY.md` | 主动消息、分条发送、发送队列和掉线恢复的做法 |
  | `docs/UI_LAYOUT.md`、`docs/CONSOLE_DESIGN.md`（在 v0.4.1 那份里）、`apps/console-desktop/` | 微信控制台的界面结构，微信详情页参考 |
  | `docs/PERSONA_CATEGORIES.md`、`roles/` | 人格分类、预设人格（人格页参考） |
  | `components/qq-bridge/src/social-bridge.js`、`components/qq-bridge/src/onebot/` | MIT，可复用 |
- iLink（扫码登录）协议参考：`xcisxc29/dsh-wechat`（MIT），已经按它实现在 `apps/desktop/src/main/plugins/wechat-ilink.js`，细节见该文件开头注释。

### 2.4 大肥鱼自己的代码（要改的地方）

| 文件 | 作用 |
| --- | --- |
| `apps/desktop/src/main/channels/registry.js` | 插件清单：说明、字段、校验 `validate()`、清单 `list()`。字段类型：`bool, text, text-list, digits, digits-list, port, int, ws-url, http-url, choice`；字段属性：`when`（多个键都要相等才生效）、`advanced`、`section`、`hint`、`required`、`placeholder` |
| `apps/desktop/src/main/plugins/manager.js` | 安装（进度）、卸载、开关、`saveConfig`、`action(id, name)`、`startAll/stopAll`、`sendOwner`、`secret(id, 'generate'|'read')`；`factories` 参数用来在测试里注入假插件 |
| `apps/desktop/src/main/plugins/qq-onebot.js` / `onebot-transports.js` | QQ（见 1.2） |
| `apps/desktop/src/main/plugins/wechat-ilink.js` / `channels/wechat-onebot.js` | 微信扫码 / 微信本机 Hook |
| `apps/desktop/src/main/plugins/douyin.js` | 抖音 |
| `apps/desktop/src/main/main.js` | IPC：`channels-list`、`channels-save`、`channels-secret`、`plugin-install`、`plugin-uninstall`、`plugin-enable`、`plugin-action`；事件推送 `plugin-status`、`plugin-progress`；外链白名单在 `open-external` |
| `apps/desktop/src/main/preload.js` | 暴露给界面的 `window.fish.*` |
| `apps/desktop/src/renderer/views/explore.js` | 插件页（卡片）+ 详情页（通用 `detail(p)`，连接面板 `livePanel(p)` 按插件分支） |
| `apps/desktop/src/renderer/charts.css` | 插件页样式（`/* 平台插件：安装按钮、进度条、详情页 */` 那一段） |
| `apps/desktop/src/main/persona.js` | `buildMessages(ctx)` 拼系统提示词（第 108 行起的 `sections`） |
| `apps/desktop/src/main/persona-model.js` | 她的性格模型、兴趣；`promptSection(profile)` |
| `apps/desktop/src/renderer/views/settings.js` | 设置页（现在只有 7 行，转给别的模块画） |
| `apps/desktop/src/renderer/nav-data.mjs` | 左边栏和每个板块的标签页 |
| `apps/desktop/test/plugins.test.js` | 插件测试（假 WebSocket、假 iLink、假 Electron 窗口的写法都在这里，照着写） |
| `docs/平台插件.md`、`docs/第三方许可.md`、`docs/实现进度.md`、`README.md` | 文档，做完要更新 |

---

## 3. 目标架构（做完以后长这样）

```text
                ┌──────────── 大肥鱼主进程 ────────────┐
官方 QQ ⇄ LLBot（内置，大肥鱼拉起，127.0.0.1）  ─┐        │
  或 SnowLuma / NeroNet / NapCat（用户自己的）  ─┼─ OneBot 11（正向WS / 反向WS / HTTP+上报）
                                                │        │
                                        onebot-transports.js
                                                │        │
                                         qq-onebot.js ──→ Daughter.replyFrom / receiveExternal
微信 ⇄ 腾讯 iLink（扫码） ── wechat-ilink.js ────────────→ 同上
微信客户端 + Hook ── OneBot 反向 WS ── wechat-onebot.js ──→ 同上
抖音网页（隐藏窗口） ── douyin.js ──────────────────────→ Daughter.watchContent
                                                         │
               全局人格（personas.json）──→ persona.js buildMessages 的【人设】小节
                └───────────────────────────────────────┘
```

---

## 4. 分阶段执行

每个阶段的格式：**目标 → 要改的文件 → 步骤 → 验收标准 → 提交**。前一阶段没通过验收，不要开始下一阶段。

### 阶段 A：收尾没提交的传输层（预计 0.5 天）

**目标**：把 1.2 里的 `onebot-transports.js` 和新版 `qq-onebot.js` 测完、提交。

步骤：

1. 修 `test/plugins.test.js` 里写死的版本：`assert.equal(qq.installed.version, '1.0.0')` 改成读 `registry.byId('qq').version`。
2. 给 `onebot-transports.js` 写测试（新文件 `test/onebot-transports.test.js`），**用真实的本机回环连接**，不要只用假对象：
   - `ForwardWS`：用 `channels/wechat-onebot.js` 的 `ReverseWebSocket` 在随机端口起一个服务端当“协议端”太绕——更简单的是用测试里已有的 `fakeOneBot()` 假 WebSocket（见 `plugins.test.js`）测：带令牌时 URL 里有 `access_token`、`open` 后状态 `online`、`close(1006)` 后状态 `waiting` 且按 2/4/8 秒重试、`close(1008)` 的错误文字是“访问令牌不对”、`stop()` 后不再重连、`action()` 的 echo 配对和超时。
   - `ReverseWS`：在随机空闲端口启动，用 Node 22 自带的 `WebSocket` 客户端去连 `ws://127.0.0.1:<port>/onebot/v11/ws`；分别测：无令牌被拒（401）、`Authorization: Bearer` 通过、`?access_token=` 通过、路径 `/`、`/ws` 也能连；连上后状态 `online`，服务端推一条事件 → 传输层发出 `event`；断开后状态 `waiting`。
   - `HttpTransport`：起一个假的“协议端 HTTP 接口”（`http.createServer`，对 `/get_status`、`/send_private_msg` 返回 `{status:'ok',retcode:0,data:{}}`，检查 `Authorization`），再用 `fetch` 往 `postPort` POST 事件：没令牌 401、`Authorization` 对 204、`X-Signature: sha1=<HMAC>` 对 204、坏 JSON 400、超过 1 MB 413；`action()` 遇到 401 报“访问令牌不对”、连不上报“连不上协议端的 HTTP 接口”。
   - `detect()`：起一个假 WS 服务（返回 401）和一个假 HTTP 服务（`/get_login_info` 返回 `{retcode:0,data:{user_id:123}}`），把它们的端口传进去（给 `detect` 加一个可选参数 `ports: {ws:[], http:[]}` 方便测试，默认值不变）。
3. 给新版 `qq-onebot.js` 补测试：白名单好友私聊会回、黑名单的群和 QQ 连 `receiveExternal` 都不调用、`listenOnly` 时谁都不回但陌生人照样进 `receiveExternal`、`blockNotice=false` 时被拦下不发消息、`testSend` 对不在白名单的目标抛错、`info().activity` 最多 100 条、`get_version_info` 填进 `impl`。
4. `manager.js` 里 QQ 的 `create()` 现在只传了 `wsUrl/token/ownerQQ/groups/atOnly`，改成把 `configOf('qq')` 全部字段 + `token` 传进去（`{ ...cfg, token }`）。
5. `main.js` 的 `plugin-action` 加第三个参数 `arg`（`ipcMain.handle('plugin-action', (_e, id, name, arg) => ...)`），`preload.js` 的 `pluginAction: (id, name, arg) => ...` 同步改；`manager.action(id, name, arg)` 加上 `test-send`（调 `r.testSend(arg)`）和 `detect`（调 `detect({ token, skip: [reversePort, postPort] })`，返回结果给界面）。允许的动作白名单同步更新。

验收：`npm test` 除了已知的 pet 那一条，全部通过；新增测试至少 25 条。

提交：`Add OneBot 11 transports (forward/reverse WebSocket, HTTP) for the QQ plugin`。

### 阶段 B：拆掉 NeroNet 内置，保留“导入其他协议端”（预计 0.5 天）

**目标**：用户选的是 LLBot，NeroNet 不再内置；但“从文件夹导入”“探测本机协议端”要支持 SnowLuma / NeroNet / LLBot / NapCat 的目录。

步骤：

1. 新建 `src/main/plugins/onebot-import.js`，从 `neronet.js` 挪过来 `readOneBotConfig()`、`importFromFolder()`，并扩展成认识四种目录结构：
   - SnowLuma / NeroNet：`<根>/config/onebot_<QQ>.json` 或 `<根>/data/config/onebot_<QQ>.json`，结构 `{"networks": {"httpServers":[{host,port,path,accessToken}], "httpClients":[...], "wsServers":[{host,port,path,accessToken,role}], "wsClients":[...]}}`（用户本机 `E:\ruanjian\SnowLuma\config\onebot_3568039637.json` 就是这个结构，可以只读打开对照，**不要打印 accessToken**）。
   - LLBot：`<根>/bin/llbot/data/config_<QQ>.json`（以及 `default_config.json`），结构 `{"ob11": {"connect": [{type:"ws"|"ws-reverse"|"http"|"http-post", enable, port|url, token}]}}`。
   - NapCat：`<根>/config/onebot11_<QQ>.json`，结构 `{"network": {"httpServers": [...], "websocketServers": [...], "websocketClients": [...], "httpClients": [...]}}`，字段名 `token` 而不是 `accessToken`（如果手上没有 NapCat 样本，就按这个写，并在测试里用构造的样本覆盖）。
   - 返回统一结构：`{ kind: 'snowluma'|'neronet'|'llbot'|'napcat', selfId, file, options: [{ transport: 'ws-forward'|'http'|'ws-reverse', url, token }] }`；优先推荐顺序：正向 WS > HTTP > 反向 WS。
   - 读法参考 qq-bridge 的 `src/snowluma-conn.js`（MIT，可复用，注明来源）。
2. `portBusy()`、`findRoot()`、`runPowerShell()` 挪到 `src/main/plugins/proc-util.js`（阶段 C 要用）。
3. 删除 `neronet.js`。`registry.js` 里 QQ 的 `builtin` 改成 LLBot（`{ name: 'LuckyLilliaBot', repo: 'https://github.com/LLOneBot/LuckyLilliaBot', license: 'GPL-2.0', size: '约 91 MB' }`），`provider` 选项文字改成 `['builtin', '内置 LuckyLilliaBot']`，`guide` 里提到 NeroNet 的地方改成 LLBot。
4. manager 加动作 `import`（参数是文件夹路径）：读出来以后把 `provider` 设成 `external`、按推荐项设 `transport` 和地址、令牌存进 `secrets`（`channel:qq:token`），返回“导入了什么”（不含令牌原文）。
5. main.js 加 IPC `plugin-pick-folder`：用 `dialog.showOpenDialog({ properties: ['openDirectory'] })` 让用户选文件夹，返回路径（界面拿到路径再调 `pluginAction('qq', 'import', path)`）。
6. 测试：用临时目录造四种样本，测导入结果；测令牌没有出现在返回值和日志里。

验收：测试全过；用用户本机 SnowLuma 目录手动试一次导入（只读）——导入后 QQ 插件选“连接其他协议端 / 正向 WS / ws://127.0.0.1:3001”，令牌已填（界面显示“已设置”），打开开关能变成“已连接”。**做这一步前先告诉用户**：“我要只读打开 `E:\ruanjian\SnowLuma\config\onebot_*.json` 导入令牌，并用 QQ 插件连 3001；它会和正在运行的 qq-bridge 同时收到消息，我会先打开‘只听不回’。”用户同意再做。

提交：`Import OneBot settings from SnowLuma, NeroNet, LLBot and NapCat folders`。

### 阶段 C：内置 LuckyLilliaBot（预计 2～3 天，最难的一段）

#### C0：先核对 LLBot 的真实行为（必须先做，结论写进 `docs/notes/llbot-spike.md`）

1. **先问用户**：“要下载 `LuckyLillia-CLI-win-x64.zip`（91.3 MB，来自 github.com/LLOneBot/LuckyLilliaBot v8.3.2 官方 Release，校验 SHA-256）到临时目录，查看文件并运行一次 `--help`，不登录任何 QQ，可以吗？”——上一个 Agent 问过一次、用户同意了，但下载被用户中途停下了，**所以要重新问**。
2. 同意后：下载到 `<临时目录>\llbot-spike\`（不要放进仓库），校验 SHA-256（和 GitHub API 的 `digest` 比），解压，记录：
   - 顶层目录结构、可执行文件名（`LuckyLillia.exe`？`llbot.exe`？）、`bin/llbot/`、`bin/pmhq/` 里有什么。
   - `--help` 的完整输出（命令行参数：指定 QQ 号、无头、配置目录、关闭 WebUI、端口……）。
   - `default_config.json` 和 `pmhq_config.json` 的真实内容（是不是合法 JSON）。
   - 它会不会自己弹窗、会不会要求管理员权限、会不会自动更新（`--update` 以外有没有后台更新）。
   - **不要真的启动登录流程**。如果 `--help` 本身就会启动 QQ，立即停止并告诉用户。
3. 把结论写进 `docs/notes/llbot-spike.md`：目录结构、参数表、配置文件样例（去掉任何令牌）、二维码在哪里输出（终端文字的格式，例如一行 URL、一个 PNG 路径）、怎么判断“已登录”、怎么正常退出。
4. 需要真实登录验证（二维码怎么出、登录后配置文件叫什么）时，**让用户自己做**：你准备好命令，告诉用户“请在这个窗口里用小号扫码”，用户扫完你再读文件。不要自己登录。

#### C1：实现 `src/main/plugins/llbot.js`

照着 `neronet.js` 原来的结构写（`install / uninstall / start / stop / info / connection`，`EventEmitter`，`status` 事件），区别：

- **版本和资产**：不写死在代码里。安装时请求 `https://api.github.com/repos/LLOneBot/LuckyLilliaBot/releases/latest`，找名字等于 `LuckyLillia-CLI-win-x64.zip` 的资产，取 `browser_download_url`、`size`、`digest`（`sha256:` 开头）。GitHub API 失败时（限流 403、断网）退回内置的兜底常量（v8.3.2 那一组，见 2.2），并在界面上说明“用的是内置记录的版本”。
- **CLI 版还是 Desktop 版**：默认 CLI 版（能被大肥鱼当子进程管理、二维码打在输出里）。如果 C0 发现 CLI 版不能非交互运行或不支持 Windows 有头模式，改用 Desktop 版，并在 spike 文档里写明原因。
- **安装位置**：`<userData>/plugins/qq/llbot/`（`app.getPath('userData')`），解压用 PowerShell `Expand-Archive`（`proc-util.runPowerShell`），下载用 `fetch` 流式读，边读边算 SHA-256，进度每变 1% 报一次（`{pct, label}`，label 例如“下载中 12.3 / 91.3 MB”）。校验不过就删掉、报错“下载的文件和官方发布的不一致”。
- **启动前写配置**（按 C0 核对的真实路径和键名）：
  - OneBot 11：只开一个**正向 WS**，端口默认 **3101**（不用 3001，因为用户的 SnowLuma 占着 3000/3001），`token` 用大肥鱼生成的随机令牌（存在 `secrets` 的 `channel:qq:token`），`messageFormat: "array"`，`reportSelfMessage: false`；HTTP 服务、HTTP 上报、反向 WS 都 `enable: false`；`onlyLocalhost: true`。
  - WebUI：端口默认 **3180**（避开 3080 被占的情况；如果 C0 发现改不了就用 3080 并做占用检查）。
  - PMHQ：`headless: false`（默认有头）；`quick_login_qq` 填用户在设置里填的“机器人 QQ 号”（新字段 `botQQ`，可选）。
  - 如果配置是按 QQ 号命名的（`config_<QQ>.json`），登录前写 `default_config.json`，登录后检查生成的 `config_<QQ>.json` 是否继承了我们的端口和令牌；没继承就补写并重启 LLBot 一次（这个行为要在 C0 里确认）。
- **启动**：大肥鱼自己 `spawn` LLBot（`windowsHide: true`），**进程归大肥鱼管**：stdout/stderr 逐行读，写到 `<userData>/logs/llbot.log`（超过 2 MB 轮转，照 `dsh/runtime.js` 的 `appender`）。
- **二维码**：从输出里识别二维码链接 / 图片路径（按 C0 记录的格式写正则）。拿到图片路径 → 读 PNG 转 data URL 给界面；只有链接 → 用 `qrSvg()`（`manager.js` 里已有，用 `qrcode-generator`）画成 SVG。状态 `qr`，界面显示二维码和“用 QQ 小号扫码”。
- **登录成功判断**：首选——连上它的正向 WS 并且 `get_login_info` 返回了 `user_id`；备选——输出里的登录成功日志（C0 记录格式）。成功后状态 `ready`，`emit('ready', { wsUrl: 'ws://127.0.0.1:3101', token })`。
- **停止**：先按 C0 找到的正常退出方式（如果有命令或信号）；没有就 `taskkill /PID <pid> /T`（不带 `/F`），等 10 秒，还在就 `/F`。停止后它拉起的那个 QQ 是否要关：**不要自动关**，在界面上提示“QQ 还开着，需要的话自己关掉”。
- **冲突检查**（启动前）：
  - 端口 3101 / 3180 被占 → 报错并提示到“高级”里改端口。
  - 发现本机已经在运行官方 QQ（`tasklist /FI "IMAGENAME eq QQ.exe"`）而且是有头模式 → 提示：“检测到已经开着一个 QQ。内置 LLBot 会自己再拉起一个 QQ，如果是同一个号会互相挤下线。要继续吗？”（界面上用确认对话框，用户点继续才启动）。
- **WebUI 和日志**：详情页给“打开 LLBot 管理界面”按钮（`shell.openExternal('http://127.0.0.1:3180')`，把这个地址加进 `open-external` 白名单）；“查看日志”打开 `llbot.log` 所在文件夹（`shell.showItemInFolder`）。
- **卸载 QQ 插件时**：停止 LLBot、删除 `<userData>/plugins/qq/llbot/`。

#### C2：接进 QQ 插件

- `registry.js` QQ 字段：`provider` 默认 `builtin`；新增 `botQQ`（机器人小号，可选，`section: 'conn'`，`when: { provider: 'builtin' }`）、`headless`（布尔，默认 false，`advanced`，`when: { provider: 'builtin' }`，标签“无头模式（不需要 QQ 客户端，但官方说有掉线风险）”）、`builtinWsPort`（默认 3101，`advanced`）、`builtinWebuiPort`（默认 3180，`advanced`）。
- `manager.js`：
  - QQ `create()`：`provider === 'builtin'` 时，确保 LLBot 已安装（没装就报“先点‘下载并开启内置协议端’”），启动 LLBot，用它的 `connection()` 做 `ForwardWS`。LLBot `ready` 事件到来时，如果 QQ 插件是打开的，重建 QQ 运行实例（拿最新令牌）。
  - 新动作：`builtin-install`（带进度，进度事件用 `progress` 事件，`id: 'qq'`，`key: 'llbot'`）、`builtin-start`、`builtin-stop`、`builtin-webui`、`builtin-logs`。
  - QQ 插件关掉（`setEnabled(false)`）时同时停止 LLBot；卸载时卸载 LLBot。
  - `runtimeInfo('qq')` 里加 `builtin: llbot.info()`（即使 QQ 运行实例没起来也要有，界面要显示“没下载 / 已下载 / 运行中 / 等你扫码 / 已登录 / 出错”）。
- 安装 QQ 插件本身（卡片上的“+”）**不下载** LLBot；下载是详情页里单独的按钮（因为有 91 MB，而且用户可能用自己的协议端）。

#### C3：测试

- `test/llbot.test.js`：用假的 `fetch`（返回一个小 zip 的字节流和对应的 digest）、假的 `runPowerShell`、假的 `spawn`（一个 `EventEmitter`，可以往 stdout 推行）测：下载进度、SHA 不对时报错并删文件、GitHub API 403 时用兜底常量、配置文件写得对（合法 JSON、端口、令牌、只开正向 WS、onlyLocalhost）、输出里出现二维码行 → 状态 `qr` 并带 `qr.svg` 或 `qr.png`、出现登录成功 → `ready`、端口被占 → 报错、停止流程先温和后强制。
- 真实验证（要用户参与）：用户同意后在本机真的下载、启动、扫码登录一次；验收是 QQ 详情页显示“已连接 · 小号昵称（号码）”，用户用大号私聊小号收到她的回复。**扫码和登录由用户完成。**

验收：单元测试全过；真实验证通过或明确记录卡在哪一步（写进 `docs/notes/llbot-spike.md`）。

提交：`Built-in LuckyLilliaBot for the QQ plugin: download, verify, start, QR login`。

### 阶段 D：QQ 详情页重做（照 qq-bridge 控制台，预计 1～1.5 天）

**目标**：QQ 详情页不再用通用的 `detail(p)`，换成专门的 `detailQQ(p)`，信息结构对齐 qq-bridge 控制台。其他插件继续用通用详情页。

页面结构（从上到下；宽屏两列，窄屏一列，沿用 `.plug-*` 样式和颜色变量）：

1. **头部**（已有）：图标、名字、版本、开关。
2. **总览四张卡**（照“运行总览”）：
   - 连接：状态文字（已连接 / 等待连接 / 出错），下面一行连接方式和地址（`info.endpoint`）。
   - 协议端：`impl.name impl.version`（没有就写“内置 LuckyLilliaBot / 其他协议端”）；“最近一次收到事件：N 秒前”（`lastEventAt`，每秒在界面上自己刷新数字，不要每秒打 IPC）。
   - 登录的 QQ：`self.nickname（self.user_id）`。
   - 今天：收到 / 回复 / 只记下 / 拦下（`counts`）。
3. **协议端**（单选卡片，照“运行模式”那种卡片）：
   - 「内置 LuckyLilliaBot」：没下载时显示大小、许可证（GPL-2.0）、来源链接、按钮“下载并开启”（带进度条）；下载后显示状态（运行中 / 等你扫码 / 已登录）、二维码区域、按钮“启动 / 停止 / 打开管理界面 / 查看日志”、字段“机器人 QQ 号（可选）”、高级里“无头模式”“端口”。
   - 「连接其他协议端」：三张小卡片选连接方式（正向 WS / 反向 WS / HTTP），每张卡片写它对应协议端里叫什么（`transports[].impl`，例如“协议端里的 wsServers / WebSocket 服务器”）；下面是对应的地址或端口字段（反向 WS 和 HTTP 显示要填进协议端的地址，带“复制”按钮）；按钮“从文件夹导入”“探测本机协议端”（探测结果列成表：地址、类型、是否需要令牌，每行一个“用这个”按钮）。
   - 访问令牌行：状态（已设置 / 还没设置）、**粘贴**输入框（`type=password`，保存后清空输入框，只显示“已设置”）、生成、复制。
4. **访问与安全**（照“访问与安全”页）：管理员 QQ（你的大号）、允许的群、允许私聊的其他 QQ、黑名单群、黑名单 QQ（后两个放“高级”里）、“被拦下时在群里回一句”。页脚一行：“管理员 xxx · N 个白名单群 · N 位白名单好友”。
5. **行为**：群里只有被 @ 才回、允许她主动找你、**只听不回**（大开关，打开后头部也显示“静默中”标记）。旁边说明：“本机还有别的机器人（比如 qq-bridge）连着同一个协议端时，先打开这个，避免两边一起回。”
6. **测试发送**（照“调试与运维”）：群 / 私聊下拉、目标号、内容、“发送测试”；结果用 toast 显示；只允许白名单目标（主进程已经检查，界面也提示）。
7. **活动日志**：最近 100 条（`info.activity`），每条：时间、位置（群 xxx / 私聊 你 / 私聊 12***34）、类型标签（in / out / ignored / blocked / conn / error，用不同颜色的小标签），倒序。只记“做了什么”，**不显示聊天内容**。
8. **接入步骤**、**风险**、**卸载**（已有）。

实现要点：

- 状态推送：`onStatus` 时只更新总览卡、协议端区、活动日志这几个容器（给它们各自的 `id`），**不要整页重画**，正在填的输入框不能被冲掉（参考现有 `patchLive()` 的做法）。
- 字段按 `section` 分组渲染（`conn` / `access` / `behavior`），`hint` 里的 `{reversePort}`、`{postPort}` 用当前草稿值替换。
- 截图场景：在 `scripts/shots.js` 的 `PREVIEW_SCENES` 里加：QQ 详情-内置未下载、QQ 详情-其他协议端（正向 WS）、QQ 详情-HTTP 方式、探测结果、只听不回打开。截图时不会真的下载 LLBot（截图用的是临时数据目录，不点下载按钮）。

验收：截图逐张看过、没有重叠和溢出、窄窗口（900px 以下）一列排布正常；用户本机用“其他协议端 + 导入 SnowLuma”能连上（阶段 B 已验证）。

提交：`Redesign the QQ plugin page after the qq-bridge console`。

### 阶段 E：她的全局人格（照 qq-bridge“人格与角色”，预计 1 天）

**目标**：用户可以写多份人格提示词（Markdown），选一份启用；启用的那份会加进她的系统提示词，对桌面、QQ、微信、内核都生效。

数据：

- 存在 `store` 的 `personas`（`<userData>/personas.json`）：
  ```json
  { "active": "xiaojingyu", "limit": 11000,
    "list": [ { "id": "xiaojingyu", "name": "小鲸鱼", "text": "# 角色卡……", "source": "qq-bridge roles/小鲸鱼.md（MIT）", "updatedAt": 1795500000000 } ] }
  ```
- `limit` 默认 11000 字符，范围 500～30000（每 1000 字约 0.7k～1k token，界面上显示估算）。
- 新模块 `src/main/personas.js`：`list() / get(id) / save({id?, name, text}) / remove(id) / setActive(id|null) / setLimit(n) / activeText()`；名字只允许中文、字母、数字、横线（照 qq-bridge）；同名保存 = 覆盖；`activeText()` 按 `limit` 截断（截在段落边界，不要截断半个字），并去掉 `role-card.js` 那种只给 QQ 仿真用的小节——简单做法：先照搬 `parseRoleSections` / `selectRoleText`（MIT，注明来源），模式固定用 `chat`。

接入提示词：

- `persona.js` 的 `buildMessages()`：在 `sections` 里 `persona(NAME), STYLE` 之后、【关于 TA】之前插入：
  `【你的人设（主人写的，优先于上面的默认描述）】\n<activeText>`
  没有启用的人格就不加。`ctx` 里新增 `personaText` 字段，由 `daughter.js` 的 `context()` 从 `personas.activeText()` 取。
- 注意：人设和她的“性格模型”（`persona-model.js` 的 Big Five、兴趣、成长）是两回事——人设是写死的文本，性格模型会自己长。界面上要写清楚这一点。

界面：

- 放在「设置」板块下新加一个标签页“人格与角色”（`nav-data.mjs` 给 settings 加 `{ id: 'persona', label: '人格与角色' }`，新建 `src/renderer/views/persona.js`，`settings.js` 按 tab 分发）。
- 页面结构照 qq-bridge：
  1. 说明卡：“人设（这里写的）= 她是谁、什么性格、怎么说话；性格模型（‘我们’页里那些）= 她和你相处中自己长出来的。两者都会交给模型。”
  2. 人格列表：每张卡片显示名字、总字数、注入字数（截断后）、“启用中”标记；点卡片载入编辑。
  3. 编辑区：名字、Markdown 文本框（等宽字体、自动高度）、字数统计（实时）、按钮：新建 / 保存 / 另存为副本 / 删除（确认）/ 清空表单 / 设为启用 / 停用。
  4. 注入上限：数字框 + 保存，旁边写估算的 token。
  5. 导入：“从文件导入（.md）”（`dialog.showOpenDialog`，只读 .md/.txt，≤ 200 KB）；“导入预设”：小鲸鱼、傲娇助手（从 `E:\Project\qq-bridge\roles` 复制到 `apps/desktop/assets/personas/`，文件头保留来源和 MIT 声明，并登记到 `docs/第三方许可.md`）。**导入前先读一遍内容**，确认里面没有令牌、QQ 号、群号这类私人信息；有的话删掉再放进仓库。
- IPC：`personas-list`、`personas-save`、`personas-remove`、`personas-activate`、`personas-limit`、`personas-import-file`。

测试：`test/personas.test.js`——保存 / 同名覆盖 / 删除启用中的那份后 `active` 变 null / 截断在段落边界 / 名字校验 / `buildMessages` 里有【你的人设】且位置在【关于 TA】之前 / 没启用时没有这一节。

验收：测试全过；截图看人格页；桌面聊天里启用“傲娇助手”后她的语气明显变化（需要 DeepSeek Key，用户本机有就让用户自己试一句）。

提交：`Add global persona cards (create, edit, activate) after the qq-bridge persona page`。

### 阶段 F：微信（预计 1～1.5 天）

#### F1：扫码登录（iLink）真机验证

- 代码已经有（`wechat-ilink.js`），但**从没连过真实服务**。
- 告诉用户：“微信插件扫码登录要连腾讯的 iLink 服务（ilinkai.weixin.qq.com），会用你的微信扫码授权一个机器人。要现在试吗？”用户同意后：用户在详情页点“扫码登录”、用微信扫、手机上确认；你只看界面状态和日志（`<userData>/logs` 和详情页“最近日志”）。
- 验收：状态“已连接”；用户用这个微信给她发一句话能收到回复；她的主动消息能发出去（如果被拒，记下 errcode 和 errmsg）。
- 常见问题对照第 6 节。修了什么都要补测试（用 `plugins.test.js` 里的 `fakeILink` 复现）。

#### F2：本机 Hook 模式对齐 WeChatAgent

- 逐项对照 `E:\Project\wechatagent-review\scripts\hook-onebot.mjs` 和我们的 `apps/desktop/src/main/channels/wechat-onebot.js`：
  - 反向 WS 的地址、路径（我们是 `ws://127.0.0.1:11229/ws`）、令牌头、心跳。
  - 事件字段：`post_type / message_type / user_id / group_id / message / message_id / sender / wechatagent.senderWxid`。
  - 合成数字 ID 的算法：我们的 `onebotId()` 是 `sha256 前 16 位 hex % 2147483647 + 1`——**必须和 hook-onebot.mjs 的算法完全一致**，否则主动消息发不到主人。如果不一致，以 hook-onebot.mjs 为准改我们的，并加测试（拿同一个 wxid 两边算出来的值比较）。
  - 发送动作：`send_private_msg / send_group_msg` 的参数格式、发送确认（WeChatAgent 等“新的服务器消息 ID”才算发出去）。
- 健康检查：如果 Hook 提供 `/WeChatAgent/health`，详情页加“检查 Hook”按钮，把错误码翻译成人话（`BACKEND_UNAVAILABLE`→“Hook 没有运行，或者端口不对”；`HOOK_VERSION_MISMATCH`→“微信版本和 Hook 不匹配”；`HOOK_ACCOUNT_NOT_READY`→“微信还没登录好”；`NO_NEW_SERVER_RECEIPT`→“消息可能没发出去，先看看微信里有没有”）。
- **不要**把 Hook、DLL、构建脚本复制进我们的仓库，也不要替用户构建或注入。

#### F3：微信详情页对齐 QQ 详情页的样式

- 总览卡（连接 / 登录的微信 / 今天的收发）、连接方式卡片（扫码登录 / 本机 Hook）、活动日志——复用阶段 D 的组件（把 D 里的卡片、日志渲染函数抽成通用函数，QQ 和微信共用）。

提交：`Verify WeChat iLink login and align Hook mode with WeChatAgent`（真机验证没做成就只提交代码改动，提交信息里写“not verified against a live account”）。

### 阶段 G：抖音真机验证（预计 0.5 天）

- 告诉用户需要他扫码登录抖音（建议小号）。用户在详情页点“登录抖音”扫码，关掉窗口。
- 你点“现在去刷”（或把“刷的时候把窗口显示出来”打开再刷），看：有没有抓到推荐列表（`douyin.js` 的 `FEED_URL` 正则是否匹配真实请求）、每条有没有交给 `watchContent`（“意识和记忆”页能看到“在抖音看了……”）、遇到验证码时是否停下并显示窗口。
- 如果推荐接口地址变了：在显示窗口的情况下打开 DevTools（`webContents.openDevTools()` 只在开发时临时加，提交前去掉）找到真实的推荐请求，更新 `FEED_URL` 和 `parseFeed()`，补测试样本（样本里去掉用户信息）。

提交：`Verify Douyin watching against the live site`。

### 阶段 H：文档、截图、交付（预计 0.5 天）

1. 更新 `docs/平台插件.md`（QQ：内置 LLBot / 其他协议端 / 四种网络方式 / 导入 / 只听不回；人格页；微信 Hook 对齐结果；抖音验证结果）。
2. 更新 `docs/第三方许可.md`：qq-bridge（MIT，复用了哪些文件）、LuckyLilliaBot（GPL-2.0，**不随程序分发**，用户点开启时从官方下载）、人格预设来源。
3. 更新 `docs/实现进度.md` 阶段 3 那一条、`README.md` 的路线图和截图（`docs/images/shots/plugins.jpg`、`plugins-qq.jpg`，用阶段 D 的新截图，宽 1783，JPEG 质量 85）。
4. 跑全部测试、跑截图、自己看一遍每张图。
5. 给用户一份交付说明：做了什么、每一项验证到什么程度（单元测试 / 截图 / 真机）、没做完的、风险。问用户要不要合并到 `dev`（不要自己合）。

---

## 5. 数据和接口速查

### 5.1 设置存储（`<userData>/settings.json`）

```json
{
  "channels": { "qq": { "provider": "builtin", "transport": "ws-forward", "wsUrl": "ws://127.0.0.1:3001", "ownerQQ": "…", "groups": [], "friends": [], "listenOnly": false, "...": "…" } },
  "plugins":  { "qq": { "version": "1.1.0", "installedAt": 1795500000000, "enabled": true } },
  "secrets":  { "channel:qq:token": { "enc": "<系统加密的密文>" }, "channel:wechat:botToken": { "enc": "…" } }
}
```

令牌只通过 `secrets`（`src/main/secrets.js`，Electron safeStorage）存取；界面永远拿不到明文，“复制”由主进程写剪贴板。

### 5.2 插件运行实例要实现的接口

`start(): Promise`、`stop(): Promise`、`info(): object`（必须有 `state`）、`on('status', fn)`；聊天类还要 `sendOwner(text)`；QQ 还有 `testSend({kind,target,text})`。

### 5.3 状态值（界面 `STATE_TEXT` 里要有对应文字）

`stopped, connecting, online, waiting, error, logged-out, qr, scanned, stale, idle, watching, needs-check, installing`；LLBot 另有 `not-installed, downloading, starting, qr, ready, stopping`。

---

## 6. 遇到什么情况怎么做

| 情况 | 怎么做 |
| --- | --- |
| `npm install` 报 ERESOLVE（依赖冲突） | 先看是不是 `package-lock.json` 里留着旧的 `0.0.1-rc.5` DSH 包。备份 lock 文件到临时目录，删掉 `node_modules/@deepseek-ai` 和 `package-lock.json` 重装；装完确认 `electron` 仍是 45.2.3、`three` 0.170.0、`electron-builder` 26.18.0 |
| 加了新的运行时依赖后 `dsh-config.test.js` 的“DSH 打包”测试失败 | 把包名加进测试里的 `APP_DEPENDENCIES` 列表，并在 `package.json` 里写死版本（不要 `^`） |
| 测试里端口冲突（EADDRINUSE） | 测试一律用端口 0（让系统分配）再读实际端口，不要写死端口 |
| Electron 内核启动报 `node-addon-require-builtin unsupported` | 正常，内核靠 `--expose-internals` 解析插件；确认 `dsh/runtime.js` 启动参数里有 `--expose-internals`，不要去掉 |
| 连协议端一直“等待连接”，错误“连不上协议端” | 用 `Get-NetTCPConnection -State Listen` 看端口有没有人在听；没有 → 协议端没开或端口不对；有 → 看是不是连错了类型（HTTP 端口当成 WS 连了） |
| 错误“协议端拒绝了连接：访问令牌不对” | 令牌没填或填错。用“从文件夹导入”重新导入，或让用户在协议端 WebUI 里复制令牌粘贴进来。**不要自己去协议端 WebUI 登录** |
| 连上了但收不到消息 | 检查协议端的 `messageFormat`（要 `array` 或 `string` 都能解析，`parseMessage` 已支持）；检查 `reportSelfMessage`；看 QQ 插件活动日志里有没有“陌生人私聊，只记下不回”——可能是 `ownerQQ` 填成了机器人小号 |
| 她回了两遍 / 用户说群里两个“她”在说话 | 本机还有别的机器人（qq-bridge）连着同一个协议端。告诉用户打开“只听不回”或者停掉其中一个，**不要替用户停 qq-bridge** |
| LLBot 下载很慢或失败 | 断点续传不做；失败就删 `.part` 文件、报错，让用户重试。不要换成第三方镜像（来源必须是 GitHub 官方 Release） |
| LLBot 的 SHA-256 对不上 | 删文件、报错，绝不继续解压运行 |
| GitHub API 返回 403（限流） | 用兜底常量（2.2 节的 v8.3.2），界面注明“用的是内置记录的版本” |
| LLBot 启动后找不到二维码 | 读 `llbot.log` 看实际输出格式，更新正则；暂时给用户“打开 LLBot 管理界面”按钮让他在 WebUI 里扫 |
| LLBot 启动要管理员权限 / 弹 UAC | 停下来告诉用户，不要绕过；记进 spike 文档 |
| LLBot 拉起 QQ 后用户原来的 QQ 被挤下线 | 这是同一个号在两处登录。提示用户：内置 LLBot 要用**另一个小号**，或者改用“连接其他协议端” |
| 用户本机的 SnowLuma 端口和内置 LLBot 冲突 | 内置默认端口已经避开（3101 / 3180）；还冲突就在“高级”里改端口 |
| 微信 iLink 返回 errcode -14 | 令牌失效：状态变“登录失效”，让用户重新扫码。主动消息被拒（session timeout）：让用户先给她发一句话 |
| 微信 iLink 扫码状态是 `need_verifycode` | 目前不支持输入验证码，提示用户稍后再试；如果经常出现，按 dsh-wechat 的 `login.ts` 加一个输入框（`&verify_code=`），最多 3 次 |
| 微信 Hook 模式主动消息发不到主人 | 九成是合成数字 ID 算法和 WeChatAgent 不一致（阶段 F2） |
| 抖音一条都刷不到 | 多半是验证码，插件会显示窗口；如果显示窗口后也没有推荐请求，检查 `FEED_URL` 是否还匹配（阶段 G） |
| 截图里内容重叠、文字溢出 | 改 `charts.css` 里 `.plug-*` 的样式；窄屏用 `@media (max-width: 900px)` 变一列 |
| 修改后整文件换行符变了 | 用 `newline='\n'` 重写；`git diff --stat` 确认只有你改的行 |
| 不确定某个第三方代码能不能复制 | 不复制，只参考思路，自己写；在提交说明里写“参考了 X 的思路，没有复制代码” |
| 需要用户扫码 / 登录 / 同意下载 | 停下来，一次问一件事，说清楚要做什么、为什么、会不会影响他正在跑的东西 |
| 本文和用户新的要求冲突 | 以用户的新要求为准，并在交付说明里写出改了计划的哪一部分 |
| 任何“看起来要删除、重置、覆盖用户数据”的操作 | 先问用户 |

---

## 7. 总验收清单（全部做完时逐条打勾）

- [ ] `npm test`：除 `pet.test.js` 那一条已知失败外全部通过；新增测试覆盖传输层、导入、LLBot、人格、QQ 新行为。
- [ ] QQ：内置 LLBot 能下载（校验通过）、启动、显示二维码、用户扫码后“已连接”，大号私聊有回复。
- [ ] QQ：“连接其他协议端”三种连接方式都能连（至少用本机 SnowLuma 验证正向 WS 和 HTTP；反向 WS 用单元测试验证）。
- [ ] QQ：从 SnowLuma 文件夹导入成功，令牌没有出现在界面、日志、截图里。
- [ ] QQ：只听不回、白名单好友、黑名单、测试发送、活动日志都在界面上能用。
- [ ] 人格页：新建、编辑、另存为、删除、启用、停用、注入上限、导入 .md、导入预设；提示词里能看到【你的人设】。
- [ ] 微信：扫码登录真机结果已记录；Hook 模式和 WeChatAgent 对齐（合成 ID 测试通过）。
- [ ] 抖音：真机结果已记录。
- [ ] 文档：`平台插件.md`、`第三方许可.md`、`实现进度.md`、`README.md`、`docs/notes/llbot-spike.md` 已更新。
- [ ] 截图：插件页、QQ 详情（内置 / 其他协议端 / HTTP / 探测结果 / 只听不回）、人格页，逐张看过。
- [ ] 所有提交在 `feature/platform-plugins` 上，没有推送、没有合并；交付说明已发给用户。
