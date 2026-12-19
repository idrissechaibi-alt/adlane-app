// Alerte Telegram quand l'app se bloque : passage de fond abandonné, source gratuite en panne, tâche de fond muette,
// fichier de stats d'équipes périmé. Chaque type d'alerte est limité à une par 6 h (jamais de rafale), et un message
// « rétabli » n'est pas envoyé : seule une anomalie nouvelle ou persistante après 6 h est signalée.

import AsyncStorage from './kvStore';
import { getHubStatus } from '../api/footballDataAPIs/liveDataHub';
import { getNativeBackgroundTickStats, readAbortedTicks } from './backgroundTasks';
import { getTeamStatsStatus } from './teamStats';
import { sendTelegramMessage } from './telegram';

const STATE_KEY = '@watchdog_state';
const REPEAT_MS = 6 * 3_600_000;

async function problems(): Promise<Array<{ id: string; text: string }>> {
  const out: Array<{ id: string; text: string }> = [];
  try {
    const aborted = (await readAbortedTicks()) as Array<{ at?: string; step?: string; startedAt?: string }>;
    // Un passage coupé dans sa première minute = l'app fermée ou relancée (mise à jour) : normal, pas une anomalie.
    const recent = aborted.filter((a) => a.at && Date.now() - Date.parse(a.at) < 3 * 3_600_000 && (!a.startedAt || Date.parse(a.at) - Date.parse(a.startedAt) >= 60_000));
    if (recent.length > 0) out.push({ id: 'aborted', text: `⏹️ ${recent.length} passage(s) de fond abandonné(s) ces 3 dernières heures (dernière étape : ${recent[recent.length - 1].step ?? '?'}).` });
  } catch {
    // lecture impossible : pas d'alerte pour ça
  }
  try {
    const hub = await getHubStatus();
    const entries = Object.entries(hub);
    // En panne = au moins 3 échecs d'affilée (relance comprise) dans les 2 dernières heures.
    const down = entries.filter(([, v]) => !v.ok && ((v as any).failStreak ?? 1) >= 3 && Date.now() - Date.parse(v.at) < 2 * 3_600_000).map(([k, v]) => `${k} (${v.error ?? 'injoignable'})`);
    if (down.length === entries.length && entries.length > 0) out.push({ id: 'network', text: '📶 Aucune source ne répond : c\'est la connexion du téléphone (réseau ou économie de batterie), pas les sources.' });
    else if (down.length >= 2) out.push({ id: 'sources', text: `📡 Sources de matchs en panne (3 échecs d'affilée) : ${down.join(', ')}. Les autres sources prennent le relais.` });
  } catch {
    // idem
  }
  try {
    const native = await getNativeBackgroundTickStats();
    if (native.lastTickAt && Date.now() - Date.parse(native.lastTickAt) > 3 * 3_600_000) out.push({ id: 'silent', text: `😴 La tâche de fond n'a pas tourné depuis ${Math.round((Date.now() - Date.parse(native.lastTickAt)) / 3_600_000)} h : les paris réels ne sont plus scannés (batterie / Android ?).` });
  } catch {
    // idem
  }
  try {
    const stats = await getTeamStatsStatus();
    if (stats.indexUpdatedAt && Date.now() - Date.parse(stats.indexUpdatedAt) > 48 * 3_600_000) out.push({ id: 'teamstats', text: `📁 Le fichier des stats d'équipes n'a pas été mis à jour depuis plus de 48 h (dernière : ${stats.indexUpdatedAt.slice(0, 16).replace('T', ' ')} UTC).` });
  } catch {
    // idem
  }
  return out;
}

let running = false; // plusieurs tours en parallèle lisaient l'état avant qu'aucun ne l'écrive : 7 messages d'un coup.

/** À appeler à chaque tour rapide : envoie, au plus une fois par 6 h et par type, les anomalies détectées. */
export async function runWatchdog(): Promise<number> {
  if (running) return 0;
  running = true;
  try {
    const found = await problems();
    if (found.length === 0) return 0;
    let state: Record<string, number> = {};
    try {
      state = JSON.parse((await AsyncStorage.getItem(STATE_KEY)) ?? '{}');
    } catch {
      state = {};
    }
    const due = found.filter((p) => Date.now() - (state[p.id] ?? 0) >= REPEAT_MS);
    if (due.length === 0) return 0;
    // Réservé AVANT l'envoi (annulé si l'envoi échoue) : plus de rafale même si l'écriture tarde.
    const before = { ...state };
    for (const p of due) state[p.id] = Date.now();
    await AsyncStorage.setItem(STATE_KEY, JSON.stringify(state)).catch(() => {});
    const sent = await sendTelegramMessage(`⚠️ Alerte APP adlane\n\n${due.map((p) => p.text).join('\n')}`);
    if (!sent) await AsyncStorage.setItem(STATE_KEY, JSON.stringify(before)).catch(() => {});
    return sent ? due.length : 0;
  } finally {
    running = false;
  }
}
