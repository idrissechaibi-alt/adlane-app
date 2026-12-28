// Paris de server/pronos.mjs traduits au format de l'app, et texte du bilan du soir (sans accès au PC : testable seul).
import type { InPlayProposal, TrackedMarket } from '../src/core/learnStore';

/** Un pari tel que l'écrit pronos.mjs (<adlane-server>/pronos/paris/<jour>.json). */
export interface PariPc {
  id: string; match: string; /** 20, 60, ou la minute exacte d'un pari déclenché par le match (but, rouge, domination). */ quand: number; ligue: string; reel: boolean; minute: number; score: string;
  marche: TrackedMarket; annule?: boolean; /** Pari sur un joueur : texte complet (nom compris). */ affirmation?: string; q: string; sens: 'o' | 'n'; prob: number; raison: string; at: string; gagne?: boolean; /** Cote vraiment proposée au moment du pari (agent des cotes). */ cote?: number;
}

const numero = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

/** Texte du pari, dans la forme que l'app sait lire et régler (src/core/dailyReview.ts, settleReprojectedLeg). */
export function selectionDe(b: PariPc, home: string, away: string): string {
  const oui = b.sens === 'o', [quoi, ligne] = b.q.split('>'), cote = oui ? 'Plus' : 'Moins';
  if (b.q === 'dom') return oui ? `Victoire ${home} — 1 (domicile)` : `${home} ne gagne pas (nul ou ${away})`;
  if (b.q === 'ext') return oui ? `Victoire ${away} — 2 (extérieur)` : `${away} ne gagne pas (nul ou ${home})`;
  if (b.q === 'btts') return oui ? 'BTTS (Oui)' : 'BTTS (Non)';
  if (b.q === 'nul') return oui ? 'Match nul — X' : 'Pas de match nul (une équipe gagne)';
  if (quoi.startsWith('egal:')) return oui ? 'Égalisation (le score redevient nul)' : "Pas d'égalisation";
  // Sans « sur le match », le téléphone lit un pari de 1re mi-temps.
  if (quoi === 'corners1') return `${cote} de ${ligne} corners en 1ère mi-temps`;
  if (quoi === 'cartons1') return `${cote} de ${ligne} cartons jaunes en 1ère mi-temps`;
  if (quoi === 'fautes1') return `${cote} de ${ligne} fautes en 1ère mi-temps`;
  if (quoi === 'sot') return `${cote} de ${ligne} tirs cadrés sur le match`;
  if (quoi === 'sotd') return `${cote} de ${ligne} tirs cadrés — ${home} (domicile)`;
  if (quoi === 'sote') return `${cote} de ${ligne} tirs cadrés — ${away} (extérieur)`;
  if (quoi === 'buts') return `${cote} de ${ligne} buts (total match)`;
  if (quoi === 'dom') return `${cote} de ${ligne} but(s) — ${home} (domicile)`;
  if (quoi === 'ext') return `${cote} de ${ligne} but(s) — ${away} (extérieur)`;
  if (quoi.startsWith('tc:') || quoi.startsWith('bu:')) return b.affirmation ?? 'Pari sur un joueur';
  if (quoi.startsWith('prochain:')) { const eq = quoi === 'prochain:dom' ? home : away; return oui ? `Prochain but : ${eq}` : `Prochain but : pas ${eq}`; }
  if (quoi === 'mt') return `${cote} de ${ligne} but(s) en 1ère mi-temps`;
  if (quoi === 'cd') return `${cote} de ${ligne} corners — ${home} (domicile)`;
  if (quoi === 'ce') return `${cote} de ${ligne} corners — ${away} (extérieur)`;
  if (quoi === 'fautes') return `${cote} de ${ligne} fautes sur le match`;
  return `${cote} de ${ligne} ${quoi === 'corners' ? 'corners' : 'cartons jaunes'} sur le match`;
}

export function versApp(b: PariPc): InPlayProposal {
  const nom = b.match.slice(b.match.indexOf('|') + 1), i = nom.indexOf(' - '), home = nom.slice(0, i), away = nom.slice(i + 3);
  return {
    id: `pc-${b.id}`, kind: b.quand <= 45 ? 'minute20' : 'minute60', createdAt: b.at, minute: b.minute, window: `${b.quand}e → fin du match`, combinedProb: b.prob, real: b.reel,
    legs: [{ pc: true, market: b.marche, selection: selectionDe(b, home, away), prob: b.prob, evidence: b.raison, estOdds: b.cote ?? Math.round(100 / b.prob) / 100, ...(b.cote ? { siteOdds: b.cote } : {}), fixtureId: numero(b.match), league: b.ligue, homeTeam: home, awayTeam: away, scoreLabel: b.score, ...(b.annule ? { settled: true, voided: true } : b.gagne == null ? {} : { settled: true, won: b.gagne }) }],
  };
}

export function texteBilan(paris: PariPc[], jour: string): string {
  const ligne = (nom: string, l: PariPc[]) => {
    const r = l.filter((b) => b.gagne != null), g = r.filter((b) => b.gagne).length;
    if (!l.length) return `${nom} : aucun pari`;
    return `${nom} : ${r.length ? `${g} réussis sur ${r.length} (${Math.round((100 * g) / r.length)}%), annoncé ${Math.round((100 * r.reduce((s, b) => s + b.prob, 0)) / r.length)}%` : 'pas encore de résultat'}${l.length > r.length ? `, ${l.length - r.length} en attente` : ''}`;
  };
  return `📊 Bilan du ${jour.split('-').reverse().join('/')}\n\n${ligne('Paris réels', paris.filter((b) => b.reel))}\n${ligne('Entraînement', paris.filter((b) => !b.reel))}`;
}
