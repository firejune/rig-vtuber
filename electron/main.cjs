const { app, BrowserWindow, ipcMain, net, protocol, session, systemPreferences } = require('electron');
const { existsSync, mkdirSync, writeFileSync } = require('node:fs');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const dist = path.join(__dirname, '..', 'dist');
const smokeArg = process.argv.find((a) => a.startsWith('--smoke='));
const smokeOut = smokeArg ? path.resolve(smokeArg.slice('--smoke='.length)) : null;

// The smoke run opens Chromium's synthetic camera, so the tracker path runs without a device or a prompt.
if (smokeOut) {
  app.commandLine.appendSwitch('use-fake-device-for-media-stream');
  app.commandLine.appendSwitch('use-fake-ui-for-media-stream');
}

// A real origin (not file://) so fetch, WASM streaming and the camera all behave as on the web.
protocol.registerSchemesAsPrivileged([
  { scheme: 'app', privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true } },
]);

app.whenReady().then(() => {
  protocol.handle('app', (request) => {
    const pathname = decodeURIComponent(new URL(request.url).pathname);
    const file = path.normalize(path.join(dist, pathname === '/' ? 'index.html' : pathname));
    if (file !== dist && !file.startsWith(dist + path.sep)) return new Response('forbidden', { status: 403 });
    // An optional file the page probes for (the model's presets.json) is a plain 404, not a network error.
    if (!existsSync(file)) return new Response('not found', { status: 404 });
    return net.fetch(pathToFileURL(file).toString());
  });

  // The only permission the page needs is the camera.
  session.defaultSession.setPermissionRequestHandler((_wc, permission, done) => done(permission === 'media'));
  if (process.platform === 'darwin' && !smokeOut) {
    systemPreferences.askForMediaAccess('camera').catch(() => {});
  }

  const win = new BrowserWindow({
    width: 1180,
    height: 980,
    // Transparent from creation: the page paints its own background unless the user picks a transparent stage.
    transparent: true,
    // Keeps the macOS window buttons over the page's own drag strip.
    titleBarStyle: 'hiddenInset',
    backgroundColor: '#00000000',
    show: !smokeOut,
    webPreferences: { preload: path.join(__dirname, 'preload.cjs'), contextIsolation: true },
  });
  win.loadURL(`app://rig/index.html${process.argv.includes('--cpu') ? '?delegate=cpu' : ''}`);

  ipcMain.on('rig-vtuber:on-top', (_event, on) => win.setAlwaysOnTop(Boolean(on), 'floating'));
  ipcMain.on('rig-vtuber:shadow', (_event, on) => win.setHasShadow(Boolean(on)));

  if (smokeOut) {
    // Smoke run: wait for the page's ready signal, save one frame, report, quit.
    const timeout = setTimeout(() => {
      console.error('smoke: no ready signal within 30 s');
      app.exit(1);
    }, 30_000);
    win.webContents.on('console-message', (event) => console.log(`[page] ${event.message}`));
    ipcMain.once('rig-vtuber:ready', async (_event, info) => {
      clearTimeout(timeout);
      console.log(`smoke: ready ${JSON.stringify(info)}`);
      if (info && info.error) return app.exit(1);
      await new Promise((resolve) => setTimeout(resolve, 800));
      // --expr='{"blinkLeft":1}' holds expressions on the rig for the saved frame instead of opening the camera.
      // --output=green or --output=transparent switches to broadcast mode with that background for the saved frame.
      const outputArg = process.argv.find((a) => a.startsWith('--output='));
      if (outputArg) {
        await win.webContents.executeJavaScript(`window.rigVtuberOutput.set(${JSON.stringify(outputArg.slice(9))}, true)`);
        await new Promise((resolve) => setTimeout(resolve, 600));
        const image = await win.webContents.capturePage();
        writeFileSync(smokeOut, image.toPNG());
        const corner = image.toBitmap().subarray(0, 4);
        console.log(`smoke: output ${outputArg.slice(9)} corner pixel BGRA ${Array.from(corner).join(',')}`);
        return app.exit(0);
      }
      // --wizard opens the camera and the calibration wizard for the saved frame.
      if (process.argv.includes('--wizard')) {
        const state = await win.webContents.executeJavaScript(`(async () => {
          document.getElementById('camera').click();
          const el = document.getElementById('status');
          for (let i = 0; i < 100 && el.textContent !== '카메라로 움직이는 중' && el.textContent !== '얼굴을 찾는 중'; i++) await new Promise((r) => setTimeout(r, 100));
          document.getElementById('wizard-open').click();
          await new Promise((r) => setTimeout(r, 300));
          return { open: document.getElementById('wizard').classList.contains('open'), step: document.getElementById('wizard-step').textContent, prompt: document.getElementById('wizard-prompt').textContent, presets: document.getElementById('preset-scores').children.length / 2, active: document.getElementById('preset-active').textContent };
        })()`);
        console.log(`smoke: wizard ${JSON.stringify(state)}`);
        writeFileSync(smokeOut, (await win.webContents.capturePage()).toPNG());
        return app.exit(state.open ? 0 : 1);
      }
      const exprArg = process.argv.find((a) => a.startsWith('--expr='));
      if (exprArg) {
        await win.webContents.executeJavaScript(`window.rigVtuberDebug.setExpressions(${exprArg.slice(7)})`);
        await new Promise((resolve) => setTimeout(resolve, 600));
        writeFileSync(smokeOut, (await win.webContents.capturePage()).toPNG());
        console.log(`smoke: wrote ${smokeOut}`);
        return app.exit(0);
      }
      const status = await win.webContents.executeJavaScript(`(async () => {
        document.getElementById('camera').click();
        const el = document.getElementById('status');
        for (let i = 0; i < 100 && el.textContent === '카메라를 여는 중'; i++) await new Promise((r) => setTimeout(r, 100));
        await new Promise((r) => setTimeout(r, 1500));
        await new Promise((r) => setTimeout(r, 2500));
        return { text: el.textContent, error: el.classList.contains('error'), readout: document.getElementById('readout').textContent.split('\\n').slice(0, 3) };
      })()`);
      console.log(`smoke: camera ${JSON.stringify(status)}`);
      if (status.error) return app.exit(1);
      writeFileSync(smokeOut, (await win.webContents.capturePage()).toPNG());
      console.log(`smoke: wrote ${smokeOut}`);
      app.exit(0);
    });
  }
});

// Diagnostic captures: one camera frame plus what the tracker read from it, kept on this machine only.
ipcMain.handle('rig-vtuber:capture', (_event, label, pngDataUrl, json) => {
  const dir = path.join(__dirname, '..', 'captures');
  mkdirSync(dir, { recursive: true });
  const name = `${String(label).replace(/[^a-z0-9-]/gi, '')}-${Date.now()}`;
  writeFileSync(path.join(dir, `${name}.png`), Buffer.from(String(pngDataUrl).split(',')[1], 'base64'));
  writeFileSync(path.join(dir, `${name}.json`), String(json));
  return path.join(dir, name);
});

app.on('window-all-closed', () => app.quit());
