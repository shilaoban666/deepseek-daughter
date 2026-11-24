// 管理外部协议端进程用的小工具：查端口占用、跑 PowerShell、在解压目录里找根目录。
// 从原来的 neronet.js 挪过来（内置协议端改成了 LuckyLilliaBot，见 onebot-import.js / llbot.js）。

const fs = require('fs');
const path = require('path');
const net = require('net');
const { spawn } = require('child_process');

/** 端口是不是已经被别的程序占了 */
function portBusy(port, host = '127.0.0.1') {
  return new Promise((resolve) => {
    const s = net.createServer();
    s.once('error', (err) => resolve(err.code === 'EADDRINUSE' || err.code === 'EACCES'));
    s.once('listening', () => s.close(() => resolve(false)));
    s.listen(port, host);
  });
}

/** 在解压目录里找满足 isRoot(dir) 的那一层（压缩包里可能还包了一层文件夹） */
function findRoot(dir, isRoot, depth = 0) {
  if (!fs.existsSync(dir)) return null;
  if (isRoot(dir)) return dir;
  if (depth > 2) return null;
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (!e.isDirectory()) continue;
    const r = findRoot(path.join(dir, e.name), isRoot, depth + 1);
    if (r) return r;
  }
  return null;
}

/** 跑一个 PowerShell 脚本，收集输出 */
function runPowerShell(args, { cwd, timeoutMs = 120000, spawnImpl = spawn } = {}) {
  return new Promise((resolve) => {
    const child = spawnImpl('powershell.exe', ['-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', ...args], { cwd, windowsHide: true });
    let out = '';
    let err = '';
    child.stdout?.on('data', (d) => (out += d));
    child.stderr?.on('data', (d) => (err += d));
    const timer = setTimeout(() => child.kill(), timeoutMs);
    child.on('error', (e) => {
      clearTimeout(timer);
      resolve({ code: -1, out, err: err + e.message });
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      resolve({ code, out, err });
    });
  });
}

module.exports = { portBusy, findRoot, runPowerShell };