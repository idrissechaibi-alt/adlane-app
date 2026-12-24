// PRONOS DU PC → TÉLÉPHONE. Lance server/pronos.mjs (Claude + calcul), puis publie ses paris dans data/server/pronos/<jour>.json
// au format de l'app : le téléphone les affiche (src/core/pcPicks.ts), il n'en fabrique plus. Alerte Telegram à chaque
// nouveau pari réel, et bilan à 23h30. Aucun pari n'est jamais posé.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { ChildProcess, spawn } from 'node:child_process';
import { sendTelegramMessage } from '../src/core/telegram';
import { SERVER_PICKS_DIR } from '../src/core/pcPicks';
import { repoPut } from './github';
import { log } from './log';
import { PariPc, texteBilan, versApp } from './pronosFormat';
import { serverRoot } from './paths';

const PARIS = () => path.join(serverRoot(), 'pronos', 'paris');
const ETAT = () => path.join(serverRoot(), 'pronos', 'envois.json');
const jourUTC = (d = 0) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10);
const lireParis = (jour: string): PariPc[] => { try { return JSON.parse(fs.readFileSync(path.join(PARIS(), `${jour}.json`), 'utf8')); } catch { return []; } };
interface Etat { alertes: string[]; bilan?: string }
const lireEtat = (): Etat => { try { return JSON.parse(fs.readFileSync(ETAT(), 'utf8')); } catch { return { alertes: [] }; } };
const ecrireEtat = (e: Etat) => fs.writeFileSync(ETAT(), JSON.stringify({ ...e, alertes: e.alertes.slice(-500) }));

const publies = new Map<string, string>();
export async function publierPronos(): Promise<void> {
  // Alertes d'abord : le message part même si GitHub est lent. Réservé avant l'envoi : jamais deux fois le même.
  const etat = lireEtat();
  for (const b of [...lireParis(jourUTC(-1)), ...lireParis(jourUTC())]) {
    if (!b.reel || b.gagne != null || etat.alertes.includes(b.id) || Date.now() - Date.parse(b.at) > 15 * 60_000) continue;
    etat.alertes.push(b.id);
    ecrireEtat(etat);
    const l = versApp(b).legs[0];
    await sendTelegramMessage(`${b.quand <= 45 ? '⚡' : '⏱️'} ${b.minute}e — ${l.homeTeam} ${l.scoreLabel} ${l.awayTeam}\n\n🎯 Pari : ${l.selection}\nConfiance : ${Math.round(b.prob * 100)}%\n${b.raison}`).catch(() => false);
  }
  // 5 jours : un résultat arrivé en retard atteint aussi le téléphone.
  for (const jour of [-5, -4, -3, -2, -1, 0].map(jourUTC)) {
    const paris = lireParis(jour);
    if (!paris.length) continue;
    const texte = JSON.stringify(paris.map(versApp));
    if (publies.get(jour) === texte) continue;
    if (await repoPut(`${SERVER_PICKS_DIR}/${jour}.json`, texte, `[serveur PC] Pronos ${jour}`).catch(() => false)) publies.set(jour, texte);
    else log(`Pronos du ${jour} non publiés, nouvel essai dans 30 s.`);
  }
}

export async function bilanDuSoir(): Promise<void> {
  const d = new Date();
  if (d.getHours() * 60 + d.getMinutes() < 23 * 60 + 30) return;
  const jour = jourUTC(), etat = lireEtat();
  if (etat.bilan === jour) return;
  if (await sendTelegramMessage(texteBilan(lireParis(jour), jour))) ecrireEtat({ ...lireEtat(), bilan: jour });
}

const enfants = new Map<string, ChildProcess>();
/** Garde un programme en marche ; il s'arrête tout seul si le serveur disparaît (canal IPC coupé). */
function garder(nom: string, fichier: string, args: string[], journal: string): void {
  if (enfants.has(nom)) return;
  const sortie = fs.openSync(path.join(serverRoot(), 'logs', journal), 'a');
  const p = spawn(process.execPath, [path.join(__dirname, '..', fichier), ...args], { stdio: ['ignore', sortie, sortie, 'ipc'], windowsHide: true });
  fs.closeSync(sortie);
  enfants.set(nom, p);
  const fini = (quoi: string) => { if (enfants.get(nom) === p) { enfants.delete(nom); log(`${nom} : arrêt (${quoi}), relance dans une minute.`); } };
  p.on('error', (e) => fini(e.message));
  p.on('exit', (code) => fini(`code ${code}`));
  log(`${nom} : lancé.`);
}
export function garderPronos(): void {
  garder('Pronos de Claude', 'pronos.mjs', ['--direct'], 'pronos.log');
  garder('Tableau des matchs', 'tableau.mjs', [], 'tableau.log'); // une ligne toutes les 30 s par match
  garder('Agent des cotes', 'cotes-agent.mjs', [], 'cotes-agent.log'); // autonome, sans Claude
}
