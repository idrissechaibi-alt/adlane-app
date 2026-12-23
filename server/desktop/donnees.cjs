// Données de l'app desktop : dernière sauvegarde complète du téléphone (data/full-backup, dépôt public, lecture seule).
const fs = require('node:fs');
const path = require('node:path');
const { execFile } = require('node:child_process');

const git = (cwd, ...a) => new Promise((ok, ko) => execFile('git', a, { cwd, windowsHide: true, maxBuffer: 1 << 26, timeout: 300_000 }, (e, out, err) => (e ? ko(new Error((err || e.message).slice(-300))) : ok(out.trim()))));
const lire = (f) => { try { return fs.readFileSync(f, 'utf8'); } catch { return null; } };
/** Même règle de nom que src/core/kvStore.ts. */
const nomKv = (cle) => encodeURIComponent(cle).replace(/_/g, '%5F').replace(/%/g, '_');
const ecrire = (f, t) => {
  if (lire(f) === t) return false;
  fs.mkdirSync(path.dirname(f), { recursive: true });
  fs.writeFileSync(f + '.nouveau', t);
  fs.renameSync(f + '.nouveau', f);
  return true;
};

async function depot(base) {
  const d = path.join(base, 'depot');
  if (!fs.existsSync(path.join(d, '.git', 'info', 'sparse-checkout'))) {
    fs.rmSync(d, { recursive: true, force: true });
    await git(base, 'clone', '-q', '--depth', '1', '--filter=blob:none', '--no-checkout', 'https://github.com/idrissechaibi-alt/adlane-app', 'depot');
    await git(d, 'config', 'core.autocrlf', 'false');
    await git(d, 'sparse-checkout', 'set', '--no-cone', '/data/full-backup/', '!/data/full-backup/files/inplay-proposals.json.part*');
  }
  // App fermée en pleine relecture : le verrou laissé par git bloquerait toutes les suivantes.
  for (const v of ['index.lock', 'shallow.lock']) {
    const f = path.join(d, '.git', v);
    if (fs.existsSync(f) && Date.now() - fs.statSync(f).mtimeMs > 6 * 60_000) fs.rmSync(f, { force: true });
  }
  await git(d, 'fetch', '-q', '--depth', '1', 'origin', 'main');
  await git(d, 'checkout', '-q', '--force', '--detach', 'FETCH_HEAD');
  return path.join(d, 'data', 'full-backup');
}

/** Morceaux → fichiers de l'app. Un fichier coupé (envoi en cours sur le téléphone) est laissé dans sa version précédente. */
function assembler(src, donnees, serveur) {
  const app = path.join(donnees, 'app-adlane'), manifeste = JSON.parse(lire(path.join(src, 'manifest.json')));
  let changes = 0, paris = false;
  const refuses = [], repares = [];
  for (const [nom, n] of Object.entries(manifeste.parts)) {
    if (nom === 'files/inplay-proposals.json') continue;
    const bouts = Array.from({ length: n }, (_, i) => lire(path.join(src, `${nom}.part${i + 1}.txt`)));
    const texte = bouts.includes(null) ? null : bouts.join('');
    try {
      if (texte == null) throw 0;
      if (nom.endsWith('.json') || (nom.startsWith('storage/') && /^\s*[[{]/.test(texte))) JSON.parse(texte);
    } catch { refuses.push(nom); continue; }
    const cible = nom.startsWith('files/') ? path.join(app, 'learning', path.basename(nom)) : path.join(app, 'kv', nomKv(nom.slice(8).replace(/^_/, '@')));
    // Comparé à la dernière version REÇUE : ce que l'app ajoute ici (paris du PC, déjà affichés) n'est pas écrasé pour rien.
    if (!ecrire(path.join(donnees, 'recu', nom), texte)) {
      // Courbes, compteurs, leçons : toujours ceux du téléphone, même si un calcul local les a touchés.
      if (nom.startsWith('files/') && !nom.startsWith('files/inplay-proposals-') && ecrire(cible, texte)) repares.push(path.basename(nom));
      continue;
    }
    ecrire(cible, texte);
    changes++;
    if (nom.startsWith('files/inplay-proposals-')) paris = true;
  }
  // Jours que le téléphone n'a pas encore renvoyés au nouveau format : pris dans l'ancienne copie gardée sur le PC.
  const ancien = lire(path.join(serveur, 'data', 'copie-telephone', 'files', 'inplay-proposals.json'));
  if (ancien) {
    const jours = Object.groupBy(JSON.parse(ancien), (p) => (/^\d{4}-\d\d-\d\d/.test(p.createdAt ?? '') ? p.createdAt.slice(0, 10) : 'sans-date'));
    for (const [j, l] of Object.entries(jours)) {
      const f = path.join(app, 'learning', `inplay-proposals-${j}.json`);
      if (!fs.existsSync(f)) { ecrire(f, JSON.stringify(l)); changes++; paris = true; }
    }
  }
  if (paris) {
    ecrire(path.join(app, 'learning', 'inplay-proposals-version.txt'), `pc-${Date.now()}`); // l'app relit ses fichiers
    fs.rmSync(path.join(app, 'kv', nomKv('@pc_picks_seen')), { force: true }); // et refusionne les paris du PC
  }
  return { nouveau: changes > 0, changes, refuses, repares, du: manifeste.updatedAt };
}

/** Réglages (sources, IA) : ceux que le téléphone a déjà donnés au serveur du PC. Sauvegarde GitHub coupée. */
function reglages(donnees, serveur) {
  const de = path.join(serveur, 'data', 'app-adlane', 'kv'), vers = path.join(donnees, 'app-adlane', 'kv');
  for (const cle of ['@multi_api_manager_config', '@api_quota_config', '@omniroute_config', '@telegram_config', '@team_registry']) {
    const t = lire(path.join(de, nomKv(cle)));
    if (t != null && !fs.existsSync(path.join(vers, nomKv(cle)))) ecrire(path.join(vers, nomKv(cle)), t);
  }
  const g = JSON.parse(lire(path.join(de, nomKv('@github_data_sync_config'))) ?? '{}');
  delete g.localDataDirectory;
  delete g.token;
  ecrire(path.join(vers, nomKv('@github_data_sync_config')), JSON.stringify({ ...g, enabled: false }));
}

async function rapatrier(serveur, base) {
  const donnees = path.join(base, 'donnees');
  reglages(donnees, serveur);
  return assembler(await depot(base), donnees, serveur);
}
module.exports = { rapatrier, assembler, nomKv };

if (require.main === module) {
  // Lancé par main.cjs (réponse par message), ou à la main (réponse affichée).
  const s = process.argv[2] ?? path.join(require('node:os').homedir(), 'adlane-server');
  const dire = (r) => (process.send ? process.send(r, () => process.exit(0)) : console.log(r));
  rapatrier(s, process.argv[3] ?? path.join(s, 'bureau')).then(dire, (e) => dire({ erreur: e.message }));
}
