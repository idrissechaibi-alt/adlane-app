// PRONOS DU PC : le téléphone affiche les paris décidés par le PC (server/pronos.ts), il n'en fabrique plus
// (demande de l'utilisateur, 23/12). Le PC choisit, règle et alerte sur Telegram ; ici on rapatrie et on enregistre.
import AsyncStorage from './kvStore';
import { fetchRepoText, listRepoDir, type ServerHeartbeat } from './gitAutoSync';
import { InPlayProposal, readInPlayProposals, writeInPlayProposals } from './learnStore';
import { notifyOnPhone } from './notifications';
import { withDeadline } from './httpTimeout';
import { isRunningOnServer } from './serverMode';

export const SERVER_PICKS_DIR = 'data/server/pronos';
const SEEN_KEY = '@pc_picks_seen';

/** Le téléphone n'est qu'un écran : plus aucun scan ni pari calculé dessus. */
export const phoneDisplayOnly = (): boolean => !isRunningOnServer();

const isPick = (p: any): p is InPlayProposal =>
  typeof p?.id === 'string' && p.id.startsWith('pc-') && Number.isFinite(Date.parse(p.createdAt)) && Array.isArray(p.legs) && p.legs.length > 0 &&
  p.legs.every((l: any) => typeof l?.selection === 'string' && typeof l.homeTeam === 'string' && typeof l.awayTeam === 'string' && l.prob > 0 && l.prob < 1);

/** Ajoute les nouveaux paris et reporte les verdicts et la vraie cote du PC ; la cote saisie à la main sur le téléphone est gardée. */
export function mergePicks(current: InPlayProposal[], incoming: InPlayProposal[]): { all: InPlayProposal[]; fresh: InPlayProposal[]; changed: boolean } {
  const byId = new Map(incoming.map((p) => [p.id, p]));
  let changed = false;
  const all = current.map((p) => {
    const pc = byId.get(p.id);
    if (!pc) return p;
    byId.delete(p.id);
    const same = pc.legs.every((l, i) => (!l.settled || (p.legs[i]?.settled && p.legs[i]?.won === l.won)) && (l.siteOdds == null || p.legs[i]?.siteOdds === l.siteOdds));
    if (same) return p;
    changed = true;
    return { ...p, legs: p.legs.map((l, i) => ({ ...l, ...(pc.legs[i]?.siteOdds != null ? { siteOdds: pc.legs[i].siteOdds } : {}), ...(pc.legs[i]?.settled ? { settled: true, won: pc.legs[i].won, voided: pc.legs[i].voided } : {}) })) };
  });
  const fresh = [...byId.values()];
  return { all: [...all, ...fresh], fresh, changed: changed || fresh.length > 0 };
}

/** Voyants de l'écran Analyses : les pronos et les données en direct, d'après le dernier signal du PC. */
export function pcIndicators({ alive, info }: { alive: boolean; info: ServerHeartbeat | null }): Array<{ ok: boolean; text: string }> {
  const h = (iso: string) => new Date(iso).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
  if (!alive) return [{ ok: false, text: info ? `PC injoignable : dernier signal à ${h(info.at)}. Aucun prono pendant ce temps.` : 'PC injoignable : aucun signal reçu.' }];
  const c = info?.claude;
  return [
    { ok: c?.ok !== false, text: !c ? "La formule de l'app fait les pronos sur le PC : en attente du prochain match" : c.ok ? `Pronos sur le PC : dernier calcul à ${h(c.at)}` : `Pas de prono à ${h(c.at)} : nouvel essai automatique` },
    { ok: true, text: `Données live : ${info?.liveMatches ?? 0} match(s) suivi(s) par le PC` },
  ];
}

let pulling: Promise<number> | null = null;
/** Rapatrie les paris du PC (seuls les fichiers modifiés sont relus). Renvoie le nombre de nouveaux paris. */
export function pullPcPicks(): Promise<number> {
  // Borné : un passage accroché bloquait tous les suivants jusqu'au redémarrage de l'app (paris « En cours » à vie).
  pulling ??= withDeadline(pull(), 120_000).finally(() => {
    pulling = null;
  });
  return pulling;
}

async function pull(): Promise<number> {
  const files = await listRepoDir(SERVER_PICKS_DIR);
  if (!files?.length) return 0;
  let seen: Record<string, string> = {};
  try {
    seen = JSON.parse((await AsyncStorage.getItem(SEEN_KEY)) ?? '{}');
  } catch {
    // état illisible : tout est relu, la fusion par identifiant évite les doublons
  }
  const incoming: InPlayProposal[] = [];
  const read: Record<string, string> = {};
  for (const f of files) {
    if (seen[f.name] === f.sha) continue;
    const text = await fetchRepoText(f.path);
    if (!text) continue;
    try {
      incoming.push(...(JSON.parse(text) as unknown[]).filter(isPick));
      read[f.name] = f.sha;
    } catch {
      // fichier incomplet : relu au prochain passage
    }
  }
  if (Object.keys(read).length === 0) return 0;
  const { all, fresh, changed } = mergePicks(readInPlayProposals(), incoming);
  if (changed) writeInPlayProposals(all);
  // Marqué lu seulement après l'enregistrement : une écriture ratée est retentée.
  await AsyncStorage.setItem(SEEN_KEY, JSON.stringify({ ...seen, ...read }));
  for (const p of fresh) {
    if (p.real === false || p.legs[0].settled || Date.now() - Date.parse(p.createdAt) > 15 * 60_000) continue;
    const l = p.legs[0];
    // Telegram : déjà envoyé par le PC.
    await notifyOnPhone(`${p.kind === 'minute20' ? '⚡' : '⏱️'} ${p.minute}e — ${l.homeTeam} ${l.scoreLabel} ${l.awayTeam}`, `🎯 Pari : ${l.selection}\nConfiance : ${(l.prob * 100).toFixed(0)}%`, { kind: p.kind }).catch(() => {});
  }
  return fresh.length;
}
