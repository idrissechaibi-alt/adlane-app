// APP DESKTOP : l'app du téléphone, telle quelle, dans une fenêtre Windows (sans l'onglet Bilan). Ses données viennent de la
// sauvegarde du téléphone (relue toutes les 10 min) et des paris du PC. Elle ne fait que LIRE : rien n'est envoyé sur
// GitHub ni sur Telegram depuis cette fenêtre (voir RESEAU plus bas), le téléphone reste la seule source.
const { app, BrowserWindow, session, shell } = require('electron');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { fork } = require('node:child_process');

/** Relecture des données (80 Mo) dans un programme à part : faite ici, elle figeait la fenêtre 5 à 9 s toutes les 10 min (23/12). */
const rapatrier = (...dossiers) => new Promise((ok, ko) => {
  const p = fork(path.join(__dirname, 'donnees.cjs'), dossiers, { windowsHide: true, stdio: 'ignore' });
  p.on('message', (m) => (m.erreur ? ko(new Error(m.erreur)) : ok(m)));
  p.on('error', ko);
  p.on('exit', (code) => ko(new Error(`relecture arrêtée (code ${code})`))); // sans effet après une réponse
});
/** La fenêtre passe avant les montages vidéo, qui prennent tout le processeur. */
const prioritaire = () => { for (const { pid } of app.getAppMetrics()) try { os.setPriority(pid, os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* priorité inchangée */ } };

const SERVEUR = process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server');
const BASE = path.join(SERVEUR, 'bureau');
fs.mkdirSync(BASE, { recursive: true });
process.env.ADLANE_BUREAU_SERVEUR = SERVEUR;
process.env.ADLANE_SERVER_DIR = BASE;
process.env.ADLANE_DATA_DIR = path.join(BASE, 'donnees');
app.setPath('userData', path.join(BASE, 'fenetre'));
app.setAppUserModelId('adlane.app'); // sa propre icône dans la barre des tâches

// GitHub en lecture seule, pas de Telegram (le PC et le téléphone s'en chargent déjà). FotMob et SofaScore refusent les
// robots sur ce PC : non contactés d'ici non plus, leurs données viennent du téléphone et du serveur.
const RESEAU = ({ method, url }) => {
  const h = new URL(url).hostname;
  if (/(^|\.)(telegram\.org|fotmob\.com|sofascore\.com|sofascore\.app)$/.test(h)) return false;
  return !/(^|\.)github\.com$/.test(h) || ['GET', 'HEAD', 'OPTIONS'].includes(method);
};

if (!app.requestSingleInstanceLock()) app.quit();
else {
  let win;
  app.on('second-instance', () => { if (win?.isMinimized()) win.restore(); win?.focus(); });
  app.on('window-all-closed', () => app.quit());
  app.whenReady().then(async () => {
    session.defaultSession.webRequest.onBeforeRequest({ urls: ['http://*/*', 'https://*/*', 'ws://*/*', 'wss://*/*'] }, (d, cb) => cb({ cancel: !RESEAU(d) }));
    win = new BrowserWindow({
      width: 480, height: 940, minWidth: 360, minHeight: 600, backgroundColor: '#141210', autoHideMenuBar: true, title: 'adlane', icon: path.join(__dirname, 'app.ico'),
      // Page locale uniquement (toute navigation est refusée ci-dessous) : elle lit les fichiers du PC comme l'app lit ceux du téléphone.
      webPreferences: { nodeIntegration: true, contextIsolation: false, webSecurity: false, backgroundThrottling: false },
    });
    win.webContents.setWindowOpenHandler(({ url }) => { if (/^https?:/.test(url)) shell.openExternal(url); return { action: 'deny' }; });
    win.webContents.on('will-navigate', (e) => e.preventDefault());
    const journal = path.join(BASE, 'journal.log');
    fs.writeFileSync(journal, '');
    const noter = (t) => fs.appendFileSync(journal, `${new Date().toISOString()} ${t}\n`);
    win.webContents.on('console-message', (e) => { if (e.level === 'error' || e.level === 'warning') noter(`${e.level} ${e.message.slice(0, 400)}`); });
    const lire = () => rapatrier(SERVEUR, BASE).then((r) => (noter(`données : ${JSON.stringify(r)}`), r)).catch((e) => (noter(`données non relues : ${e.message}`), null));
    // Premier lancement : données d'abord (sinon l'app s'ouvrirait vide). Ensuite : ouverture immédiate, relecture derrière.
    if (!fs.existsSync(path.join(BASE, 'donnees', 'app-adlane', 'learning'))) {
      await win.loadURL('data:text/html;charset=utf-8,' + encodeURIComponent('<body style="background:#141210;color:#A39A8C;font:16px Segoe UI;display:grid;place-items:center;height:95vh">Première ouverture : récupération des données…</body>'));
      await lire();
    }
    await win.loadFile(path.join(__dirname, 'index.html'));
    prioritaire();
    const tour = async () => { const r = await lire(); if (r?.nouveau && !win.isDestroyed()) win.webContents.send('donnees'); };
    void tour();
    setInterval(tour, 10 * 60_000);
  });
}
