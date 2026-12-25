// MATCHS D'AVANT NOS RELEVÉS (PC) : résultats, tirs cadrés et cartons du 1er janvier au 18 octobre 2026 (ESPN, une demande par jour).
// Ils donnent la forme de chaque équipe dès le premier match suivi. Mesuré le 25/12 sur 3 850 matchs jamais vus : buts z 3,6 ; cartons z 3,3.
//   node passe.mjs --telecharger   écrit <adlane-server>/passe.jsonl (une seule fois, 30 s)
//   node passe.mjs --test
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const FICHIER = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'passe.jsonl');
const DU = '2026-01-01', AU = '2026-10-18'; // nos relevés commencent le 19/10 : aucun match compté deux fois
const FEMMES = /women|\bw\b|liga f|nwsl|femin|frauen|femen|damall|wsl/i;
const VIDES = /^(fc|cf|sc|ac|afc|as|ssc|ss|us|cd|ud|sd|rcd|fk|nk|sk|bk|if|ff|sv|vfb|vfl|tsv|tsg|club|cp|de|ca|calcio|women)$/;
const cles = new Map();
/** Même clé pour une équipe écrite autrement selon la source (« AFC Bournemouth », « Bournemouth ») ; les féminines restent à part. */
export function cleEquipe(nom, ligue = '') {
  const k = `${nom}|${ligue}`; if (cles.has(k)) return cles.get(k);
  const mots = nom.replace(/\((w|women)\)/gi, ' ').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().replace(/\butd\b/g, 'united').split(/[^a-z0-9]+/).filter((w) => w && !VIDES.test(w));
  const r = (mots.join('') || nom.toLowerCase()) + (FEMMES.test(`${nom} ${ligue}`.replace(/-/g, ' ')) ? '|w' : ''); cles.set(k, r); return r;
}
export const vide = () => ({ n: 0, bp: 0, bc: 0, nc: 0, c: 0, nj: 0, j: 0, nt: 0, tp: 0, tc: 0 });
/** Ajoute un match au total de ses deux équipes : buts, corners et cartons du match, tirs cadrés de chacune. */
export function ajouter(h, a, { b, corners, cartons, tc, day }) {
  h.n++; h.bp += b[0]; h.bc += b[1]; a.n++; a.bp += b[1]; a.bc += b[0]; h.d = a.d = day;
  for (const o of [h, a]) { if (corners > 0) { o.nc++; o.c += corners; } if (cartons != null) { o.nj++; o.j += cartons; } }
  if (tc && tc[0] + tc[1] > 0) { h.nt++; h.tp += tc[0]; h.tc += tc[1]; a.nt++; a.tp += tc[1]; a.tc += tc[0]; }
}
export function cumuler(l) {
  const T = new Map(), get = (k) => { if (!T.has(k)) T.set(k, vide()); return T.get(k); };
  for (const m of l) ajouter(get(cleEquipe(m.h, m.l)), get(cleEquipe(m.a, m.l)), m);
  return T;
}
let base = null;
/** Totaux de chaque équipe au 18/10 ; vide si le fichier n'existe pas (l'app marche alors comme avant). */
export function basePasse() {
  if (!base) { let l = []; try { l = fs.readFileSync(FICHIER, 'utf8').split('\n').filter(Boolean).map((x) => JSON.parse(x)); } catch { /* pas encore téléchargé */ } base = cumuler(l); }
  return base;
}
/** Un match d'ESPN, ou null s'il n'est pas allé au bout du temps réglementaire (prolongation : le score ne se compare pas). */
export function lireMatch(e, day) {
  const c = e.competitions?.[0]; if (c?.status?.type?.name !== 'STATUS_FULL_TIME') return null;
  const [h, a] = ['home', 'away'].map((s) => c.competitors.find((x) => x.homeAway === s)); if (!h || !a) return null;
  const v = (n) => { const r = [h, a].map((x) => x.statistics?.find((y) => y.name === n)?.displayValue); return r.every((x) => x != null) ? r.map(Number) : null; };
  const D = c.details ?? [], corners = v('wonCorners'), b = [Number(h.score), Number(a.score)]; if (!b.every(Number.isFinite)) return null;
  return { day, l: e.season?.slug ?? '', h: h.team.displayName, a: a.team.displayName, b, corners: corners ? corners[0] + corners[1] : 0, tc: v('shotsOnTarget'), cartons: D.length && v('totalShots') ? D.filter((d) => d.yellowCard).length + D.filter((d) => d.redCard).length : null };
}
async function telecharger() {
  const jours = []; for (let t = Date.parse(DU); t <= Date.parse(AU); t += 86_400_000) jours.push(new Date(t).toISOString().slice(0, 10));
  const out = []; let i = 0;
  await Promise.all(Array.from({ length: 4 }, async () => {
    while (i < jours.length) {
      const day = jours[i++], r = await fetch(`https://site.api.espn.com/apis/site/v2/sports/soccer/all/scoreboard?dates=${day.replaceAll('-', '')}&limit=1000`, { signal: AbortSignal.timeout(25_000) });
      if (!r.ok) throw new Error(`ESPN ${r.status} le ${day}`); // rien n'est écrit : jamais un passé incomplet
      for (const e of (await r.json()).events ?? []) { const m = lireMatch(e, day); if (m) out.push(m); }
    }
  }));
  out.sort((x, y) => x.day.localeCompare(y.day)); fs.writeFileSync(`${FICHIER}.tmp`, out.map((m) => `${JSON.stringify(m)}\n`).join('')); fs.renameSync(`${FICHIER}.tmp`, FICHIER);
  console.log(`${out.length} matchs, ${out.filter((m) => m.tc).length} avec statistiques, ${cumuler(out).size} équipes`);
}
function tester() {
  assert.equal(cleEquipe('AFC Bournemouth'), cleEquipe('Bournemouth')); assert.equal(cleEquipe('Atlético Madrid'), cleEquipe('Atletico Madrid')); assert.equal(cleEquipe('Al-Nasr SC'), 'alnasr');
  assert.notEqual(cleEquipe('Arsenal', '2026-27-english-womens-super-league'), cleEquipe('Arsenal', 'Premier League')); assert.equal(cleEquipe('Arsenal (W)', 'WSL'), cleEquipe('Arsenal', 'FA Women'));
  const eq = (homeAway, nom, score, st) => ({ homeAway, score, team: { displayName: nom, id: nom }, statistics: Object.entries(st).map(([name, v]) => ({ name, displayValue: String(v) })) }), st = { wonCorners: 4, shotsOnTarget: 5, totalShots: 9 };
  const e = (name) => ({ season: { slug: 'x' }, competitions: [{ status: { type: { name } }, details: [{ yellowCard: true }, { redCard: true }, {}], competitors: [eq('away', 'B', '1', { ...st, shotsOnTarget: 2 }), eq('home', 'A', '3', st)] }] });
  const m = lireMatch(e('STATUS_FULL_TIME'), '2026-01-01'); assert.deepEqual([m.h, m.b, m.corners, m.tc, m.cartons], ['A', [3, 1], 8, [5, 2], 2]); assert.equal(lireMatch(e('STATUS_FINAL_AET'), 'x'), null);
  const T = cumuler([m, { ...m, tc: null, corners: 0, cartons: null }]), a = T.get(cleEquipe('B', 'x')); assert.deepEqual([a.n, a.bp, a.bc, a.nt, a.tp, a.tc, a.nc, a.nj], [2, 2, 6, 1, 2, 5, 1, 1]);
  console.log('passe : tests bons');
}
if (process.argv[1] && fileURLToPath(import.meta.url) === path.resolve(process.argv[1])) { if (process.argv[2] === '--test') tester(); else if (process.argv[2] === '--telecharger') await telecharger(); }
