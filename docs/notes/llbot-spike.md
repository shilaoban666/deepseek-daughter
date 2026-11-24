# LuckyLilliaBot (LLBot) C0 实测核对笔记

- 核对日期：2026-11-25
- 发布包：`LuckyLillia-CLI-win-x64.zip`（v8.3.2，官方 GitHub Release `LLOneBot/LuckyLilliaBot` / `LuckyLilliaDev/LuckyLilliaBot`）
- 文件大小：95,713,510 bytes（约 91.3 MB）
- SHA-256 实测：`3b29f2bdaafbbb1e0e494e42d81da7566aeb16114e9eb42a5d168c59dbcadcb7`（与 GitHub Release API `digest` 一致）

## 1. 解压后目录结构

```text
<root>/
  LuckyLillia.exe          # 1,905,152 bytes（CLI 启动器 v2.1.4）
  使用说明.txt
  更新日志.txt
  bin/
    llbot/
      default_config.json  # 合法 JSON，无注释
      llbot.js
      node.exe
      ffmpeg.exe / ffprobe.exe
      webui/
      node_modules/
    pmhq/
      pmhq.exe
      pmhq.dll
```

## 2. `LuckyLillia.exe --help` 实测输出

- `--help` 正常打印帮助并退出（返回码 0），**不会**拉起 QQ、**不会**弹 UAC/管理员权限框。
- 关键选项：
  - 默认（无参数）：PMHQ 有头模式（attach QQ）。
  - `--headless`：无头直连模式（不启动 PMHQ，直接拉起 LLBot 直连 QQ 协议，二维码由 LLBot 打印到终端）。
  - `--qq=<number>`：快速登录 QQ 号（两种模式均生效）。
  - `--update`：仅在显式传参时检查更新。
  - `--no-exit-with-qq` / `--qq-exit-delay=<秒>`：PMHQ 模式退出控制。

## 3. `bin/llbot/default_config.json` 实测结构

- 为标准合法 JSON（无 `//` 注释）。
- 本地绑定字段：官方默认配置在 `webui`、`ob11.connect[ws]`、`ob11.connect[http]`、`milky.http`、`satori` 中使用 `"host": "127.0.0.1"`。
- `ob11.connect` 包含 4 个对象，按 `type` 区分：`ws`、`ws-reverse`、`http`、`http-post`；令牌键名为 `token`。

## 4. 对 `apps/desktop/src/main/plugins/llbot.js` 的核对与调整

- `EXE = 'LuckyLillia.exe'`、`isRoot` 检查 `LuckyLillia.exe` 与 `bin/llbot`：与实测完全一致。
- 已补充：
  - `writeConfig` / `connectSpec` 在 `webui` 与 `ob11.connect`（`ws` / `http`）显式写入 `host: '127.0.0.1'`。
  - `start()` 启动子进程时按设置传入 `['--headless']` 与 `--qq=<botQQ>`。
- 未在本机执行真实 QQ 扫码登录（遵守安全规矩，留待用户用小号在详情页“下载并开启”后自行扫码验证）。
