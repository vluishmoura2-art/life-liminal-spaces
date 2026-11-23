// Processo principal do Electron: abre o jogo (build do Vite em dist/) numa janela em tela cheia, sem bordas.
const { app, BrowserWindow, ipcMain, protocol, net, Menu, shell } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const GAME_DIR = path.join(__dirname, '..', 'dist');
const SCHEME = 'app';

// Desempenho: WebGL por hardware mesmo em GPUs da "lista negra" do Chromium, rasterização na GPU
// e sem limite de FPS no vsync do compositor além do próprio monitor.
app.commandLine.appendSwitch('ignore-gpu-blocklist');
app.commandLine.appendSwitch('enable-gpu-rasterization');
app.commandLine.appendSwitch('enable-zero-copy');
app.commandLine.appendSwitch('force_high_performance_gpu');
// Áudio sem esperar gesto extra (o jogo ainda pede o clique de "PLAY" para o pointer lock)
app.commandLine.appendSwitch('autoplay-policy', 'no-user-gesture-required');

// As texturas (.ktx2), o transcoder Basis e o WASM são carregados com fetch(), que o Chromium bloqueia em
// file://. Servimos dist/ por um protocolo próprio, seguro e com fetch habilitado: app://game/...
protocol.registerSchemesAsPrivileged([
  { scheme: SCHEME, privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true } },
]);

function createWindow() {
  const win = new BrowserWindow({
    fullscreen: true,
    frame: false,
    autoHideMenuBar: true,
    backgroundColor: '#000000',
    show: false,
    title: 'Backrooms — Found Footage',
    icon: path.join(__dirname, 'icon.png'),
    webPreferences: {
      preload: path.join(__dirname, 'preload.cjs'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      backgroundThrottling: false,
      spellcheck: false,
    },
  });
  win.setMenu(null);
  win.once('ready-to-show', () => win.show());
  // F11 alterna tela cheia; F12 abre as ferramentas de desenvolvedor (depuração)
  win.webContents.on('before-input-event', (event, input) => {
    if (input.type !== 'keyDown') return;
    if (input.key === 'F11') {
      win.setFullScreen(!win.isFullScreen());
      event.preventDefault();
    } else if (input.key === 'F12') {
      win.webContents.toggleDevTools();
      event.preventDefault();
    }
  });
  // links externos (se houver) abrem no navegador do sistema
  win.webContents.setWindowOpenHandler(({ url }) => {
    void shell.openExternal(url);
    return { action: 'deny' };
  });
  void win.loadURL(`${SCHEME}://game/index.html`);
}

app.whenReady().then(() => {
  Menu.setApplicationMenu(null);
  protocol.handle(SCHEME, (request) => {
    const { pathname } = new URL(request.url);
    const file = path.normalize(path.join(GAME_DIR, decodeURIComponent(pathname)));
    // nunca sai da pasta do jogo
    if (!file.startsWith(GAME_DIR)) return new Response('forbidden', { status: 403 });
    return net.fetch(pathToFileURL(file).toString());
  });
  ipcMain.on('app:quit', () => app.quit());
  createWindow();
});

app.on('window-all-closed', () => app.quit());
