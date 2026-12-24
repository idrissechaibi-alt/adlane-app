// RADAR → PRONOS : lit le fichier que l'app Radar Cotes écrit sur ce PC (matchs en cours : totaux de buts match et 1re mi-temps, pics de
// cotes, pression des 5 dernières minutes, schéma confirmé). Lecture seule ; Radar fermé ou fichier trop vieux : les pronos font sans.
//   node radar.mjs --test
//   node radar.mjs          montre ce que le Radar donne maintenant
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { memeNom, sansMarge } from './cotes-agent.mjs';

const MIN = 60_000, FICHIER = path.join(process.env.APPDATA || path.join(os.homedir(), 'AppData', 'Roaming'), 'Radar Cotes', 'direct.json');
export function lireRadar(f = FICHIER, t = Date.now()) { try { const j = JSON.parse(fs.readFileSync(f, 'utf8')); return t - j.at < MIN ? j.matchs : []; } catch { return []; } }
/** Le même match chez le Radar : deux équipes, même score, même moment, un seul candidat ; sinon null. */
export function trouverRadar(R, m, s, t = Date.now()) { const l = R.filter((r) => t - r.at < 2 * MIN && r.score[0] === s.home && r.score[1] === s.away && Math.abs(r.sec / 60 - s.minute) <= 8 && memeNom(m.home, r.dom) && memeNom(m.away, r.ext)); return l.length === 1 ? l[0] : null; }
/** Complète les cotes de l'agent : totaux du match qu'il n'a pas, et totaux de la 1re mi-temps (« mt> »). Ne remplace jamais une cote déjà lue. */
export function completerCotes(c, r) {
  const q = {}; for (const [k, o] of Object.entries(r?.cotes ?? {})) { const [m, p, l] = k.split('|'), u = r.cotes[`${m}|U|${l}`]; if (p !== 'O' || !u || !/\.5$/.test(l)) continue; const x = sansMarge([o, u]); if (x && x[0] > 0.03 && x[0] < 0.97) q[`${m === 'M' ? 'buts' : 'mt'}>${l}`] = { p: +x[0].toFixed(4), n: 1, c: [o, u] }; }
  return Object.keys(q).length && !c?.decale ? { ...c, q: { ...q, ...c?.q } } : c;
}
const PARI = { 1: 'victoire domicile', X: 'nul', 2: 'victoire extérieur', '1X': 'domicile ou nul', 12: 'pas de nul', X2: 'extérieur ou nul', Y: 'les deux marquent', N: 'les deux ne marquent pas' };
const nom = (k) => { const [m, p, l] = k.split('|'), eq = p[1] === '1' ? ' domicile' : p[1] === '2' ? ' extérieur' : ''; return `${PARI[p] ?? (p[0] === 'H' ? `handicap${eq} ${l}` : `${p[0] === 'O' ? 'plus' : 'moins'} de ${l} but(s)${eq}`)}${m === '1' ? ' (1re mi-temps)' : m === '2' ? ' (2e mi-temps)' : ''}`; };
/** Ce que Claude lit, réel comme fictif : 3 mouvements au plus (totaux de buts d'abord), la pression, et un schéma seulement s'il est confirmé. */
export function raconterRadar(r, t = Date.now()) {
  if (!r) return []; const total = (s) => /^[M1]\|[OU]\|/.test(s.k), L = [], vus = new Set();
  const pics = [...r.signaux].sort((a, b) => total(b) - total(a) || Math.abs(b.var ?? 0) - Math.abs(a.var ?? 0)).filter((s) => !vus.has(s.k) && vus.add(s.k)).slice(0, 3);
  if (pics.length) L.push(`Mouvements de cotes (10 dernières min) : ${pics.map((s) => `${nom(s.k)} ${s.avant ? `${s.avant.toFixed(2)} → ${s.apres.toFixed(2)}` : 'suspendu'} il y a ${Math.max(0, Math.round((t - s.at) / MIN))} min`).join(' ; ')}.`);
  const e = r.elan; if (e?.son) L.push(`Pression sur ${e.min} min (domicile-extérieur) : ${[['son', 'cadrés'], ['soff', 'non cadrés'], ['danger', 'attaques dangereuses'], ['corners', 'corners']].filter(([k]) => e[k]).map(([k, n]) => `${n} ${e[k].join('-')}`).join(', ')}.`);
  if (r.schema) L.push(`Schéma de cotes confirmé sur ${r.schema.n} matchs : but dans les 10 min ${Math.round(100 * r.schema.but)} % au lieu de ${Math.round(100 * r.schema.normal)} % d'habitude.`);
  return L;
}

function test() {
  const t = 1e12, r = { dom: 'Atlético Madrid', ext: 'Sevilla', sec: 1800, score: [1, 0], at: t, cotes: { 'M|O|2.5': 1.9, 'M|U|2.5': 1.9, '1|O|1.5': 3, '1|U|1.5': 1.35, 'M|O|3': 2 }, elan: { min: 5, son: [2, 0], danger: [9, 2] }, schema: { but: 0.45, normal: 0.21, n: 62 }, signaux: [{ type: 'anomalie', k: 'M|1|', at: t, avant: 2, apres: 1.5, var: -25 }, { type: 'anomalie', k: '1|O|1.5', at: t - 3 * MIN, avant: 3.4, apres: 3, var: -11.8 }, { type: 'blocage', k: 'M|Y|', at: t }] };
  const m = { home: 'Atletico Madrid', away: 'Sevilla' }; assert.equal(trouverRadar([r], m, { home: 1, away: 0, minute: 31 }, t), r); assert.equal(trouverRadar([r], m, { home: 0, away: 0, minute: 31 }, t), null); assert.equal(trouverRadar([r, r], m, { home: 1, away: 0, minute: 31 }, t), null); assert.equal(trouverRadar([r], m, { home: 1, away: 0, minute: 31 }, t + 3 * MIN), null);
  const c = completerCotes({ q: { 'buts>2.5': { p: 0.6 } }, h: 1 }, r); assert.equal(c.q['buts>2.5'].p, 0.6); assert(Math.abs(c.q['mt>1.5'].p - 0.3103) < 1e-3); assert.equal(c.h, 1); assert.equal(c.q['buts>3'], undefined); assert.equal(completerCotes(null, r).q['buts>2.5'].p, 0.5); assert.equal(completerCotes(null, null), null); assert.deepEqual(completerCotes({ decale: true }, r), { decale: true });
  const l = raconterRadar(r, t); assert.equal(l.length, 3); assert(l[0].startsWith('Mouvements de cotes (10 dernières min) : plus de 1.5 but(s) (1re mi-temps) 3.40 → 3.00 il y a 3 min')); assert(l[0].includes('les deux marquent suspendu')); assert(l[2].includes('45 % au lieu de 21 %')); assert.deepEqual(raconterRadar(null), []); assert(!/undefined|NaN/.test(l.join()));
  assert.deepEqual(lireRadar('/rien'), []);
  console.log('radar : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'radar.mjs') { if (process.argv[2] === '--test') test(); else for (const r of lireRadar(process.argv[2])) console.log(`${r.dom} - ${r.ext} ${r.score.join('-')} ${Math.floor(r.sec / 60)}e\n  ${Object.entries(completerCotes(null, r)?.q ?? {}).map(([k, x]) => `${k} ${Math.round(100 * x.p)}%`).join(', ')}\n  ${raconterRadar(r).join('\n  ')}`); }
