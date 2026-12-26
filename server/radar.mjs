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
const LIGNES = { 'M|O': 'buts', '1|O': 'mt', 'M|O1': 'dom', 'M|O2': 'ext' };
/** Complète les cotes de l'agent : totaux du match, de la 1re mi-temps et de chaque équipe, victoire, les deux marquent. Ne remplace jamais une cote déjà lue. */
export function completerCotes(c, r) {
  const q = {}, C = r?.cotes ?? {}, noter = (id, p, c) => { if (p > 0.03 && p < 0.97) q[id] = { p: +p.toFixed(4), n: 1, c }; };
  for (const [k, o] of Object.entries(C)) { const [m, p, l] = k.split('|'), quoi = LIGNES[`${m}|${p}`], u = C[`${m}|${p.replace('O', 'U')}|${l}`], x = quoi && u && /\.5$/.test(l) && sansMarge([o, u]); if (x) noter(`${quoi}>${l}`, x[0], [o, u]); }
  const v = sansMarge(['M|1|', 'M|X|', 'M|2|'].map((k) => C[k] ?? 0)), b = sansMarge([C['M|Y|'] ?? 0, C['M|N|'] ?? 0]);
  if (v) { noter('dom', v[0], [C['M|1|'], C['M|X2|'] ?? null]); noter('nul', v[1], [C['M|X|'], C['M|12|'] ?? null]); noter('ext', v[2], [C['M|2|'], C['M|1X|'] ?? null]); } if (b) noter('btts', b[0], [C['M|Y|'], C['M|N|']]);
  return Object.keys(q).length && !c?.decale ? { ...c, q: { ...q, ...c?.q } } : c;
}
const PARI = { 1: 'victoire domicile', X: 'nul', 2: 'victoire extérieur', '1X': 'domicile ou nul', 12: 'pas de nul', X2: 'extérieur ou nul', Y: 'les deux marquent', N: 'les deux ne marquent pas' };
export const nomCote = (k) => { const [m, p, l] = k.split('|'), eq = p[1] === '1' ? ' domicile' : p[1] === '2' ? ' extérieur' : ''; return `${PARI[p] ?? (p[0] === 'H' ? `handicap${eq} ${l}` : `${p[0] === 'O' ? 'plus' : 'moins'} de ${l} but(s)${eq}`)}${m === '1' ? ' (1re mi-temps)' : m === '2' ? ' (2e mi-temps)' : ''}`; };
/** Ce que Claude lit, réel comme fictif : 3 mouvements au plus (totaux de buts d'abord), la pression, et un schéma seulement s'il est confirmé.
 *  Les combinés de mouvements confirmés : en fictif seulement (choix de l'utilisateur, 25/12). */
export function raconterRadar(r, t = Date.now(), fictif = false) {
  if (!r) return []; const total = (s) => /^[M1]\|[OU]\|/.test(s.k), L = [], vus = new Set();
  const pics = [...r.signaux].sort((a, b) => total(b) - total(a) || Math.abs(b.var ?? 0) - Math.abs(a.var ?? 0)).filter((s) => !vus.has(s.k) && vus.add(s.k)).slice(0, 3);
  if (pics.length) L.push(`Mouvements de cotes (10 dernières min) : ${pics.map((s) => `${nomCote(s.k)} ${s.avant ? `${s.avant.toFixed(2)} → ${s.apres.toFixed(2)}` : 'suspendu'} il y a ${Math.max(0, Math.round((t - s.at) / MIN))} min`).join(' ; ')}.`);
  const S = r.stats ?? {}, dit = [['danger', 'attaques dangereuses'], ['son', 'cadrés'], ['soff', 'non cadrés'], ['poss', 'possession'], ['red', 'rouges'], ['subs', 'changements']].filter(([k]) => S[k]?.[0] + S[k]?.[1] > 0).map(([k, n]) => `${n} ${S[k].join('-')}`);
  if (dit.length) L.push(`Depuis le début, 2e source (domicile-extérieur) : ${dit.join(', ')}.`);
  const e = r.elan; if (e?.son) L.push(`Pression sur ${e.min} min (domicile-extérieur) : ${[['son', 'cadrés'], ['soff', 'non cadrés'], ['danger', 'attaques dangereuses'], ['corners', 'corners']].filter(([k]) => e[k]).map(([k, n]) => `${n} ${e[k].join('-')}`).join(', ')}.`);
  if (r.schema?.quoi) L.push(`Schéma de cotes confirmé sur ${r.schema.n} matchs : encore un but avant ${r.schema.quoi === 'mt' ? 'la mi-temps' : 'la fin du match'} ${Math.round(100 * r.schema.but)} % au lieu de ${Math.round(100 * r.schema.normal)} % d'habitude.`);
  if (fictif) for (const c of (r.combines ?? []).slice(0, 2)) L.push(`Combiné de mouvements de cotes confirmé sur ${c.n} matchs : « ${nomCote(c.k)} » passe ${Math.round(100 * c.taux)} fois sur 100, sa cote ${c.cote.toFixed(2)} en exige ${Math.round(100 / c.cote)}.`);
  return L;
}
// Avis d'avant-match et analyse du matin (server/matin.ts : recherche web, compositions, absents), grands matchs seulement.
const SCOUTING = path.join(process.env.ADLANE_DATA_DIR || path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'data'), 'app-adlane', 'kv', '_40pc_5Fscouting_5Ftravail');
export function lireScouting(f = SCOUTING) { try { return JSON.parse(fs.readFileSync(f, 'utf8')); } catch { return null; } }
export function avantMatch(s, m) {
  if (!s || Math.abs(Date.parse(s.day) - Date.parse(m.day)) > 86_400_000) return [];
  const o = s.avis?.find((x) => memeNom(m.home, x.home) && memeNom(m.away, x.away)), a = Object.values(s.analyses ?? {}).find((x) => { const n = x.result.match, i = n.indexOf(' - '); return memeNom(m.home, n.slice(0, i)) && memeNom(m.away, n.slice(i + 3)); });
  return [o && `Avis d'avant-match : ${[o.summary_fr, o.lineup_fr, o.web_fr, o.risks_fr?.join(' ; ')].filter(Boolean).map((t) => t.slice(0, 350)).join(' | ')}`, a && `Analyse du matin : ${a.result.generalAnalysis.slice(0, 600)}`].filter(Boolean);
}

function test() {
  const t = 1e12, r = { dom: 'Atlético Madrid', ext: 'Sevilla', sec: 1800, score: [1, 0], at: t, cotes: { 'M|O|2.5': 1.9, 'M|U|2.5': 1.9, '1|O|1.5': 3, '1|U|1.5': 1.35, 'M|O|3': 2 }, elan: { min: 5, son: [2, 0], danger: [9, 2] }, schema: { quoi: 'mt', but: 0.45, normal: 0.21, n: 62 }, signaux: [{ type: 'anomalie', k: 'M|1|', at: t, avant: 2, apres: 1.5, var: -25 }, { type: 'anomalie', k: '1|O|1.5', at: t - 3 * MIN, avant: 3.4, apres: 3, var: -11.8 }, { type: 'blocage', k: 'M|Y|', at: t }] };
  const m = { home: 'Atletico Madrid', away: 'Sevilla' }; assert.equal(trouverRadar([r], m, { home: 1, away: 0, minute: 31 }, t), r); assert.equal(trouverRadar([r], m, { home: 0, away: 0, minute: 31 }, t), null); assert.equal(trouverRadar([r, r], m, { home: 1, away: 0, minute: 31 }, t), null); assert.equal(trouverRadar([r], m, { home: 1, away: 0, minute: 31 }, t + 3 * MIN), null);
  const c = completerCotes({ q: { 'buts>2.5': { p: 0.6 } }, h: 1 }, r); assert.equal(c.q['buts>2.5'].p, 0.6); assert(Math.abs(c.q['mt>1.5'].p - 0.3103) < 1e-3); assert.equal(c.h, 1); assert.equal(c.q['buts>3'], undefined); assert.equal(completerCotes(null, r).q['buts>2.5'].p, 0.5); assert.equal(completerCotes(null, null), null); assert.deepEqual(completerCotes({ decale: true }, r), { decale: true });
  const l = raconterRadar(r, t); assert.equal(l.length, 3); assert(l[0].startsWith('Mouvements de cotes (10 dernières min) : plus de 1.5 but(s) (1re mi-temps) 3.40 → 3.00 il y a 3 min')); assert(l[0].includes('les deux marquent suspendu')); assert(l[2].includes('encore un but avant la mi-temps 45 % au lieu de 21 %')); assert.deepEqual(raconterRadar(null), []); { const k = { ...r, combines: [{ nom: 'x', k: 'M|O|1.5', cote: 1.9, taux: 0.62, n: 130 }] }; assert.equal(raconterRadar(k, t).length, 3); assert(raconterRadar(k, t, true)[3].includes('130 matchs : « plus de 1.5 but(s) » passe 62 fois sur 100, sa cote 1.90 en exige 53.')); } assert(!/undefined|NaN/.test(l.join()));
  const g = completerCotes(null, { cotes: { 'M|1|': 2, 'M|X|': 3.4, 'M|2|': 3.8, 'M|X2|': 1.75, 'M|Y|': 1.8, 'M|N|': 1.9, 'M|O1|1.5': 2, 'M|U1|1.5': 1.75 } }).q; assert.deepEqual(Object.keys(g).sort(), ['btts', 'dom', 'dom>1.5', 'ext', 'nul']); assert.deepEqual(g.dom.c, [2, 1.75]); assert(g.dom.p > 0.46 && g.dom.p < 0.5); assert.deepEqual(g.ext.c, [3.8, null]);
  assert(raconterRadar({ ...r, stats: { danger: [39, 27], poss: [0, 0] } }, t).includes('Depuis le début, 2e source (domicile-extérieur) : attaques dangereuses 39-27.'));
  const sc = { day: '2026-12-26', avis: [{ home: 'Atlético Madrid', away: 'Sevilla', summary_fr: 'S', lineup_fr: 'L', web_fr: '', risks_fr: ['R'] }], analyses: { 1: { result: { match: 'Atlético Madrid - Sevilla', generalAnalysis: 'G' } } } };
  assert.deepEqual(avantMatch(sc, { ...m, day: '2026-12-26' }), ["Avis d'avant-match : S | L | R", 'Analyse du matin : G']); assert.deepEqual(avantMatch(sc, { ...m, day: '2026-12-29' }), []); assert.deepEqual(avantMatch(sc, { home: 'Betis', away: 'Sevilla', day: '2026-12-26' }), []); assert.deepEqual(avantMatch(null, m), []);
  assert.deepEqual(lireRadar('/rien'), []); assert.equal(lireScouting('/rien'), null);
  console.log('radar : tests bons');
}
if (path.basename(process.argv[1] ?? '') === 'radar.mjs') { if (process.argv[2] === '--test') test(); else for (const r of lireRadar(process.argv[2])) console.log(`${r.dom} - ${r.ext} ${r.score.join('-')} ${Math.floor(r.sec / 60)}e\n  ${Object.entries(completerCotes(null, r)?.q ?? {}).map(([k, x]) => `${k} ${Math.round(100 * x.p)}%`).join(', ')}\n  ${raconterRadar(r).join('\n  ')}`); }
