/* BGA 自动扇出 - 沙箱入口（Task 1 最小版） */
'use strict';

var BGA = {
  iframeId: 'bgaFanout',
  html: '/iframe/fanout.html',
  width: 820,
  height: 660,
  uuid: '7f3a9c1e4b5d4a2e8c6f0b1d3e5a7c9b'
};

function bgaToast(msg, type) {
  try { eda.sys_Message.showToastMessage(msg, type || 'info'); } catch (e) { /* 忽略 */ }
}

function activate(eventName) {
  if (eventName === 'onEditorPcb') {
    bgaToast('BGA 扇出插件已就绪', 'success');
  }
}

function openFanoutDialog() {
  bgaToast('入口已触发（Task 1 占位）', 'info');
}
