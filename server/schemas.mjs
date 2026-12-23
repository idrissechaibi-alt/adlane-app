// SCHÉMAS (PC) : cherche ce qui, dans la VARIATION des statistiques sur 10 minutes, précède un but ou annonce plus / moins de buts.
// Chaque schéma est comparé à l'habituel au même moment (minute, score, championnat, forme). `au_dela` dit s'il apporte encore
// quelque chose quand on connaît déjà les tirs du match (2 ou plus = oui). Trouvé sur les anciens matchs, il n'est gardé que s'il se confirme sur des matchs récents jamais vus.
//   node schemas.mjs            une recherche (écrit <adlane-server>/pronos/schemas.json)
//   node schemas.mjs --essai    même chose, sans rien écrire
//   node schemas.mjs --test
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chargerMatchs, poserForme, ajuster } from './pronos.mjs';

const OUT = path.join(process.env.ADLANE_SERVER_DIR || path.join(os.homedir(), 'adlane-server'), 'pronos');
export const FICHIER = path.join(OUT, 'schemas.json');
export const ISSUES = { but10: 'un but dans les 10 minutes', equipe10: 'cette équipe marque dans les 10 minutes', reste1: 'encore au moins un but avant la fin', reste2: 'encore au moins deux buts avant la fin' };
const BASE = ['tirs', 'tirs cadrés', 'corners', 'cartons jaunes', 'fautes'], ADV = { xg: 'xG', big: 'grosses occasions', box: 'touches dans la surface', opp: 'passes dans le camp adverse', cross: 'centres' };
const FR = { 'Expected Goals': 'xG', 'Expected Goals On Target': 'xG cadrés', 'Big Chances Created': 'grosses occasions', 'Shots Inside The Box': 'tirs dans la surface', 'Shots Blocked': 'tirs bloqués', Attacks: 'attaques', 'Passes Into Final Third': 'passes vers le dernier tiers', 'Passes Opposition Half': 'passes camp adverse', 'Key Passes': 'passes clés', 'Throw-Ins': 'touches', 'Goal Kicks': 'dégagements au but', 'Free Kicks': 'coups francs', Offsides: 'hors-jeu' };
const DEJA = new Set(['Total Shots', 'Shots On Target', 'Corners', 'Yellow Cards', 'Red Cards', 'Fouls', 'Possession', 'Substitutions']); // déjà suivis autrement

/** Relevé le plus proche de 10 minutes plus tôt (à 2 près), dans la même mi-temps : même écart avec un relevé toutes les 30 s ou toutes les 5 min. */
export function avant(h, x, d) {
  let b = null, e = 3;
  for (let i = h.length - 1; i >= 0; i--) { const r = h[i], g = x.minute - r.minute; if (g > d + 2 && r.minute < x.minute) break; if (r.side && r.status === x.status && Math.abs(g - d) < e) { b = r; e = Math.abs(g - d); } }
  return b;
}
/** Variations sur 10 minutes : total du match (`t:`), de l'équipe étudiée (`e:`, 0 = domicile, 1 = extérieur) et accélération (`a:`). */
export function signaux(h, x, eq) {
  const r = avant(h, x, 10); if (!r) return null;
  const S = {}, arr = (v) => Math.round(v * 100) / 100, me = eq ? 'a' : 'h';
  const r2 = avant(h, r, 10);
  BASE.forEach((nom, i) => {
    if (i === 4 && !(r.side.h[4] + r.side.a[4])) return; // fautes non publiées
    const t = (s) => s.side.h[i] + s.side.a[i]; if (t(x) < t(r)) return; // la source a changé
    S[`t:${nom}`] = arr(t(x) - t(r)); S[`e:${nom}`] = arr(x.side[me][i] - r.side[me][i]);
    if (r2 && t(r) >= t(r2)) S[`a:${nom}`] = arr(t(x) - 2 * t(r) + t(r2));
  });
  for (const c in ADV) if (x.adv?.[c] != null && r.adv?.[c] != null && x.adv[c] >= r.adv[c]) S[`t:${ADV[c]}`] = arr(x.adv[c] - r.adv[c]);
  for (const c in x.more ?? {}) {
    if (DEJA.has(c) || !r.more?.[c]) continue; const v = x.more[c], w = r.more[c], nom = FR[c] ?? c; if (v[0] + v[1] < w[0] + w[1]) continue;
    S[`t:${nom}`] = arr(v[0] + v[1] - w[0] - w[1]); S[`e:${nom}`] = arr(v[eq] - w[eq]);
  }
  if (x.possessionHome && r.possessionHome) S['e:possession'] = arr((x.possessionHome - r.possessionHome) * (eq ? -1 : 1));
  const d = eq ? x.away - x.home : x.home - x.away;
  S['c:écart au score'] = d; S['c:buts déjà marqués'] = x.home + x.away; S['c:minute'] = x.minute;
  return S;
}
const vrai = (c, S) => S[c.s] != null && (c.op === '>=' ? S[c.s] >= c.v : S[c.s] <= c.v);
export const nommer = (s) => s.si.map((c) => { const [g, n] = [c.s.slice(0, 1), c.s.slice(2)], v = String(c.v).replace('.', ','), o = c.op === '>=' ? 'au moins' : 'au plus'; return g === 'c' ? `${n} ${o} ${v}` : `${n} ${g === 'e' ? "de l'équipe " : g === 'a' ? 'en accélération ' : ''}${o} ${c.v > 0 && c.op === '>=' ? '+' : ''}${v} en 10 min`; }).join(' et ');
/** Schémas confirmés présents en ce moment dans un match : [{ schema, eq }] ; eq = null quand il concerne tout le match. */
export function detecter(h, x, schemas) {
  if (!x?.side || x.minute < 12 || x.minute > 82 || !schemas.length) return [];
  const S = [signaux(h, x, 0), signaux(h, x, 1)]; if (!S[0]) return [];
  return schemas.flatMap((s) => (s.equipe ? [0, 1].filter((eq) => s.si.every((c) => vrai(c, S[eq]))).map((eq) => ({ schema: s, eq })) : s.si.every((c) => vrai(c, S[0])) ? [{ schema: s, eq: null }] : []));
}
export const lireSchemas = () => { try { return JSON.parse(fs.readFileSync(FICHIER, 'utf8')).adoptes; } catch { return []; } };

/** Ce qui s'est passé ensuite. Les 2 premières minutes sont ignorées : un but déjà marqué mais pas encore affiché n'est pas une prédiction. */
export function suite(m, x, eq) {
  const b = m.s.find((r) => r.minute >= x.minute + 2 && (r.status === x.status || r.status === '2H')); if (!b || b.minute > x.minute + 8) return null;
  const f = m.s.findLast((r) => r.minute <= x.minute + 12 && r.minute >= b.minute), T = m.f.goalsHome + m.f.goalsAway, n = b.home + b.away, moi = (r) => (eq ? r.away : r.home);
  return { but10: f.minute >= x.minute + 8 ? +(f.home + f.away > n) : null, equipe10: f.minute >= x.minute + 8 ? +(moi(f) > moi(b)) : null, reste1: +(T > n), reste2: +(T >= n + 2) };
}

function rechercher() {
  const ms = chargerMatchs(); poserForme(ms);
  const bons = ms.filter((m) => m.f && (m.s.at(-1)?.minute ?? 0) >= 80 && m.s.some((x) => x.side) && m.f.goalsHome >= m.s.at(-1).home && m.f.goalsAway >= m.s.at(-1).away).sort((a, b) => a.day.localeCompare(b.day));
  const COUPE = bons[Math.floor(bons.length * 0.65)].day, L = [];
  bons.forEach((m, mi) => { for (let t = 15; t <= 80; t += 5) {
    const i = m.s.findIndex((r) => r.side && r.minute >= t && r.minute < t + 5 && r.status !== 'HT'); if (i < 0) continue;
    const x = m.s[i], h = m.s.slice(Math.max(0, i - 90), i), u = Math.max(10, x.minute), F = m.forme;
    for (const eq of [0, 1]) {
      const S = signaux(h, x, eq), y = S && suite(m, x, eq); if (!y) continue;
      const [p, q] = eq ? [x.side.a, x.side.h] : [x.side.h, x.side.a], e = Math.max(-3, Math.min(3, S['c:écart au score'])), z = x.minute / 90;
      const com = [1, z, z * z, +(x.status === '2H'), Math.min(4, x.home + x.away), m.lig.b, Math.min(2, x.reds ?? 0)];
      L.push({ mi, anc: m.day < COUPE, eq, S, y, B: [...com, Math.abs(e), F.ha + F.aa, F.hd + F.ad], E: [...com, e, Math.abs(e), 1 - eq, eq ? F.aa : F.ha, eq ? F.hd : F.ad], tB: [((p[1] + q[1]) / u) * 10, ((p[0] + q[0]) / u) * 5], tE: [(p[1] / u) * 20, (p[0] / u) * 10, (q[1] / u) * 20] });
    }
  } });
  const noms = [...new Set(L.flatMap((l) => Object.keys(l.S)))];
  console.log(`${bons.length} matchs, ${L.length / 2} instants, ${noms.length} variations étudiées ; confirmation à partir du ${COUPE}`);
  const adoptes = []; let essayes = 0;
  for (const issue of Object.keys(ISSUES)) {
    const equipe = issue === 'equipe10', l = L.filter((r) => r.y[issue] != null && (equipe || r.eq === 0)), anc = l.filter((r) => r.anc), rec = l.filter((r) => !r.anc), C = equipe ? 'E' : 'B';
    // Deux « habituels » : au même moment et au même score (p) ; et en plus avec le même nombre de tirs depuis le début (p2, ce que le calcul sait déjà).
    for (const [cle, f] of [['p', (r) => r[C]], ['p2', (r) => [...r[C], ...r[`t${C}`]]]]) {
      const w = ajuster(anc.map(f), anc.map((r) => r.y[issue]), { logistique: true, prior: new Array(f(anc[0]).length).fill(0) });
      for (const r of l) r[cle] = 1 / (1 + Math.exp(-f(r).reduce((s, v, i) => s + v * w[i], 0)));
    }
    /** Écart entre ce qui arrive et l'habituel ; les instants d'un même match comptent ensemble (pas comme des preuves séparées). */
    const mesurer = (si, R, cle = 'p') => { const M = new Map(); let n = 0, o = 0, p = 0; for (const r of R) if (si.every((c) => vrai(c, r.S))) { n++; o += r.y[issue]; p += r[cle]; M.set(r.mi, (M.get(r.mi) ?? 0) + r.y[issue] - r[cle]); } let v = 0; for (const e of M.values()) v += e * e; return { n, matchs: M.size, obtenu: o / n, habituel: p / n, z: (o - p) / Math.sqrt(v || 1) }; };
    const simples = [];
    for (const s of noms) {
      if (!equipe && s.startsWith('e:')) continue;
      const v = anc.map((r) => r.S[s]).filter((k) => k != null).sort((a, b) => a - b); if (v.length < 1500) continue;
      const q = (f) => v[Math.floor(f * (v.length - 1))], ctx = s.startsWith('c:');
      const conds = ctx ? (s === 'c:écart au score' ? [['>=', 1], ['<=', -1]] : s === 'c:minute' ? [['>=', 60], ['<=', 40]] : [['>=', 3], ['<=', 0]]) : [['>=', q(0.8)], ['>=', q(0.9)], ['>=', q(0.96)], ['<=', q(0.1)]].filter(([o, k]) => (o === '>=' ? k > 0 : k < q(0.8)));
      const vus = new Set(); for (const [op, k] of conds) { if (vus.has(op + k)) continue; vus.add(op + k); const si = [{ s, op, v: k }]; simples.push({ si, ctx, ...mesurer(si, anc) }); }
    }
    const tri = simples.filter((k) => !k.ctx).sort((a, b) => Math.abs(b.z) - Math.abs(a.z)).slice(0, 16), paires = [], stat = (c) => c.s.slice(2);
    for (let i = 0; i < tri.length; i++) for (const b of [...tri.slice(i + 1), ...simples.filter((k) => k.ctx)]) if (stat(tri[i].si[0]) !== stat(b.si[0])) { const si = [...tri[i].si, ...b.si]; paires.push({ si, ...mesurer(si, anc) }); }
    const cand = [...simples.filter((k) => !k.ctx), ...paires]; essayes += cand.length;
    const finalistes = [], pris = new Map();
    for (const k of cand.filter((k) => k.n >= 400 && Math.abs(k.z) >= 3.5 && Math.abs(k.obtenu - k.habituel) >= 0.02).sort((a, b) => Math.abs(b.z) - Math.abs(a.z))) { const id = stat(k.si[0]); if ((pris.get(id) ?? 0) >= 2 || finalistes.length >= 8) continue; pris.set(id, (pris.get(id) ?? 0) + 1); finalistes.push(k); }
    for (const k of finalistes) {
      const c = mesurer(k.si, rec), ok = c.n >= 150 && c.z * Math.sign(k.z) >= 2.5 && (c.obtenu - c.habituel) * Math.sign(k.z) >= 0.015;
      const plus = mesurer(k.si, rec, 'p2');
      console.log(`${ok ? 'CONFIRMÉ' : 'écarté  '} ${issue} | ${nommer(k)} | anciens ${(100 * k.obtenu).toFixed(1)} % contre ${(100 * k.habituel).toFixed(1)} (z ${k.z.toFixed(1)}, n ${k.n}) | jamais vus ${(100 * c.obtenu).toFixed(1)} % contre ${(100 * c.habituel).toFixed(1)} (z ${c.z.toFixed(1)}, n ${c.n}, ${c.matchs} matchs) | au-delà des tirs connus : z ${plus.z.toFixed(1)}`);
      if (ok) adoptes.push({ issue, equipe, si: k.si, obtenu: +c.obtenu.toFixed(3), habituel: +c.habituel.toFixed(3), n: c.n, z: +c.z.toFixed(1), au_dela: +plus.z.toFixed(1) });
    }
    if (!finalistes.length) console.log(`rien d'assez net : ${issue}`);
  }
  console.log(`${essayes} schémas essayés, ${adoptes.length} confirmé(s)`);
  if (!process.argv.includes('--essai')) { fs.writeFileSync(FICHIER + '.tmp', JSON.stringify({ le: new Date().toISOString(), matchs: bons.length, essayes, adoptes }, null, 1)); fs.renameSync(FICHIER + '.tmp', FICHIER); }
}

function test() {
  const ok = (a, b) => { if (JSON.stringify(a) !== JSON.stringify(b)) throw new Error(`${JSON.stringify(a)} au lieu de ${JSON.stringify(b)}`); };
  const r = (minute, h, a, home = 0, more) => ({ ts: String(minute), minute, status: '2H', home, away: 0, side: { h: [h, 0, 0, 0, 0], a: [a, 0, 0, 0, 0] }, more });
  ok(avant([r(48, 0, 0), r(50, 1, 0), r(52, 2, 0), r(59, 3, 0)], r(60, 3, 0), 10).minute, 50);
  const h = [r(50, 2, 1, 0, { Attacks: [20, 10] })], x = r(60, 7, 1, 0, { Attacks: [40, 12] });
  const S = signaux(h, x, 0); ok([S['t:tirs'], S['e:tirs'], S['t:attaques'], signaux(h, x, 1)['e:attaques']], [5, 5, 22, 2]); ok(signaux([], x, 0), null);
  const s = { issue: 'equipe10', equipe: true, si: [{ s: 'e:tirs', op: '>=', v: 4 }] }; ok(detecter(h, x, [s]).map((d) => d.eq), [0]); ok(nommer(s), "tirs de l'équipe au moins +4 en 10 min");
  const m = { f: { goalsHome: 2, goalsAway: 0 }, s: [x, r(61, 7, 1, 1), r(63, 8, 1, 1), r(70, 9, 1, 2)] }; ok(suite(m, x, 0), { but10: 1, equipe10: 1, reste1: 1, reste2: 0 }); // le but de la 61e ne compte pas
  console.log('tests bons');
}
if (path.resolve(process.argv[1] ?? '') === path.resolve(import.meta.filename)) process.argv.includes('--test') ? test() : rechercher();
