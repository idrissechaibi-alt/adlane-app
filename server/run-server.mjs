// Boucle du serveur adlane (tâche planifiée « adlane-serveur ») : met le code à jour, reconstruit, lance le serveur, et
// recommence quand il s'arrête. Chaque étape de mise à jour a une durée limite : le 27/12, l'ancienne boucle PowerShell
// est restée bloquée sur la mise à jour et le serveur est resté arrêté plus d'une heure.
//   node run-server.mjs --test   vérifie qu'une étape bloquée est bien abandonnée
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';

const REPO = path.dirname(import.meta.dirname), LOGS = path.join(os.homedir(), 'adlane-server', 'logs');
fs.mkdirSync(LOGS, { recursive: true });
const journal = (nom) => fs.openSync(path.join(LOGS, nom), 'a');
const note = (t) => fs.appendFileSync(path.join(LOGS, 'lanceur.log'), `${new Date().toISOString()} ${t}\n`);

/** Lance un programme et attend sa fin, au plus `minutes` : passé ce délai il est tué (avec ses enfants) et on continue. */
function etape(nom, cmd, args, { minutes = 0, sortie = 'lanceur.log', erreurs = sortie, cwd = REPO } = {}) {
  return new Promise((ok) => {
    const out = journal(sortie), err = erreurs === sortie ? out : journal(erreurs);
    const p = spawn(cmd, args, { cwd, stdio: ['ignore', out, err], windowsHide: true, env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' } });
    fs.closeSync(out);
    if (err !== out) fs.closeSync(err);
    const fin = (code) => { clearTimeout(minuteur); ok(code); };
    const minuteur = minutes ? setTimeout(() => {
      note(`${nom} : bloqué plus de ${minutes} min, abandonné.`);
      spawnSync('taskkill', ['/pid', String(p.pid), '/t', '/f'], { windowsHide: true, timeout: 30_000 });
      p.unref();
      fin('bloqué');
    }, minutes * 60_000) : undefined;
    p.on('exit', fin);
    p.on('error', (e) => { note(`${nom} : ${e.message}`); fin('erreur'); });
  });
}

if (process.argv.includes('--test')) {
  const debut = Date.now(), code = await etape('essai', process.execPath, ['-e', 'setTimeout(() => {}, 60000)'], { minutes: 0.03 });
  if (code !== 'bloqué' || Date.now() - debut > 20_000) throw new Error(`étape bloquée non abandonnée (${code})`);
  console.log('run-server : test ok');
} else {
  // Une seule boucle à la fois (ouverture de session + relance manuelle) : un port local sert de verrou.
  net.createServer().once('error', () => process.exit(0)).listen(4180, '127.0.0.1', async () => {
    try { os.setPriority(os.constants.priority.PRIORITY_ABOVE_NORMAL); } catch { /* priorité inchangée */ }
    const serveur = path.join(REPO, 'server'), npm = path.join(path.dirname(process.execPath), 'node_modules', 'npm', 'bin', 'npm-cli.js');
    for (;;) {
      note('Mise à jour du code');
      if ((await etape('git fetch', 'git', ['fetch', '--depth', '1', 'origin', 'main'], { minutes: 3 })) === 0)
        await etape('git reset', 'git', ['reset', '--hard', 'origin/main'], { minutes: 3 });
      await etape('npm install', process.execPath, [npm, 'install', '--no-audit', '--no-fund', '--silent'], { minutes: 10, cwd: serveur });
      await etape('construction', process.execPath, ['build.mjs'], { minutes: 5, cwd: serveur });
      note('Démarrage du serveur');
      const code = await etape('serveur', process.execPath, ['--no-warnings', path.join(serveur, 'dist', 'server.js')], { sortie: 'node-sortie.log', erreurs: 'node-erreurs.log' });
      note(`Serveur arrêté (code ${code}), relance dans 15 s`);
      await new Promise((ok) => setTimeout(ok, 15_000));
    }
  });
}
