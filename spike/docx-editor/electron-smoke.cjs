const { app, BrowserWindow, protocol, net } = require('electron');
const path = require('node:path');
const { pathToFileURL } = require('node:url');

const DIST = path.join(__dirname, 'dist');
const SCHEME = 'ink-docx';

protocol.registerSchemesAsPrivileged([{
  scheme: SCHEME,
  privileges: { standard: true, secure: true, supportFetchAPI: true, corsEnabled: true, stream: true },
}]);

app.commandLine.appendSwitch('no-sandbox');
app.whenReady().then(async () => {
  protocol.handle(SCHEME, (request) => {
    const url = new URL(request.url);
    let rel = decodeURIComponent(url.pathname).replace(/^\/+/, '') || 'index.html';
    const target = path.resolve(DIST, rel);
    if (target !== DIST && !target.startsWith(DIST + path.sep)) {
      return new Response('Forbidden', { status: 403 });
    }
    return net.fetch(pathToFileURL(target).href);
  });

  const win = new BrowserWindow({
    width: 1280,
    height: 900,
    show: false,
    webPreferences: {
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: true,
      webSecurity: true,
      allowRunningInsecureContent: false,
      webviewTag: false,
    },
  });
  const external = [];
  win.webContents.session.webRequest.onBeforeRequest((details, cb) => {
    if (!details.url.startsWith(`${SCHEME}://app/`)) external.push(details.url);
    cb({});
  });
  await win.loadURL(`${SCHEME}://app/index.html`);
  for (let i = 0; i < 120; i++) {
    const status = await win.webContents.executeJavaScript('window.__docxSpike && window.__docxSpike.status()');
    if (status === 'ready') break;
    await new Promise((r) => setTimeout(r, 250));
  }
  await new Promise((r) => setTimeout(r, 1000));
  const result = await win.webContents.executeJavaScript(`(() => ({
    status: window.__docxSpike.status(),
    error: window.__docxSpike.error(),
    body: document.body.innerText.includes('这是第一段中文正文'),
    pages: document.querySelectorAll('[data-page-index]').length,
    contentEditable: document.querySelectorAll('[contenteditable="true"]').length,
    chrome: navigator.userAgent.match(/Chrome\\/([0-9.]+)/)?.[1] || null,
    fonts: Array.from(document.fonts).filter(f => f.status === 'loaded').map(f => f.family).slice(0, 20),
  }))()`);
  result.externalRequests = external;
  const bytes = await win.webContents.executeJavaScript('window.__docxSpike.save()');
  result.savedBytes = bytes ? bytes.length : null;
  console.log(JSON.stringify(result, null, 2));
  app.quit();
});
