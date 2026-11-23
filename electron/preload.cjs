// Ponte mínima e segura entre o jogo e o Electron: só "sair do jogo".
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('desktop', {
  quit: () => ipcRenderer.send('app:quit'),
});
