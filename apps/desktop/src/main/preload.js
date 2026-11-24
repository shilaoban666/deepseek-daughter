// 只把需要的接口暴露给界面，界面拿不到 Node 和 API Key

const { contextBridge, ipcRenderer } = require('electron');

const on = (channel) => (fn) => {
  const handler = (_e, ...args) => fn(...args);
  ipcRenderer.on(channel, handler);
  return () => ipcRenderer.removeListener(channel, handler);
};

contextBridge.exposeInMainWorld('fish', {
  init: () => ipcRenderer.invoke('init'),
  cortex: () => ipcRenderer.invoke('cortex'),
  petSkin: () => ipcRenderer.invoke('pet-skin'),
  // 平台插件：清单、保存设置、令牌（生成 / 复制到剪贴板，拿不到明文）
  channelsList: () => ipcRenderer.invoke('channels-list'),
  channelsSave: (id, values) => ipcRenderer.invoke('channels-save', id, values),
  channelsSecret: (id, action, value) => ipcRenderer.invoke('channels-secret', id, action, value),
  // 平台插件：安装（进度通过 onPluginProgress 推过来）、卸载、开关、插件自己的动作（扫码、登录、刷）
  pluginInstall: (id) => ipcRenderer.invoke('plugin-install', id),
  pluginUninstall: (id) => ipcRenderer.invoke('plugin-uninstall', id),
  pluginEnable: (id, on) => ipcRenderer.invoke('plugin-enable', id, on),
  pluginAction: (id, name, arg) => ipcRenderer.invoke('plugin-action', id, name, arg),
  pluginPickFolder: () => ipcRenderer.invoke('plugin-pick-folder'),
  // 内嵌的 DSH 内核：状态、启动、停止、重启、通过内核说一句话
  dshStatus: () => ipcRenderer.invoke('dsh-status'),
  dshStart: () => ipcRenderer.invoke('dsh-start'),
  dshStop: () => ipcRenderer.invoke('dsh-stop'),
  dshRestart: () => ipcRenderer.invoke('dsh-restart'),
  dshSay: (text) => ipcRenderer.invoke('dsh-say', text),
  onDsh: on('dsh'),
  onChannelMessage: on('channel-message'),
  onPluginProgress: on('plugin-progress'),
  onPluginStatus: on('plugin-status'),
  send: (text) => ipcRenderer.invoke('send', text),
  saveSettings: (s) => ipcRenderer.invoke('save-settings', s),
  // 记忆：忘掉（归档）、恢复、彻底删除、改内容、处理矛盾
  forget: (id) => ipcRenderer.invoke('forget', id),
  restoreMemory: (id) => ipcRenderer.invoke('restore-memory', id),
  deleteMemory: (id) => ipcRenderer.invoke('delete-memory', id),
  editMemory: (id, text) => ipcRenderer.invoke('edit-memory', id, text),
  resolveConflict: (id, keepId) => ipcRenderer.invoke('resolve-conflict', id, keepId),
  // 人格：撤销一次成长
  undoGrowth: (id) => ipcRenderer.invoke('undo-growth', id),
  // 睡眠巩固、备份
  consolidate: () => ipcRenderer.invoke('consolidate'),
  receiveExternal: (payload) => ipcRenderer.invoke('receive-external', payload),
  backup: () => ipcRenderer.invoke('backup'),
  backups: () => ipcRenderer.invoke('backups'),
  usage: () => ipcRenderer.invoke('usage'),
  openExternal: (url) => ipcRenderer.invoke('open-external', url),
  refreshBalance: () => ipcRenderer.invoke('refresh-balance'),
  onVitals: on('vitals'),
  onReplyStart: on('reply-start'),
  onReplyDelta: on('reply-delta'),
  onReplyEnd: on('reply-end'),
  onProactive: on('proactive'),
  onMemory: on('memory'),
  onProfile: on('profile'),
  onThought: on('thought'),
  onDiary: on('diary'),
  onNotice: on('notice'),
  onUs: on('us'),
  addAnniversary: (x) => ipcRenderer.invoke('add-anniversary', x),
  removeAnniversary: (id) => ipcRenderer.invoke('remove-anniversary', id),
  removeSlang: (term) => ipcRenderer.invoke('remove-slang', term),
  markFalsePositive: () => ipcRenderer.invoke('mark-false-positive'),
  // 全局人格：列表、保存、删除、启用/停用、注入上限、导入文件/预设
  personasList: () => ipcRenderer.invoke('personas-list'),
  personasSave: (payload) => ipcRenderer.invoke('personas-save', payload),
  personasRemove: (id) => ipcRenderer.invoke('personas-remove', id),
  personasActive: (id) => ipcRenderer.invoke('personas-active', id),
  personasLimit: (limit) => ipcRenderer.invoke('personas-limit', limit),
  personasImportFile: () => ipcRenderer.invoke('personas-import-file'),
  personasImportPreset: (key) => ipcRenderer.invoke('personas-import-preset', key),
});
