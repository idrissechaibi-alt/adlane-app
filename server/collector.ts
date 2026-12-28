// COLLECTE (serveur PC) : stats de chaque match en direct, minute par minute, et résultat final de chaque match terminé.
// Publiées pour le téléphone dans data/server/live/<jour UTC>/<tranche>.json (lu par src/core/serverFeed.ts), toutes les
// 2 min. Tout match qui a des statistiques est relevé toutes les 30 s ; un match sans statistiques est réessayé toutes les
// 2 min. Chaque changement est gardé sur le PC (<serveur>/direct/<jour>.jsonl) ; le téléphone reçoit comme avant les matchs
// réels en entier et un relevé toutes les 5 min pour les autres (le dépôt GitHub ne grossit pas). Les paris sont faits par server/pronos.mjs.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { etapeFinale } from './finMatch';
import { hubDateKey, hubFinalResult, hubHeatmap, hubLiveEvents, hubStats, HubMatch } from '../src/api/footballDataAPIs/liveDataHub';
import { buildLiveSample, LiveStatsSample } from '../src/core/liveStatsStore';
import type { FeedFinal, FeedMatch, FeedSlice } from '../src/core/serverFeed';
import { SERVER_LIVE_DIR } from '../src/core/serverFeed';
import kvStore from '../src/core/kvStore';
import { mapWithConcurrency } from '../src/core/concurrency';
import { namesLikelyMatch, normalizeTeamName } from '../src/core/teamNameMatch';
import { repoPut } from './github';
import { log } from './log';
import { getDailyPlan } from '../src/core/scheduler';
import type { ScheduledMatchDetail } from '../src/types/database';
import { serverRoot } from './paths';

/**
 * Match « réel » = un match que le pipe réel de l'app analyse vraiment : ceux du PLAN DU JOUR de l'app (relu depuis sa
 * dernière sauvegarde), ou à défaut un match de première division des 5 grands championnats / de la Ligue des champions.
 * Jamais les divisions inférieures (« LaLiga 2 », Segunda División, Championship…) : une alerte « Ouvre l'app » pour un match
 * que l'app n'analysera pas n'a aucun sens.
 */
/** `known` : le plan du jour a été lu (même vide) ; alors seuls les matchs du plan comptent. */
let plan: { loadedAt: number; known: boolean; matches: Array<{ home: string; away: string; kickoff?: string }> } | null = null;

/** Matchs du plan du jour de l'app, avec leur heure de coup d'envoi (pour la collecte des compositions). */
export const plannedMatches = (): Array<{ home: string; away: string; kickoff?: string }> => plan?.matches ?? [];

async function refreshPlan(): Promise<void> {
  if (plan && Date.now() - plan.loadedAt < 5 * 60_000) return;
  const dp = await getDailyPlan().catch(() => null); // construit par ce PC (server/matin.ts)
  const day = Date.parse(`${dp?.date}T12:00:00Z`);
  const fresh = Number.isFinite(day) && Math.abs(Date.now() - day) <= 36 * 3_600_000;
  plan = {
    loadedAt: Date.now(),
    known: fresh,
    matches: fresh
      ? dp!.slots.flatMap((s) => (s.matches as ScheduledMatchDetail[]).map((m) => ({ home: m.homeTeam, away: m.awayTeam, kickoff: m.kickoff_utc })))
      : [],
  };
}

const ALLOWED_COUNTRY = /england|angleterre|spain|espagne|italy|italie|germany|allemagne|france|europe/i;
const FIRST_DIVISION = /premier league|laliga|la liga|primera divisi[oó]n|serie a|bundesliga|ligue 1|champions league|ligue des champions/i;
const NOT_FIRST_DIVISION = /\b(2|ii|iii|b|c|d1|u\d\d|youth|women|womens|femenin|f[ée]minin|femenil|qualif\w*|reserves?|cup|coupe|copa|trophy)\b|2\.|(liga|ligue)\s*2|serie [bc]|segunda|hypermotion|championship|league (one|two)|regionalliga|3\. liga|federaci|nacional|premier league 2|national league|afc|caf|concacaf|conmebol|asian|african/i;

/** Équipe féminine ou de jeunes d'après son nom (« Wolfsburg W », « Club León (W) », « Barcelona Femení », « Real Madrid II »). */
const NOT_SENIOR_MEN_TEAM = /\(w\)|\bw$|\bw\b|women|femen|f[ée]minin|femení|frauen|ladies|\bu\d\d\b|\b(ii|iii)$/i;

function isFirstDivision(m: { league?: string; country?: string; homeTeam?: string; awayTeam?: string }): boolean {
  const league = m.league ?? '';
  const country = m.country ?? '';
  if (NOT_SENIOR_MEN_TEAM.test(m.homeTeam ?? '') || NOT_SENIOR_MEN_TEAM.test(m.awayTeam ?? '')) return false;
  if (!FIRST_DIVISION.test(league) || NOT_FIRST_DIVISION.test(`${league} ${country}`)) return false;
  // Champions League : seule la compétition européenne principale ; les autres ligues exigent le bon pays.
  if (/champions league|ligue des champions/i.test(league)) return !country || /europe|uefa/i.test(country);
  return ALLOWED_COUNTRY.test(country);
}

/** Une des sources dit explicitement « féminin / jeunes / division inférieure » (nom d'équipe ou ligue). */
function explicitlyNotFirstTeamMen(m: { league?: string; country?: string; homeTeam?: string; awayTeam?: string }): boolean {
  return NOT_SENIOR_MEN_TEAM.test(m.homeTeam ?? '') || NOT_SENIOR_MEN_TEAM.test(m.awayTeam ?? '') || /liga f\b|liga-f\b|femen|women|frauen|f[ée]minin/i.test(m.league ?? '') || NOT_FIRST_DIVISION.test(`${m.league ?? ''} ${m.country ?? ''}`);
}

function isReal(m: HubMatch): boolean {
  // Une entrée sans nom d'équipe lisible (source qui perd l'équipe visiteuse) ne déclenche jamais d'alerte.
  if ((m.homeTeam ?? '').trim().length < 3 || (m.awayTeam ?? '').trim().length < 3) return false;
  // Plan du jour lu : l'app n'analyse QUE ces matchs (même vide : aucun match du plan, aucune alerte).
  if (plan?.known) {
    return plan.matches.some((p) => namesLikelyMatch(normalizeTeamName(m.homeTeam), normalizeTeamName(p.home)) && namesLikelyMatch(normalizeTeamName(m.awayTeam), normalizeTeamName(p.away)));
  }
  if (plan?.matches.some((p) => namesLikelyMatch(normalizeTeamName(m.homeTeam), normalizeTeamName(p.home)) && namesLikelyMatch(normalizeTeamName(m.awayTeam), normalizeTeamName(p.away)))) return true;
  return isFirstDivision(m);
}

const rawKey = (m: { homeTeam: string; awayTeam: string }) => `${m.homeTeam} - ${m.awayTeam}`;

interface Seen {
  key: string;
  home: string;
  away: string;
  minute: number;
  score: string;
  /** Minutes écoulées depuis son dernier relevé : le match a pu avancer d'autant (redémarrage, source muette). */
  gap?: number;
}

const firstWord = (n: string) => n.split(' ')[0] ?? '';

/**
 * Un même match arrive sous plusieurs noms selon la source (« Goias - Nautico » / « Goiás - Náutico », « LDU (W) - Olimpia
 * (W) » / « LDU Quito - Olimpia », « Antigua GFC » / « Antigua Guatemala »). Deux entrées sont le MÊME match quand leurs
 * deux équipes correspondent (ou une équipe correspond et l'autre commence par le même mot) ET qu'elles en sont à la même
 * minute (±6) : deux équipes ne peuvent pas jouer deux matchs en même temps, donc le genre (W) n'a pas à être comparé —
 * il n'est pas fiable, les sources l'omettent souvent. Une seule entrée est alors relevée et envoyée.
 */
function keyOf(m: { homeTeam: string; awayTeam: string; minute: number; homeGoals: number; awayGoals: number }, seen: Seen[] = []): string {
  const raw = rawKey(m);
  if (tracked.has(raw)) return raw;
  const h = normalizeTeamName(m.homeTeam);
  const a = normalizeTeamName(m.awayTeam);
  const score = `${m.homeGoals}-${m.awayGoals}`;
  const candidates: Seen[] = [
    ...seen,
    ...[...tracked.entries()].filter(([, t]) => !t.done).map(([key, t]) => ({ key, home: t.match.home, away: t.match.away, minute: t.lastMinute, score: '', gap: (Date.now() - t.lastSampleAt) / 60_000 })),
  ];
  for (const c of candidates) {
    if (m.minute < c.minute - 6 || m.minute > c.minute + 6 + (c.gap ?? 0)) continue;
    const ch = normalizeTeamName(c.home);
    const ca = normalizeTeamName(c.away);
    const homeSame = namesLikelyMatch(h, ch);
    const awaySame = namesLikelyMatch(a, ca);
    if (homeSame && awaySame) return c.key;
    // Une équipe identique, l'autre de même début, au même score (quand il est connu) : même match sous un autre nom.
    const sameScore = c.score === '' || c.score === score;
    if (sameScore && ((homeSame && firstWord(a) === firstWord(ca) && firstWord(a).length >= 5) || (awaySame && firstWord(h) === firstWord(ch) && firstWord(h).length >= 5))) return c.key;
  }
  return raw;
}

interface Tracked {
  match: FeedMatch;
  day: string;
  lastSampleAt: number;
  lastMinute: number;
  lastStatus: string;
  lastSample: LiveStatsSample | null;
  /** Dernière carte de chaleur jointe à un relevé (une toutes les 2 min par match réel : la publication reste légère). */
  lastHeatAt?: number;
  /** Dernier relevé envoyé au téléphone. */
  queuedAt?: number;
  htSample: LiveStatsSample | null;
  seenAt: number;
  finalTries: number;
  done: boolean;
}

const tracked = new Map<string, Tracked>();
/** Ce qui reste à publier, par jour : relevés et résultats. */
const pending = new Map<string, { samples: Record<string, LiveStatsSample[]>; finals: Record<string, FeedFinal> }>();
/** Tout ce qui a été publié dans la tranche en cours (fichier réécrit à chaque publication de la tranche). */
let slice: { id: string; day: string; data: FeedSlice } | null = null;
const startStamp = Date.now().toString(36);

function queueSample(t: Tracked, key: string, s: LiveStatsSample): void {
  const p = pending.get(t.day) ?? { samples: {}, finals: {} };
  (p.samples[key] ??= []).push(s);
  pending.set(t.day, p);
}

function queueFinal(t: Tracked, key: string, f: FeedFinal): void {
  const p = pending.get(t.day) ?? { samples: {}, finals: {} };
  p.finals[key] = f;
  pending.set(t.day, p);
  // Lu tout de suite par pronos.mjs : le pari est réglé sans attendre l'aller-retour par GitHub.
  try {
    const dir = path.join(serverRoot(), 'finals');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${t.day}.jsonl`), JSON.stringify({ k: key, f }) + '\n');
  } catch (e: any) {
    log(`Résultat local non écrit : ${e?.message ?? e}`);
  }
}

/** Suivi complet gardé sur le PC : une ligne par changement (l'heure et la minute seules ne comptent pas). */
function keepLocal(t: Tracked, key: string, sample: LiveStatsSample): void {
  const { day, lastSample: before } = t;
  const same = (x: LiveStatsSample) => JSON.stringify({ ...x, ts: 0, minute: 0, heat: 0, more: 0 });
  // Statistiques détaillées : seulement celles qui ont bougé depuis le relevé précédent (pronos.mjs les recolle à la lecture).
  const bouge = Object.entries(sample.more ?? {}).filter(([k, v]) => String(before?.more?.[k]) !== String(v));
  if (!bouge.length && before && same(before) === same(sample)) return;
  const s = { ...sample, more: bouge.length ? Object.fromEntries(bouge) : undefined };
  try {
    const dir = path.join(serverRoot(), 'direct');
    fs.mkdirSync(dir, { recursive: true });
    fs.appendFileSync(path.join(dir, `${day}.jsonl`), JSON.stringify({ k: key, s }) + '\n');
  } catch (e: any) {
    log(`Suivi local non écrit : ${e?.message ?? e}`);
  }
}

const TRACKED_KEY = '@server_tracked';
let restored = false;

/** Matchs suivis gardés sur disque : un redémarrage (mise à jour du code) ne fait plus manquer leur résultat final. */
async function restoreTracked(): Promise<void> {
  if (restored) return;
  restored = true;
  try {
    const saved: Array<[string, Tracked]> = JSON.parse((await kvStore.getItem(TRACKED_KEY)) ?? '[]');
    for (const [k, t] of saved) if (Date.now() - t.lastSampleAt < 6 * 3_600_000) tracked.set(k, t);
  } catch {
    // rien à reprendre
  }
}

async function saveTracked(): Promise<void> {
  await kvStore.setItem(TRACKED_KEY, JSON.stringify([...tracked.entries()])).catch(() => {});
}

/** Un passage de collecte (toutes les 30 s). */
export async function collectOnce(): Promise<{ live: number; sampled: number; finals: number }> {
  await restoreTracked();
  await refreshPlan();
  const live = await hubLiveEvents();
  const now = Date.now();
  const day = hubDateKey();
  const liveKeys = new Set<string>();
  let sampled = 0;

  // Au plus 40 relevés détaillés par passage (sources gratuites) : réels d'abord, puis le match qui attend depuis le plus longtemps.
  // Une entrée par match, même quand plusieurs sources le donnent sous des noms différents.
  const unique: Array<{ m: HubMatch; key: string; real: boolean }> = [];
  const seenNames: Seen[] = [];
  for (const m of live) {
    if (!m.homeTeam?.trim() || !m.awayTeam?.trim()) continue; // adversaire inconnu : n'importe quel match terminé lui ressemblerait
    const key = keyOf(m, seenNames);
    const same = unique.find((u) => u.key === key);
    if (same) {
      // Un autre fournisseur sait que c'est le match féminin / de jeunes / d'une division inférieure : le veto l'emporte.
      if (same.real && explicitlyNotFirstTeamMen(m)) same.real = false;
      continue;
    }
    unique.push({ m, key, real: isReal(m) });
    seenNames.push({ key, home: m.homeTeam, away: m.awayTeam, minute: m.minute, score: `${m.homeGoals}-${m.awayGoals}` });
  }
  const due = unique
    .filter(({ key, real }) => {
      const t = tracked.get(key);
      return !t || now - t.lastSampleAt >= (real || t.lastSample ? 20_000 : 2 * 60_000 - 5_000);
    })
    .sort((a, b) => Number(b.real) - Number(a.real) || (tracked.get(a.key)?.lastSampleAt ?? 0) - (tracked.get(b.key)?.lastSampleAt ?? 0))
    .slice(0, 40);
  for (const { key } of unique) liveKeys.add(key);

  // 6 relevés à la fois : un par un, 25 matchs (statistiques + carte de chaleur) dépassaient 90 s et sautaient les passages de 30 s.
  await mapWithConcurrency(due, 6, async ({ m, key, real }) => {
    let t = tracked.get(key);
    if (!t) {
      t = { match: { home: m.homeTeam, away: m.awayTeam, league: m.league ?? '', country: m.country ?? '', real }, day, lastSampleAt: 0, lastMinute: 0, lastStatus: '', lastSample: null, htSample: null, seenAt: now, finalTries: 0, done: false };
      tracked.set(key, t);
    }
    const stats = await hubStats(m.homeTeam, m.awayTeam, day, null, { needFirstHalf: false }).catch(() => null);
    t.lastSampleAt = now;
    t.lastMinute = m.minute;
    t.lastStatus = m.statusShort;
    if (!stats?.all) return;
    const s = buildLiveSample(m, stats.all);
    if (real && now - (t.lastHeatAt ?? 0) >= 120_000) {
      const heat = await hubHeatmap(m.homeTeam, m.awayTeam, day).catch(() => null);
      if (heat) {
        s.heat = heat;
        t.lastHeatAt = now;
      }
    }
    keepLocal(t, key, s);
    t.lastSample = s;
    if (m.statusShort === 'HT' || (m.statusShort === '1H' && m.minute >= 44)) t.htSample = s;
    if (real || now - (t.queuedAt ?? 0) >= 5 * 60_000 - 5_000) {
      queueSample(t, key, { ...s, more: undefined });
      t.queuedAt = now;
    }
    sampled++;
  });

  // Matchs sortis du direct : résultat final, dès 2 min après la fin puis de plus en plus espacé (finMatch.ts).
  let finals = 0;
  for (const [key, t] of tracked) {
    if (!t.match.home.trim() || !t.match.away.trim()) { tracked.delete(key); continue; }
    if (t.done || liveKeys.has(key)) continue;
    const gone = now - t.lastSampleAt;
    const etape = etapeFinale(t.lastMinute, t.finalTries, gone / 60_000);
    if (etape === 'abandonner') t.done = true;
    if (etape !== 'chercher') continue;
    t.finalTries++;
    // Score à la pause exigé d'abord ; à défaut (source sans mi-temps), score final seul et mi-temps de notre relevé.
    let r = await hubFinalResult(t.match.home, t.match.away, t.day).catch(() => null);
    if (!r) {
      const noHt = await hubFinalResult(t.match.home, t.match.away, t.day, { needHalfTime: false }).catch(() => null);
      // Pause inconnue : laissée vide, le reste du match compte quand même (un pari de 1re mi-temps reste alors sans résultat).
      if (noHt) r = { ...noHt, htHome: t.htSample?.home as number, htAway: t.htSample?.away as number };
    }
    if (!r) continue;
    // Match perdu avant la 80e : ses derniers corners et cartons relevés ne sont pas ceux de la fin.
    const last = t.lastMinute >= 80 ? t.lastSample : null;
    const final: FeedFinal = {
      goalsHome: r.goalsHome,
      goalsAway: r.goalsAway,
      htHome: r.htHome,
      htAway: r.htAway,
      corners1H: r.corners1H ?? t.htSample?.corners,
      cards1H: r.cards1H ?? t.htSample?.cards,
      cornersFT: r.cornersFT ?? last?.corners,
      cornersHomeFT: r.cornersHomeFT ?? last?.side?.h[2],
      cornersAwayFT: r.cornersAwayFT ?? last?.side?.a[2],
      cardsFT: r.cardsFT ?? last?.cards,
      fouls1H: r.fouls1H,
      foulsFT: r.foulsFT ?? last?.fouls,
      at: new Date().toISOString(),
    };
    queueFinal(t, key, final);
    t.done = true;
    finals++;
    log(`Résultat final : ${key} ${r.goalsHome}-${r.goalsAway}`);
  }
  // Mémoire bornée : matchs terminés depuis plus de 6 h oubliés.
  for (const [key, t] of tracked) if (t.done && now - t.lastSampleAt > 6 * 3_600_000) tracked.delete(key);
  await saveTracked();
  return { live: unique.length, sampled, finals };
}

/** Publie ce qui a été collecté depuis la dernière fois (tranche de 10 min, réécrite tant qu'elle est en cours). */
export async function publish(): Promise<boolean> {
  if (pending.size === 0) return true;
  const d = new Date();
  const id = `${String(d.getUTCHours()).padStart(2, '0')}${String(Math.floor(d.getUTCMinutes() / 10) * 10).padStart(2, '0')}`;
  const days = [...pending.keys()];
  let ok = true;
  for (const day of days) {
    // Retiré de la file AVANT l'envoi : ce qui arrive pendant l'envoi part à la publication suivante (sinon il était effacé avec le reste).
    const p = pending.get(day)!;
    pending.delete(day);
    // Copie de la tranche + nouveautés : la tranche n'est mise à jour qu'une fois l'envoi réussi (jamais de doublon).
    const base = slice && slice.id === id && slice.day === day ? slice.data : { day, matches: {}, samples: {}, finals: {} };
    const next: FeedSlice = { day, matches: { ...base.matches }, samples: Object.fromEntries(Object.entries(base.samples).map(([k, v]) => [k, [...v]])), finals: { ...base.finals } };
    for (const [k, list] of Object.entries(p.samples)) (next.samples[k] ??= []).push(...list);
    Object.assign(next.finals, p.finals);
    for (const k of [...Object.keys(p.samples), ...Object.keys(p.finals)]) {
      const t = tracked.get(k);
      if (t) next.matches[k] = t.match;
    }
    const path = `${SERVER_LIVE_DIR}/${day}/${id}-${startStamp}.json`;
    const done = await repoPut(path, JSON.stringify(next), `[serveur PC] Collecte ${day} ${id}`).catch(() => false);
    if (done) {
      slice = { id, day, data: next };
    } else {
      const n = pending.get(day); // échec : remis dans la file, devant les nouveautés
      for (const [k, list] of Object.entries(n?.samples ?? {})) (p.samples[k] ??= []).push(...list);
      pending.set(day, { samples: p.samples, finals: { ...p.finals, ...n?.finals } });
      ok = false;
    }
  }
  return ok;
}
