// 大肥鱼内嵌 DSH 的启动入口（DSH 0.2.2）。
//
// 完整的 dsh 命令行连同它的几十个产品套件有 1 GB 多，大肥鱼只要其中“收一句话、回一句话”的那一小部分。
// 所以不走 `dsh --profile ...`，而是用 DSH 的启动器（dsh-app-boot）直接启动大肥鱼写好的 cordis.yml。
// - 配置文件路径由主进程通过环境变量 DFY_DSH_CONFIG 传进来。
// - 插件名按大肥鱼的安装目录解析（这个文件所在的 dsh/，往上就是 node_modules），而不是 cordis.yml 所在的数据目录。
//   这要靠 Node 内部的模块加载器，所以主进程用 --expose-internals 启动这个文件。
// 打包后这个目录和 node_modules 都在 app.asar.unpacked 里（见 package.json 的 asarUnpack）。

import { installFailLoud, boot } from '@deepseek-ai/dsh-app-boot';

const config = process.env.DFY_DSH_CONFIG;
if (!config) {
  process.stderr.write('[dafeiyu] 缺少 DFY_DSH_CONFIG：不知道该启动哪份内核配置\n');
  process.exit(2);
}

installFailLoud('dsh');
await boot('dsh', config, [], undefined, new URL('./', import.meta.url).href);
