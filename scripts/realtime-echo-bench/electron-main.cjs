// Minimal Electron window for the echo bench. Development only; the packaged app has its own main process.
const { app, BrowserWindow, session, systemPreferences } = require('electron');

const url = process.env.ECHO_BENCH_URL;
const fake = process.env.ECHO_BENCH_FAKE === '1';
app.setPath('userData', process.env.ECHO_BENCH_PROFILE);
app.on('window-all-closed', () => app.quit());
app.whenReady().then(async () => {
  const allowed = (permission, origin) => ['media', 'screen-wake-lock'].includes(permission) && new URL(origin).origin === new URL(url).origin;
  session.defaultSession.setPermissionRequestHandler(async (wc, permission, callback) => {
    let granted = allowed(permission, wc.getURL());
    if (granted && permission === 'media' && !fake) {
      granted = await systemPreferences.askForMediaAccess('microphone');
      console.log(`[echo-bench] microphone permission: ${granted ? 'granted' : 'denied'}`);
    }
    callback(granted);
  });
  session.defaultSession.setPermissionCheckHandler((_wc, permission, origin) => Boolean(origin) && allowed(permission, origin));
  const window = new BrowserWindow({ width: 1000, height: 760, show: !fake, title: '回声测试', webPreferences: { sandbox: true, backgroundThrottling: false } });
  await window.loadURL(url);
}).catch((error) => { console.error('[echo-bench] electron failed:', error); app.exit(1); });
