// Écran Planning & Propositions du Jour
// Affiche les créneaux chronologiques, compte à rebours T-90, et propositions validées/rejetées

import AsyncStorage from '../core/kvStore';
import React, { useState, useEffect } from 'react';
import { AppState,
  InteractionManager,
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  TextInput,
  RefreshControl,
  SafeAreaView,
  ActivityIndicator,
  Alert
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import { MIN_ESTIMATED_ODDS, WatchedBet, ensureOddsLoaded, estimateProposalOdds, explainOddsMoves, getObservedOddsList, readOddsWatch } from '../core/oddsLearning';
import { userMarkLineAvailable, userMarkLineUnavailable, userMarkMarketOff, userRecordOddsAndLearn, userSaveBet, userSetLegBookOdds } from '../core/serverLink';
import { liveLegContext, proposalDuplicateKey, withdrawProposal } from '../core/inPlayCombos';
import { parseLine } from '../core/oddsLearning';
import { getDailyPlan, checkAndUpdateT90Status, DailyPlan, todayLocalDateString } from '../core/scheduler';
import { pullPcPicks } from '../core/pcPicks';
import { pullPcPlan } from '../core/pcScouting';
import { buildScheduledMatches, ProposedSlip } from '../core/dailyWorkflow';
import { InPlayProposal, readInPlayProposals } from '../core/learnStore';
import { getLineupRefresh, isT90Reached, LineupRefresh } from '../core/lineupRefresh';
import { getAllBets } from '../database/storage';
import { DailyScheduleSlot } from '../types/database';
import { Bet, Market } from '../types';
import { TrackedMarket } from '../core/learnStore';
import { namesLikelyMatch, normalizeTeamName } from '../core/teamNameMatch';
import { LegCounter, LegStatus, checkLegStatuses, combineLegStatuses, liveLegCounter } from '../core/liveBetStatus';
import Hero from '../components/Hero';

export default function DailyPlanScreen() {
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [plan, setPlan] = useState<DailyPlan | null>(null);
  const [proposals, setProposals] = useState<ProposedSlip[]>([]);
  const [matchesMissingOdds, setMatchesMissingOdds] = useState(0);
  const [selectedSlot, setSelectedSlot] = useState<string | null>(null);
  const [inPlayProposals, setInPlayProposals] = useState<InPlayProposal[]>([]);
  /** Date du planning enregistré quand ce n'est pas celui d'aujourd'hui (masqué). */
  const [stalePlanDate, setStalePlanDate] = useState<string | null>(null);
  const [lineupRefreshes, setLineupRefreshes] = useState<Record<string, LineupRefresh | null>>({});
  const [placedBetIds, setPlacedBetIds] = useState<Set<string>>(new Set());
  const [placingId, setPlacingId] = useState<string | null>(null);
  const [stakeInput, setStakeInput] = useState('');
  const [oddsInput, setOddsInput] = useState('');
  /** Saisie d'une cote vue chez le bookmaker, SANS placer le pari (apprentissage des cotes). */
  const [oddsNoteId, setOddsNoteId] = useState<string | null>(null);
  const [oddsNoteInput, setOddsNoteInput] = useState('');
  const [, setOddsVersion] = useState(0);
  /** Paris dont la cote estimée est sous le plancher : en attente qu'elle monte. */
  const [oddsWatch, setOddsWatch] = useState<WatchedBet[]>([]);
  /** Saisie de la ligne minimale réellement proposée (et sa cote) quand la ligne du pari n'existe pas. */
  const [minLineForm, setMinLineForm] = useState<{ id: string; low: string; lowOdds: string; high: string; highOdds: string } | null>(null);
  /** Jambes de combiné signalées « non proposées » par le bookmaker (clé : proposition:numéro de jambe). */
  const [missingLegs, setMissingLegs] = useState<Record<string, boolean>>({});
  const [placing, setPlacing] = useState(false);
  const [proposalStatus, setProposalStatus] = useState<Record<string, LegStatus>>({});
  const [legStatuses, setLegStatuses] = useState<Record<string, LegStatus[]>>({});
  /** Compteur en direct de chaque jambe encore en cours (minute + score / corners / cartons / tirs du joueur). */
  /** Paris dont l'historique des cotes saisies est déplié (replié par défaut pour alléger l'écran). */
  const [expandedOdds, setExpandedOdds] = useState<Set<string>>(new Set());
  const [legCounters, setLegCounters] = useState<Record<string, Array<LegCounter | null>>>({});

  // État de chaque pari (en cours / réussi / perdu) revérifié à chaque
  // actualisation de la liste (toutes les 30 s).
  useEffect(() => {
    let cancelled = false;
    (async () => {
      const entries = await Promise.all(
        inPlayProposals.map(async (p) => [p.id, await checkLegStatuses(p).catch(() => p.legs.map(() => 'pending' as LegStatus))] as const)
      );
      if (cancelled) return;
      setLegStatuses(Object.fromEntries(entries));
      // Compteurs en direct des jambes encore en cours (rafraîchis avec la liste, toutes les 30 s).
      const counters = await Promise.all(
        inPlayProposals.map(async (p) => {
          const statuses = entries.find(([id]) => id === p.id)?.[1] ?? [];
          const day = p.createdAt.slice(0, 10);
          return [p.id, await Promise.all(p.legs.map((l, i) => (statuses[i] === 'pending' ? liveLegCounter(l, day).catch(() => null) : Promise.resolve(null))))] as const;
        })
      );
      if (!cancelled) setLegCounters(Object.fromEntries(counters));
      setProposalStatus(Object.fromEntries(entries.map(([id, statuses]) => [id, combineLegStatuses(statuses)])));
    })();
    return () => {
      cancelled = true;
    };
  }, [inPlayProposals]);

  useEffect(() => {
    // Écran affiché d'abord, données lues juste après (l'ouverture ne reste plus figée).
    InteractionManager.runAfterInteractions(() => {
      loadDailyPlan();
      loadInPlayProposals();
    });
    loadPlacedBets();
    ensureOddsLoaded().then(() => setOddsVersion((v) => v + 1)).catch(() => {});
    AsyncStorage.getItem('@missing_combo_legs').then((raw) => raw && setMissingLegs(JSON.parse(raw))).catch(() => {});

    // Vérifier T-90 toutes les 30 secondes, et relire les alertes mi-temps
    // au même rythme (le moniteur tourne en tâche de fond dans App.tsx).
    const interval = setInterval(() => {
      checkAndUpdateT90Status();
      loadDailyPlan();
      loadInPlayProposals();
    }, 30000);
    // Retour dans l'app : résultats relus tout de suite.
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') void refreshPicks();
    });

    return () => {
      clearInterval(interval);
      sub.remove();
    };
  }, []);

  /** Va chercher les paris et leurs résultats sur le PC, puis les affiche. */
  const refreshPicks = () => pullPcPicks().catch(() => 0).then(loadInPlayProposals);

  const loadPlacedBets = async () => {
    try {
      const bets = await getAllBets();
      setPlacedBetIds(new Set(bets.filter((b) => b.played).map((b) => b.id)));
    } catch (error) {
      console.warn('Paris placés indisponibles:', error);
    }
  };

  const loadInPlayProposals = () => {
    readOddsWatch().then(setOddsWatch).catch(() => {});
    // Journée LOCALE (pas UTC) : après minuit en Algérie, les paris d'hier ne reviennent pas.
    const today = todayLocalDateString();
    // real !== false : les paris fictifs (boucle d'auto-apprentissage, tout
    // l'univers européen) ne sont jamais affichés ici, seulement les vrais
    // paris sur les 5 grands championnats.
    const seen = new Set<string>();
    // Pré-filtre bon marché (date UTC d'hier, d'aujourd'hui ou de demain, pari réel) avant le calcul de la date locale :
    // évite de convertir les dates des ~10 000 paris fictifs toutes les 30 s.
    const near = new Set([-1, 0, 1].map((d) => new Date(Date.now() + d * 86_400_000).toISOString().slice(0, 10)));
    setInPlayProposals(
      readInPlayProposals()
        .filter((p) => p.real !== false && near.has(p.createdAt.slice(0, 10)))
        .filter((p) => todayLocalDateString(new Date(p.createdAt)) === today)
        // Anciens paris créés avant le plancher de cote : cote estimée sous 1.40 et aucune cote saisie → masqués.
        .filter((p) => p.legs.every((l) => l.estOdds != null) || getObservedOddsList(p).length > 0 || estimateProposalOdds(p).odds >= MIN_ESTIMATED_ODDS)
        // Doublons déjà enregistrés (même match, marché, fenêtre, côté) : le plus ancien seul est affiché.
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .filter((p) => {
          const key = proposalDuplicateKey(p);
          if (!key) return true;
          if (seen.has(key)) return false;
          seen.add(key);
          return true;
        })
    );
  };

  // Planning du Jour (solos/combinés pré-match) désactivé : les cotes
  // avant-match ne sont plus jugées rentables (demande explicite). Le
  // planning (créneaux, cotes, buts attendus) reste construit — c'est la
  // base dont dépend le scan en direct 20e/60e minute (voir inPlayCombos.ts)
  // — mais plus aucune proposition solo/combiné n'est générée à partir de lui.
  const loadDailyPlan = async () => {
    try {
      const existing = await getDailyPlan();
      if (existing && existing.date !== todayLocalDateString()) {
        // Planning d'une autre journée (le scan du jour n'a pas encore eu lieu) :
        // jamais affiché comme s'il était celui d'aujourd'hui. Celui du PC est relu.
        setPlan(null);
        setStalePlanDate(existing.date);
        setMatchesMissingOdds(0);
        setProposals([]);
        pullPcPlan().then((p) => { if (p?.date === todayLocalDateString()) void loadDailyPlan(); }).catch(() => {});
      } else if (existing) {
        setStalePlanDate(null);
        setPlan(existing);
        const { skippedNoOdds } = buildScheduledMatches(existing.slots);
        setMatchesMissingOdds(skippedNoOdds);
        setProposals([]);
      }
    } catch (error: any) {
      console.error('Erreur chargement planning:', error.message);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    try {
      await Promise.all([pullPcPlan(), refreshPicks()]);
      await loadDailyPlan();
    } catch (error) {
      console.error('Erreur refresh:', error);
    } finally {
      setRefreshing(false);
    }
  };

  const handleRunMorningScan = async () => {
    setLoading(true);
    try {
      await Promise.all([pullPcPlan(), refreshPicks()]);
      await loadDailyPlan();
    } catch (error) {
      console.error('Erreur scan matinal:', error);
    } finally {
      setLoading(false);
    }
  };

  const getTimeUntilT90 = (kickoffUtc: string): string => {
    const now = new Date();
    const kickoff = new Date(kickoffUtc);
    const t90 = new Date(kickoff.getTime() - 90 * 60 * 1000);
    const diffMs = t90.getTime() - now.getTime();

    if (diffMs <= 0) return 'T-90 atteint';

    const hours = Math.floor(diffMs / (1000 * 60 * 60));
    const minutes = Math.floor((diffMs % (1000 * 60 * 60)) / (1000 * 60));

    if (hours > 0) return `T-90 dans ${hours}h${minutes}`;
    return `T-90 dans ${minutes} min`;
  };

  /**
   * Un pari n'est plaçable qu'une fois le T-90 atteint POUR TOUS ses matchs
   * (un combiné ne porte que sur un seul créneau donc c'est simultané) ET
   * qu'une compo/actu fraîche a été trouvée pour chacun d'eux — jamais avec
   * les seules données du matin.
   */
  const isProposalReadyToPlace = (proposal: ProposedSlip): boolean => {
    return proposal.legs.every((leg) => {
      if (!leg.matchId) return false;
      if (!isT90Reached(leg.kickoff_utc)) return false;
      return Boolean(lineupRefreshes[leg.matchId]);
    });
  };

  /** Marché d'une jambe en direct, dans le vocabulaire des paris enregistrés. */
  const LIVE_MARKET_TO_BET_MARKET: Record<TrackedMarket, Market> = {
    '1X2': '1X2',
    total_buts: 'OU_2_5',
    btts: 'BTTS',
    buts_1ere_mt: '1ere_mi_temps',
    corners: 'corners',
    cartons: 'cards',
    fautes: 'fouls',
    tirs_cadres: 'shots_on_target',
    buts_equipe: 'OU_2_5',
    corners_equipe: 'corners',
    tirs_equipe: 'shots_on_target',
    prochain_but: 'OU_2_5',
    buteur: 'OU_2_5',
    egalisation: '1X2',
    tirs_match: 'shots_on_target',
  };

  /**
   * Enregistre un combo en direct comme pari réellement joué (cote du
   * bookmaker + mise). Identifiant `live-<proposition>` : le bilan
   * (dailyReview.ts) le règle en même temps que la proposition elle-même,
   * avec les mêmes résultats vérifiés (score final, corners/cartons à la 45e).
   */
  const handleConfirmPlaceLiveBet = async (proposal: InPlayProposal) => {
    const stake = Number(stakeInput.replace(',', '.'));
    if (!Number.isFinite(stake) || stake <= 0) {
      Alert.alert('Mise invalide', 'Entre un montant de mise valide avant de confirmer.');
      return;
    }
    const odds = Number(oddsInput.replace(',', '.'));
    if (!Number.isFinite(odds) || odds <= 1) {
      Alert.alert('Cote invalide', 'Entre la cote réelle donnée par ton bookmaker avant de confirmer.');
      return;
    }

    setPlacing(true);
    try {
      const now = new Date().toISOString();
      const bet: Bet = {
        id: `live-${proposal.id}`,
        version: 1,
        date: proposal.createdAt.slice(0, 10),
        creneau_utc: proposal.createdAt,
        creneau_display: new Date(proposal.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }),
        league: proposal.legs.length === 1 ? proposal.legs[0].league : 'Combo en direct',
        legs: proposal.legs.map((leg, index) => ({
          id: `live-${proposal.id}-${index}`,
          match: `${leg.homeTeam} - ${leg.awayTeam}`,
          kickoff_utc: proposal.createdAt,
          league: leg.league,
          market: LIVE_MARKET_TO_BET_MARKET[leg.market],
          selection: leg.selection,
          odds: null,
          oddsSource: 'estimated',
          estimated_prob: leg.prob,
          is_void: false,
          result: 'pending',
        })),
        odds,
        stake,
        excluded_from_pnl: false,
        status: 'pending',
        played: true,
        confiance: Math.round(proposal.combinedProb * 100),
        confidence_level: proposal.combinedProb >= 0.7 ? 'Élevé' : proposal.combinedProb >= 0.55 ? 'Moyen' : 'Faible',
        analysis: `${proposal.window} — ${proposal.legs.map((l) => `${l.selection} (${Math.round(l.prob * 100)}%)`).join(' + ')}`,
        validation_flags: [],
        createdAt: now,
        updatedAt: now,
      };
      await userSaveBet(bet);
      await userSetLegBookOdds(proposal.id, odds);
      await userRecordOddsAndLearn(proposal, odds, await oddsContextOf(proposal)).catch(() => {});
      setPlacedBetIds((prev) => new Set(prev).add(bet.id));
      setPlacingId(null);
      setStakeInput('');
      setOddsInput('');
      Alert.alert('Pari placé', `Enregistré dans le Bilan P&L : cote ${odds}, mise ${stake}. Réglé automatiquement à la fin du match.`);
    } catch (error: any) {
      Alert.alert('Erreur', `Impossible d'enregistrer le pari : ${error.message}`);
    } finally {
      setPlacing(false);
    }
  };

  const handleConfirmPlaceBet = async (proposal: ProposedSlip) => {
    const stake = Number(stakeInput.replace(',', '.'));
    if (!Number.isFinite(stake) || stake <= 0) {
      Alert.alert('Mise invalide', 'Entre un montant de mise valide avant de confirmer.');
      return;
    }

    const odds = Number(oddsInput.replace(',', '.'));
    if (!Number.isFinite(odds) || odds <= 1) {
      Alert.alert('Cote invalide', 'Entre la cote réelle donnée par ton bookmaker avant de confirmer.');
      return;
    }

    setPlacing(true);
    try {
      const bet = {
        ...proposal.sourceBet,
        odds,
        stake,
        played: true,
        status: 'pending' as const,
        excluded_from_pnl: false,
        updatedAt: new Date().toISOString(),
      };
      await userSaveBet(bet);
      setPlacedBetIds((prev) => new Set(prev).add(bet.id));
      setPlacingId(null);
      setStakeInput('');
      setOddsInput('');
      Alert.alert('Pari placé', `Enregistré dans le Bilan P&L avec une cote de ${odds} et une mise de ${stake}.`);
    } catch (error: any) {
      Alert.alert('Erreur', `Impossible d'enregistrer le pari : ${error.message}`);
    } finally {
      setPlacing(false);
    }
  };

  /**
   * Contexte d'une cote saisie : pari simple → minute, score et compteur de la jambe ; combiné → minute du match le plus
   * avancé (sans compteur), pour que la cote du combiné soit datée (« 41e → 4.24 ») et non « ? ».
   */
  const oddsContextOf = async (proposal: InPlayProposal) => {
    const ctxs = await Promise.all(proposal.legs.map((l) => liveLegContext(l).catch(() => null)));
    // Score de chaque match changé depuis la création du pari (« 0-0 » → « 2-1 ») ?
    const scoreChanged = proposal.legs.some((l, i) => {
      const c = ctxs[i];
      const m = /(\d+)\s*-\s*(\d+)/.exec(l.scoreLabel ?? '');
      return !!c?.stats && !!m && (c.stats.goalsHome !== Number(m[1]) || c.stats.goalsAway !== Number(m[2]));
    });
    if (proposal.legs.length === 1) return ctxs[0] ? { ...ctxs[0], scoreChanged } : null;
    const known = ctxs.filter((c): c is NonNullable<typeof c> => !!c);
    if (!known.length) return null;
    const latest = known.reduce((a, b) => (b.minute > a.minute ? b : a));
    const legs = proposal.legs.flatMap((l, i) => {
      const c = ctxs[i];
      return c?.stats ? [{ match: `${l.homeTeam} - ${l.awayTeam}`, selection: l.selection, minute: c.minute, home: c.stats.goalsHome, away: c.stats.goalsAway }] : [];
    });
    return { minute: latest.minute, goalsNow: latest.goalsNow, legs, scoreChanged };
  };

  /** Enregistre la cote vue chez le bookmaker pour ce pari, sans le placer. */
  const handleSaveBookieOdds = async (proposal: InPlayProposal) => {
    const odds = Number(oddsNoteInput.replace(',', '.'));
    if (!Number.isFinite(odds) || odds <= 1) {
      Alert.alert('Cote invalide', 'Entre la cote affichée chez ton bookmaker (supérieure à 1).');
      return;
    }
    // Cote très éloignée de l'estimation (faute de frappe probable : 49.40 au lieu de 4.94) : confirmation avant
    // qu'elle n'entre dans l'apprentissage des cotes.
    // Seulement si aucun but n'a changé la donne depuis la création du pari : sinon un gros écart est normal
    // (Lyon mène 2-1, Juventus menée 0-1 → le combiné passe de 5.5 à 49).
    const est = estimateProposalOdds(proposal).odds;
    const ctxNow = await oddsContextOf(proposal).catch(() => null);
    const prev = getObservedOddsList(proposal).slice(-1)[0];
    const reference = prev && !(ctxNow as any)?.scoreChanged ? prev.odds : est;
    if (!(ctxNow as any)?.scoreChanged && reference > 1 && (odds > reference * 3 || odds < reference / 3)) {
      const ok = await new Promise<boolean>((resolve) =>
        Alert.alert(
          'Cote inhabituelle',
          `Tu as saisi ${odds.toFixed(2)} alors que l'app estimait environ ${est.toFixed(2)}. C'est bien la cote affichée ?`,
          [
            { text: 'Corriger', style: 'cancel', onPress: () => resolve(false) },
            { text: 'Oui, enregistrer', onPress: () => resolve(true) },
          ],
          { cancelable: true, onDismiss: () => resolve(false) }
        )
      );
      if (!ok) return;
    }
    try {
      // Minute, score et compteur au moment de la saisie : la cote du 30e et celle du 67e comptent toutes les deux.
      const context = await oddsContextOf(proposal);
      await userRecordOddsAndLearn(proposal, odds, context);
      await userSetLegBookOdds(proposal.id, odds);
      // La ligne a une cote chez le bookmaker : elle existe.
      const leg = proposal.legs.length === 1 ? proposal.legs[0] : null;
      const parsed = leg ? parseLine(leg.selection) : null;
      if (leg?.projection && parsed) {
        const c = context?.count;
        await userMarkLineAvailable(leg.projection.unit, parsed.line, c ? c.done + c.lambda : leg.projection.expected);
      }
      setOddsNoteId(null);
      setOddsNoteInput('');
      setOddsVersion((v) => v + 1);
      // Cote réelle sous le plancher : le pari n'est pas jouable, il sort des propositions et des statistiques, et revient
      // dès que l'estimation de l'app (ramenée à cet écart) repasse au-dessus du plancher.
      if (odds < MIN_ESTIMATED_ODDS && (await withdrawProposal(proposal, 'cote', { odds, estimated: est }))) {
        loadInPlayProposals();
        Alert.alert('Pari retiré', `Cote ${odds.toFixed(2)} sous ${MIN_ESTIMATED_ODDS.toFixed(2)} : le pari est retiré des statistiques. Il sera reproposé si l'app estime que la cote dépasse ${MIN_ESTIMATED_ODDS.toFixed(2)}.`);
      }
    } catch (error: any) {
      Alert.alert('Erreur', `Impossible d'enregistrer la cote : ${error.message}`);
    }
  };

  /**
   * « Introuvable chez mon bookmaker » : deux cas différents. Soit la LIGNE n'existe pas
   * dans cette situation (l'app affine l'écart appris), soit le MARCHÉ n'est pas proposé
   * du tout pour l'instant (l'app le met de côté 30 min pour ce match, sans toucher aux lignes).
   */
  const handleNotFound = (proposal: InPlayProposal, legIndex = 0) => {
    const leg = proposal.legs[legIndex];
    if (!leg) return;
    const formId = `${proposal.id}:${legIndex}`;
    const parsed = parseLine(leg.selection);
    const key = leg.projection?.unit ?? leg.market;
    // Jambe d'un combiné : elle est aussi marquée sur la carte (combiné à rejouer sans elle).
    const flagLeg = () => {
      if (proposal.legs.length < 2) return;
      setMissingLegs((prev) => {
        const next = { ...prev, [formId]: true };
        AsyncStorage.setItem('@missing_combo_legs', JSON.stringify(next)).catch(() => {});
        return next;
      });
    };
    const marketOff = async () => {
      flagLeg();
      await userMarkMarketOff(leg.fixtureId, key);
      const removed = await withdrawProposal(proposal, 'marche');
      if (removed) loadInPlayProposals();
      Alert.alert('Noté', `Marché mis de côté 30 minutes pour ce match. Les lignes apprises ne changent pas.${removed ? '\nPari retiré des statistiques.' : ''}`);
      setOddsVersion((v) => v + 1);
    };
    const lineMissing = async () => {
      if (!parsed) {
        await marketOff();
        return;
      }
      // La ligne n'existe pas : l'utilisateur donne la ligne minimale réellement proposée et sa cote.
      flagLeg();
      setMinLineForm({ id: formId, low: '', lowOdds: '', high: '', highOdds: '' });
    };
    Alert.alert('Introuvable chez ton bookmaker', 'Que se passe-t-il ?', [
      // Toute jambe qui a une ligne (buts, corners, cartons, fautes, tirs cadrés joueur…), simple ou dans un combiné.
      ...(parsed ? [{ text: "Cette ligne n'existe pas", onPress: () => void lineMissing() }] : []),
      { text: 'Marché non proposé', onPress: () => void marketOff() },
      { text: 'Annuler', style: 'cancel' as const },
    ]);
  };

  /**
   * Enregistre : la ligne du pari n'existe pas. L'utilisateur donne la ligne BASSE (la plus petite) et/ou la
   * ligne HAUTE (la plus grande) que son bookmaker propose, chacune avec sa cote.
   */
  const handleSaveMinLine = async (proposal: InPlayProposal) => {
    const legIndex = Number((minLineForm?.id ?? '').split(':').pop()) || 0;
    const leg = proposal.legs[legIndex];
    const parsed = leg ? parseLine(leg.selection) : null;
    if (!minLineForm || !leg || !parsed) return;
    const num = (v: string) => Number(v.replace(',', '.'));
    const low = minLineForm.low.trim() ? num(minLineForm.low) : null;
    const high = minLineForm.high.trim() ? num(minLineForm.high) : null;
    const lowOdds = minLineForm.lowOdds.trim() ? num(minLineForm.lowOdds) : null;
    const highOdds = minLineForm.highOdds.trim() ? num(minLineForm.highOdds) : null;
    if (low == null && high == null) {
      Alert.alert('Ligne manquante', 'Entre au moins la ligne min ou la ligne max proposée par ton bookmaker (ex. 2.5).');
      return;
    }
    if ((low != null && (!Number.isFinite(low) || low <= 0)) || (high != null && (!Number.isFinite(high) || high <= 0)) || (low != null && high != null && low > high)) {
      Alert.alert('Lignes invalides', 'La ligne min doit être inférieure ou égale à la ligne max (ex. 2.5 et 6.5).');
      return;
    }
    if ((lowOdds != null && (!Number.isFinite(lowOdds) || lowOdds <= 1)) || (highOdds != null && (!Number.isFinite(highOdds) || highOdds <= 1))) {
      Alert.alert('Cote invalide', 'Une cote doit être supérieure à 1.');
      return;
    }
    try {
      const unit = leg.projection?.unit ?? leg.market;
      // Total attendu AU MOMENT de la saisie (situation actuelle du match), sinon celui du pari (ou la ligne elle-même
      // pour un marché sans projection, comme les tirs cadrés d'un joueur).
      const ctx = await liveLegContext(leg).catch(() => null);
      const expected = ctx?.count ? ctx.count.done + ctx.count.lambda : leg.projection?.expected ?? parsed.line;
      // Observations CONTEXTUELLES (situation du moment) : les lignes données existent, celles juste au-delà de
      // tes bornes n'existent pas, et la ligne du pari est notée selon qu'elle tombe dans le menu ou non.
      // Ce n'est pas une règle générale : le menu du bookmaker change avec le match.
      if (low != null) {
        await userMarkLineAvailable(unit, low, expected);
        await userMarkLineUnavailable(unit, low - 1, expected);
      }
      if (high != null) {
        await userMarkLineAvailable(unit, high, expected);
        await userMarkLineUnavailable(unit, high + 1, expected);
      }
      if ((low != null && parsed.line < low) || (high != null && parsed.line > high)) await userMarkLineUnavailable(unit, parsed.line, expected);
      else if (low != null && high != null) await userMarkLineAvailable(unit, parsed.line, expected);
      // Les cotes données sont apprises comme n'importe quelle cote saisie, avec le contexte du moment.
      const learn = async (line: number, odds: number | null, tag: string) => {
        if (odds == null) return;
        const selection = leg.selection.replace(/(plus|moins) de\s+[\d.,]+/i, `$1 de ${line}`);
        const asked = { ...proposal, id: `${proposal.id}#${tag}${legIndex}`, combinedProb: leg.prob, legs: [{ ...leg, selection }] };
        const askedCtx = await liveLegContext(asked.legs[0]).catch(() => null);
        await userRecordOddsAndLearn(asked, odds, askedCtx);
      };
      if (low != null) await learn(low, lowOdds, 'low');
      if (high != null) await learn(high, highOdds, 'high');
      setMinLineForm(null);
      setOddsVersion((v) => v + 1);
      // La ligne du pari n'existe pas : il sort des propositions et des statistiques, sans revenir tant que la ligne reste hors du menu.
      const removed = await withdrawProposal(proposal, 'ligne', { lineMin: low, lineMax: high });
      if (removed) loadInPlayProposals();
      const around = (l: number) => `${l - expected >= 0 ? '+' : ''}${(l - expected).toFixed(1)}`;
      Alert.alert(
        'Noté',
        `Pour ce moment du match${ctx ? ` (${ctx.minute}e minute)` : ''}, total attendu par l'app : ${expected.toFixed(1)}.` +
          (low != null ? `\n${parsed.side === 'under' ? 'Moins' : 'Plus'} de ${low} (ligne min)${lowOdds ? ` à ${lowOdds.toFixed(2)}` : ''} (${around(low)} par rapport au total attendu).` : '') +
          (high != null ? `\n${parsed.side === 'under' ? 'Moins' : 'Plus'} de ${high}${highOdds ? ` à ${highOdds.toFixed(2)}` : ''} (ligne max, ${around(high)}).` : '') +
          (removed ? '\nPari retiré des statistiques.' : '') +
          "\nCes lignes servent à comprendre comment ton bookmaker construit son menu et ses cotes. L'app continue de chercher le marché le plus intéressant."
      );
    } catch (error: any) {
      Alert.alert('Erreur', `Impossible d'enregistrer : ${error.message}`);
    }
  };

  /** Chrono + compteur du pari en direct, avec une barre qui se remplit jusqu'à la ligne. */
  const renderCounter = (c: LegCounter | null | undefined) => {
    if (!c) return null;
    const minute = c.status === 'HT' ? 'Mi-temps' : `${c.minute}'`;
    const target = c.target;
    const ratio = target ? Math.max(0, Math.min(1, c.current / Math.ceil(target))) : null;
    // « Plus de » : vert en approchant de la ligne. « Moins de » : rouge en approchant (la ligne est un plafond).
    const color = ratio == null ? '#F5B83D' : c.side === 'moins' ? (ratio >= 1 ? '#F58A7E' : ratio >= 0.75 ? '#FF9F5A' : '#7BD88F') : ratio >= 1 ? '#7BD88F' : ratio >= 0.75 ? '#FF9F5A' : '#F5B83D';
    return (
      <View style={styles.counterBox}>
        <Text style={styles.counterText}>
          ⏱ {minute} · {c.what} {c.label}
          {target != null ? `  (${c.current} / ${target})` : ''}
        </Text>
        {ratio != null && (
          <View style={styles.counterTrack}>
            <View style={[styles.counterFill, { width: `${Math.round(ratio * 100)}%`, backgroundColor: color }]} />
          </View>
        )}
      </View>
    );
  };

  /** Les mots « moins » et « plus » d'une jambe en rouge et en gras : on ne les confond plus en lisant vite. */
  const emphasize = (text: string) =>
    text.split(/(\bmoins\b|\bplus\b)/i).map((part, i) =>
      /^(moins|plus)$/i.test(part) ? (
        <Text key={i} style={styles.sideWord}>
          {part}
        </Text>
      ) : (
        part
      )
    );

  /** Un pari en direct (simple ou combiné) avec son bouton "Placer". */
  const renderLiveProposal = (proposal: InPlayProposal, showMatch = true) => {
    const played = placedBetIds.has(`live-${proposal.id}`);
    const status = proposalStatus[proposal.id] ?? 'pending';
    // Anciens paris de stratégie pris à la pause et enregistrés « 60e » : minute réelle < 55 → Mi-temps.
    const minuteLabel = proposal.legs[0]?.pc && proposal.minute != null ? `${proposal.minute}e` : proposal.kind === 'halftime' || (proposal.kind === 'minute60' && proposal.minute != null && proposal.minute < 55) ? 'Mi-temps' : proposal.kind === 'minute60' ? '60e' : '20e';
    const confidence = Math.round(proposal.combinedProb * 100);
    const first = proposal.legs[0];
    return (
      <View key={proposal.id} style={styles.liveBetRow}>
        {/* Créneau à plusieurs matchs : le match concerné est nommé (un combiné nomme ses matchs jambe par jambe). */}
        {showMatch && proposal.legs.length === 1 && (
          <Text style={styles.liveBetMatch}>
            {first.homeTeam} - {first.awayTeam}
          </Text>
        )}
        <Text style={styles.liveBetTitle}>
          {minuteLabel} · {proposal.legs.length === 1 ? emphasize(first.selection) : `Combiné ${proposal.legs.length} matchs`} — {confidence}%
        </Text>
        {proposal.legs.length === 1 && renderCounter(legCounters[proposal.id]?.[0])}
        {proposal.legs.some((l) => l.waitForOdds) && (
          <Text style={styles.waitOdds}>
            ⏳ À poser seulement si ta cote atteint {proposal.legs.find((l) => l.waitForOdds)!.waitForOdds!.min.toFixed(2)}
            {proposal.legs.length === 1 ? ` (estimée ${first.waitForOdds!.estimated.toFixed(2)})` : ' sur chaque jambe concernée'} : attends qu'elle monte.
          </Text>
        )}
        {proposal.legs.length > 1 &&
          proposal.legs.map((leg, i) => (
            <View key={i}>
              <Text style={styles.liveBetLeg}>
                {(() => {
                  const st = legStatuses[proposal.id]?.[i];
                  return st === 'won' ? '✅' : st === 'lost' ? '❌' : '⏳';
                })()}{' '}
                {leg.homeTeam} - {leg.awayTeam} : {emphasize(leg.selection)} ({Math.round(leg.prob * 100)}%)
                {leg.waitForOdds ? `  ⏳ cote ≥ ${leg.waitForOdds.min.toFixed(2)}` : ''}
                {missingLegs[`${proposal.id}:${i}`] ? '  ⚠️ non proposée' : ''}
              </Text>
              {renderCounter(legCounters[proposal.id]?.[i])}
              {legStatuses[proposal.id]?.[i] !== 'won' && legStatuses[proposal.id]?.[i] !== 'lost' && !missingLegs[`${proposal.id}:${i}`] && (
                <TouchableOpacity onPress={() => handleNotFound(proposal, i)}>
                  <Text style={styles.legNotFound}>Cette jambe est introuvable chez mon bookmaker</Text>
                </TouchableOpacity>
              )}
            </View>
          ))}
        {proposal.legs.length > 1 && proposal.legs.some((_, i) => missingLegs[`${proposal.id}:${i}`]) && (() => {
          const kept = proposal.legs.filter((_, i) => !missingLegs[`${proposal.id}:${i}`]);
          return (
            <Text style={styles.liveBetLeg}>
              {kept.length >= 2
                ? `⚠️ Combiné à jouer sans la jambe introuvable : ${kept.length} jambes, ${Math.round(kept.reduce((p, l) => p * l.prob, 1) * 100)} % de confiance.`
                : kept.length === 1
                  ? `⚠️ Il ne reste qu'une jambe jouable : ${kept[0].selection} (${Math.round(kept[0].prob * 100)} %), à jouer en simple.`
                  : '⚠️ Plus aucune jambe jouable.'}
            </Text>
          );
        })()}
        <View style={styles.liveBetStatusRow}>
          <Text style={[styles.liveBetBadge, played ? styles.badgePlayed : styles.badgeNotPlayed]}>
            {played ? 'Joué' : 'Non joué'}
          </Text>
          <Text
            style={[
              styles.liveBetBadge,
              status === 'won' ? styles.badgeWon : status === 'lost' ? styles.badgeLost : styles.badgePending,
            ]}
          >
            {status === 'won' ? '✅ Réussi' : status === 'lost' ? '❌ Perdu' : '⏳ En cours'}
          </Text>
          {!played && status === 'pending' && placingId !== `live-${proposal.id}` && (
            <TouchableOpacity
              style={styles.liveBetPlaceButton}
              onPress={() => {
                setOddsInput('');
                setPlacingId(`live-${proposal.id}`);
              }}
            >
              <Text style={styles.placeBetButtonText}>Placer</Text>
            </TouchableOpacity>
          )}
        </View>
        {(() => {
          // Compact par défaut : la dernière cote saisie seulement ; l'historique et les explications s'ouvrent d'un appui.
          const history = getObservedOddsList(proposal);
          const est = estimateProposalOdds(proposal);
          const when = (o: (typeof history)[number]) =>
            o.minute != null ? `${o.minute}e` : new Date(o.ts).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' });
          const last = history[history.length - 1];
          const open = expandedOdds.has(proposal.id);
          const moves = open ? explainOddsMoves(proposal) : [];
          return (
            <View>
              <Text style={styles.liveBetLeg}>
                {last ? `Dernière cote : ${when(last)} → ${last.odds.toFixed(2)} · ` : ''}{proposal.legs.length > 0 && proposal.legs.every((l) => l.siteOdds != null) ? 'cote du site :' : 'cote estimée à la création ≈'} {est.odds.toFixed(2)}
              </Text>
              {history.length > 0 && (
                <TouchableOpacity
                  onPress={() =>
                    setExpandedOdds((prev) => {
                      const next = new Set(prev);
                      if (next.has(proposal.id)) next.delete(proposal.id);
                      else next.add(proposal.id);
                      return next;
                    })
                  }
                >
                  <Text style={[styles.liveBetLeg, { textDecorationLine: 'underline' }]}>
                    {open ? '▾ Masquer l\'historique' : `▸ Historique des cotes (${history.length})`}
                  </Text>
                </TouchableOpacity>
              )}
              {open && (
                <Text style={styles.liveBetLeg}>
                  {history.map((o) => `${when(o)} → ${o.odds.toFixed(2)}`).join(' · ')}
                  {est.observations > 0 ? ` · ${est.observations} cotes apprises` : ''}
                  {moves.map((l) => `\n${l}`).join('')}
                </Text>
              )}
            </View>
          );
        })()}
        <View style={styles.liveBetStatusRow}>
          {oddsNoteId !== proposal.id ? (
            <>
              <TouchableOpacity
                style={styles.liveBetPlaceButton}
                onPress={() => {
                  setOddsNoteInput('');
                  setOddsNoteId(proposal.id);
                }}
              >
                <Text style={styles.placeBetButtonText}>{getObservedOddsList(proposal).length > 0 ? 'Ajouter une cote' : 'Donner la cote'}</Text>
              </TouchableOpacity>
              {proposal.legs.length === 1 ? (
                <TouchableOpacity style={styles.liveBetPlaceButton} onPress={() => handleNotFound(proposal)}>
                  <Text style={styles.placeBetButtonText}>Introuvable</Text>
                </TouchableOpacity>
              ) : null}
            </>
          ) : (
            <View style={styles.placeStakeRow}>
              <TextInput
                style={styles.stakeInput}
                value={oddsNoteInput}
                onChangeText={setOddsNoteInput}
                placeholder="Cote chez ton bookie"
                placeholderTextColor="#8C8376"
                keyboardType="decimal-pad"
                autoFocus
              />
              <TouchableOpacity style={styles.confirmStakeButton} onPress={() => handleSaveBookieOdds(proposal)}>
                <Text style={styles.confirmStakeText}>OK</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.cancelStakeButton} onPress={() => { setOddsNoteId(null); setOddsNoteInput(''); }}>
                <Ionicons name="close" size={16} color="#A39A8C" />
              </TouchableOpacity>
            </View>
          )}
        </View>
        {minLineForm?.id.startsWith(`${proposal.id}:`) && (
          <View>
            {(() => {
              const sideLabel = parseLine(proposal.legs[Number(minLineForm.id.split(':').pop()) || 0].selection)?.side === 'under' ? 'Moins de' : 'Plus de';
              return <Text style={styles.liveBetLeg}>Ton bookmaker, côté « {sideLabel} » : ligne MIN et ligne MAX avec leur cote (une seule suffit) :</Text>;
            })()}
            <View style={styles.placeStakeRow}>
              <TextInput
                style={styles.stakeInput}
                value={minLineForm.low}
                onChangeText={(v) => setMinLineForm({ ...minLineForm, low: v })}
                placeholder={`${parseLine(proposal.legs[Number(minLineForm.id.split(':').pop()) || 0].selection)?.side === 'under' ? 'Moins' : 'Plus'} de MIN (ex 2.5)`}
                placeholderTextColor="#8C8376"
                keyboardType="decimal-pad"
                autoFocus
              />
              <TextInput
                style={styles.stakeInput}
                value={minLineForm.lowOdds}
                onChangeText={(v) => setMinLineForm({ ...minLineForm, lowOdds: v })}
                placeholder="Sa cote"
                placeholderTextColor="#8C8376"
                keyboardType="decimal-pad"
              />
            </View>
            <View style={styles.placeStakeRow}>
              <TextInput
                style={styles.stakeInput}
                value={minLineForm.high}
                onChangeText={(v) => setMinLineForm({ ...minLineForm, high: v })}
                placeholder={`${parseLine(proposal.legs[Number(minLineForm.id.split(':').pop()) || 0].selection)?.side === 'under' ? 'Moins' : 'Plus'} de MAX (ex 6.5)`}
                placeholderTextColor="#8C8376"
                keyboardType="decimal-pad"
              />
              <TextInput
                style={styles.stakeInput}
                value={minLineForm.highOdds}
                onChangeText={(v) => setMinLineForm({ ...minLineForm, highOdds: v })}
                placeholder="Sa cote"
                placeholderTextColor="#8C8376"
                keyboardType="decimal-pad"
              />
              <TouchableOpacity style={styles.confirmStakeButton} onPress={() => handleSaveMinLine(proposal)}>
                <Text style={styles.confirmStakeText}>OK</Text>
              </TouchableOpacity>
              <TouchableOpacity style={styles.cancelStakeButton} onPress={() => setMinLineForm(null)}>
                <Ionicons name="close" size={16} color="#A39A8C" />
              </TouchableOpacity>
            </View>
          </View>
        )}
        {placingId === `live-${proposal.id}` && (
          <View style={styles.placeStakeRow}>
            <TextInput
              style={styles.stakeInput}
              value={oddsInput}
              onChangeText={setOddsInput}
              placeholder="Cote réelle"
              placeholderTextColor="#8C8376"
              keyboardType="decimal-pad"
              autoFocus
            />
            <TextInput
              style={styles.stakeInput}
              value={stakeInput}
              onChangeText={setStakeInput}
              placeholder="Mise (ex: 10)"
              placeholderTextColor="#8C8376"
              keyboardType="decimal-pad"
            />
            <TouchableOpacity
              style={styles.confirmStakeButton}
              disabled={placing}
              onPress={() => handleConfirmPlaceLiveBet(proposal)}
            >
              {placing ? <ActivityIndicator size="small" color="#141210" /> : <Text style={styles.confirmStakeText}>OK</Text>}
            </TouchableOpacity>
            <TouchableOpacity style={styles.cancelStakeButton} onPress={() => { setPlacingId(null); setStakeInput(''); setOddsInput(''); }}>
              <Ionicons name="close" size={16} color="#A39A8C" />
            </TouchableOpacity>
          </View>
        )}
      </View>
    );
  };

  /** Paris en direct rattachés à un créneau : au moins une jambe sur un de ses matchs. */
  const liveProposalsForSlot = (slot: DailyScheduleSlot) =>
    inPlayProposals.filter((p) =>
      p.legs.some((leg) =>
        slot.matches.some(
          (m) =>
            namesLikelyMatch(normalizeTeamName(leg.homeTeam), normalizeTeamName(m.homeTeam)) &&
            namesLikelyMatch(normalizeTeamName(leg.awayTeam), normalizeTeamName(m.awayTeam))
        )
      )
    );

  const renderSlot = (slot: DailyScheduleSlot) => {
    const isSelected = selectedSlot === slot.slotId;
    const slotLive = liveProposalsForSlot(slot);
    const slotProposals = proposals.filter(p =>
      p.legs.some(leg => slot.matches.some(m => leg.match.includes(m.homeTeam)))
    );

    return (
      <View key={slot.slotId} style={styles.slotCard}>
        <TouchableOpacity
          style={styles.slotHeader}
          onPress={() => setSelectedSlot(isSelected ? null : slot.slotId)}
        >
          <View style={styles.slotLeft}>
            <Ionicons
              name="time-outline"
              size={20}
              color={slot.isT90Reached ? '#7BD88F' : '#F5B83D'}
            />
            <Text style={styles.slotTime}>{slot.slotTimeDisplay}</Text>
            <View style={styles.matchCountBadge}>
              <Text style={styles.matchCountText}>{slot.matchesCount} match{slot.matchesCount > 1 ? 's' : ''}</Text>
            </View>
          </View>

          <View style={styles.slotRight}>
            {slot.isT90Reached ? (
              <View style={styles.t90Badge}>
                <Ionicons name="checkmark-circle" size={16} color="#7BD88F" />
                <Text style={styles.t90Text}>T-90 ✓</Text>
              </View>
            ) : (
              <Text style={styles.countdownText}>{getTimeUntilT90(slot.slotKickoffUtc)}</Text>
            )}
            <Ionicons
              name={isSelected ? 'chevron-up' : 'chevron-down'}
              size={20}
              color="#A39A8C"
            />
          </View>
        </TouchableOpacity>

        {slotLive.length > 0 && !isSelected && (
          <TouchableOpacity onPress={() => setSelectedSlot(slot.slotId)}>
            <Text style={styles.slotLiveSummary}>
              ⚡ {slotLive.length} pari{slotLive.length > 1 ? 's' : ''} en direct
              {(() => {
                const won = slotLive.filter((p) => proposalStatus[p.id] === 'won').length;
                const lost = slotLive.filter((p) => proposalStatus[p.id] === 'lost').length;
                const pending = slotLive.length - won - lost;
                return ` · ${won} ✅ · ${lost} ❌ · ${pending} ⏳`;
              })()}
              {' '}— touche pour voir
            </Text>
          </TouchableOpacity>
        )}

        {slotLive.length > 0 && isSelected && (
          <View style={[styles.halftimeAlertsBox, styles.slotLiveBox]}>
            <View style={styles.halftimeAlertsHeader}>
              <Ionicons name="flash" size={18} color="#B9A4FF" />
              <Text style={styles.halftimeAlertsTitle}>Paris en direct ({slotLive.length})</Text>
            </View>
            {slotLive.map((p) => renderLiveProposal(p, slot.matches.length > 1))}
          </View>
        )}

        {isSelected && (() => {
          const waiting = oddsWatch.filter((w) =>
            slot.matches.some(
              (m) =>
                namesLikelyMatch(normalizeTeamName(w.homeTeam), normalizeTeamName(m.homeTeam)) &&
                namesLikelyMatch(normalizeTeamName(w.awayTeam), normalizeTeamName(m.awayTeam))
            )
          );
          return waiting.length > 0 ? (
            <View style={[styles.halftimeAlertsBox, styles.slotLiveBox]}>
              <Text style={styles.liveBetLeg}>⏳ En attente d'une cote ≥ {MIN_ESTIMATED_ODDS.toFixed(2)} (proposés dès que la cote monte) :</Text>
              {waiting.map((w, i) => (
                <Text key={i} style={styles.liveBetLeg}>
                  {slot.matches.length > 1 ? `${w.homeTeam} - ${w.awayTeam} : ` : ''}
                  {emphasize(w.selection)} ({Math.round(w.prob * 100)}%) · cote estimée {w.estimatedOdds.toFixed(2)}
                </Text>
              ))}
            </View>
          ) : null;
        })()}

        {isSelected && (
          <View style={styles.slotContent}>
            {/* Liste des matchs */}
            {slot.matches.map((match, idx) => (
              <View key={idx} style={styles.matchRow}>
                <Text style={styles.matchFlag}>{match.flag}</Text>
                <Text style={styles.matchText}>
                  {match.homeTeam} vs {match.awayTeam}
                </Text>
              </View>
            ))}

            {/* Propositions si T-90 atteint */}
            {slotProposals.length > 0 && (
              <View style={styles.proposalsSection}>
                <Text style={styles.proposalsTitle}>💡 Propositions Générées :</Text>
                {slotProposals.map((prop, idx) => (
                  <View
                    key={idx}
                    style={[
                      styles.proposalCard,
                      prop.validation.valid ? styles.proposalValid : styles.proposalRejected
                    ]}
                  >
                    <View style={styles.proposalHeader}>
                      <View style={styles.proposalTypeTag}>
                        <Text style={styles.proposalTypeText}>
                          {prop.type === 'solo' ? '🎯 SOLO' : '🔗 COMBINÉ'}
                        </Text>
                      </View>
                      <View style={[
                        styles.validationBadge,
                        prop.validation.valid ? styles.validBadge : styles.rejectedBadge
                      ]}>
                        <Ionicons
                          name={prop.validation.valid ? 'checkmark-circle' : 'close-circle'}
                          size={14}
                          color={prop.validation.valid ? '#7BD88F' : '#F58A7E'}
                        />
                        <Text style={[
                          styles.validationText,
                          prop.validation.valid ? styles.validText : styles.rejectedText
                        ]}>
                          {prop.validation.valid ? 'Validé' : 'Rejeté'}
                        </Text>
                      </View>
                    </View>

                    {(() => {
                      const hasEstimatedOdds = prop.legs.some((leg) => leg.oddsSource === 'estimated');
                      const legLines = prop.legs.map((leg) => {
                        const oddsPart = leg.oddsSource === 'market' && leg.odds
                          ? `cote ${leg.odds.toFixed(2)}`
                          : 'cote à compléter (pas de marché publié)';
                        return `• ${leg.match} — ${leg.selection} (${(leg.estimated_prob! * 100).toFixed(1)}% — ${oddsPart})`;
                      });

                      return (
                        <>
                          <Text style={styles.proposalTitle}>{prop.title}</Text>
                          <Text style={styles.proposalOdds}>
                            {hasEstimatedOdds
                              ? `Cote estimée : ${prop.totalOdds.toFixed(2)} (au moins une jambe sans cote de marché — ajuste avec la cote réelle de ton bookmaker)`
                              : `Cote : ${prop.totalOdds.toFixed(2)}`}
                          </Text>
                          <Text style={styles.proposalAnalysis}>{prop.analysis}</Text>

                          {/* Bloc sélectionnable en un seul Text : copiable directement (appui long) */}
                          <Text style={styles.legText} selectable>
                            {legLines.join('\n')}
                          </Text>
                        </>
                      );
                    })()}

                    {/* Alertes et blocages */}
                    {prop.validation.blockers.length > 0 && (
                      <View style={styles.blockersBox}>
                        {prop.validation.blockers.map((block, bIdx) => (
                          <View key={bIdx} style={styles.blockerRow}>
                            <Ionicons name="alert-circle" size={12} color="#F58A7E" />
                            <Text style={styles.blockerText}>{block}</Text>
                          </View>
                        ))}
                      </View>
                    )}

                    {prop.validation.warnings.length > 0 && (
                      <View style={styles.warningsBox}>
                        {prop.validation.warnings.map((warn, wIdx) => (
                          <View key={wIdx} style={styles.warningRow}>
                            <Ionicons name="warning" size={12} color="#FF9F5A" />
                            <Text style={styles.warningText}>{warn}</Text>
                          </View>
                        ))}
                      </View>
                    )}

                    {prop.validation.valid && (() => {
                      const alreadyPlaced = placedBetIds.has(prop.sourceBet.id);
                      const ready = isProposalReadyToPlace(prop);

                      if (alreadyPlaced) {
                        return (
                          <View style={styles.placedBadge}>
                            <Ionicons name="checkmark-done-circle" size={14} color="#7BD88F" />
                            <Text style={styles.placedBadgeText}>Pari placé — dans le Bilan P&L</Text>
                          </View>
                        );
                      }

                      if (!ready) {
                        return (
                          <Text style={styles.placeLockedText}>
                            🔒 Placement disponible à T-90, une fois les dernières compos/actus vérifiées.
                          </Text>
                        );
                      }

                      if (placingId === prop.id) {
                        return (
                          <View style={styles.placeStakeRow}>
                            <TextInput
                              style={styles.stakeInput}
                              value={oddsInput}
                              onChangeText={setOddsInput}
                              placeholder="Cote réelle"
                              placeholderTextColor="#8C8376"
                              keyboardType="decimal-pad"
                              autoFocus
                            />
                            <TextInput
                              style={styles.stakeInput}
                              value={stakeInput}
                              onChangeText={setStakeInput}
                              placeholder="Mise (ex: 10)"
                              placeholderTextColor="#8C8376"
                              keyboardType="decimal-pad"
                            />
                            <TouchableOpacity
                              style={styles.confirmStakeButton}
                              disabled={placing}
                              onPress={() => handleConfirmPlaceBet(prop)}
                            >
                              {placing ? <ActivityIndicator size="small" color="#141210" /> : <Text style={styles.confirmStakeText}>OK</Text>}
                            </TouchableOpacity>
                            <TouchableOpacity style={styles.cancelStakeButton} onPress={() => { setPlacingId(null); setStakeInput(''); setOddsInput(''); }}>
                              <Ionicons name="close" size={16} color="#A39A8C" />
                            </TouchableOpacity>
                          </View>
                        );
                      }

                      return (
                        <TouchableOpacity
                          style={styles.placeBetButton}
                          onPress={() => {
                            const hasEstimatedOdds = prop.legs.some((leg) => leg.oddsSource === 'estimated');
                            setOddsInput(hasEstimatedOdds ? '' : prop.totalOdds.toFixed(2));
                            setPlacingId(prop.id);
                          }}
                        >
                          <Ionicons name="checkmark-circle-outline" size={16} color="#141210" />
                          <Text style={styles.placeBetButtonText}>Placer ce pari</Text>
                        </TouchableOpacity>
                      );
                    })()}
                  </View>
                ))}
              </View>
            )}
          </View>
        )}
      </View>
    );
  };

  const orphanLive = inPlayProposals.filter((p) => !(plan?.slots ?? []).some((slot) => liveProposalsForSlot(slot).includes(p)));

  return (
    <SafeAreaView style={styles.container}>
      <Hero
        title="Planning & Créneaux du Jour"
        value={plan ? String(plan.totalMatches) : undefined}
        caption={plan ? `matchs • ${plan.slots.length} créneaux` : 'Chargement...'}
      />

      <TouchableOpacity style={styles.scanButton} onPress={handleRunMorningScan} disabled={loading}>
        {loading ? (
          <ActivityIndicator color="#141210" />
        ) : (
          <>
            <Ionicons name="refresh" size={18} color="#141210" />
            <Text style={styles.scanButtonText}>Lancer le Scan Matinal</Text>
          </>
        )}
      </TouchableOpacity>

      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={handleRefresh} tintColor="#F5B83D" />}
      >

        <Text style={styles.infoLine}>
          ℹ️ Pronostics en direct (20e / 60e) dans chaque créneau
          {matchesMissingOdds > 0 ? ` · ${matchesMissingOdds} match${matchesMissingOdds > 1 ? 's' : ''} sans cotes (xG estimés par l'IA)` : ''}
        </Text>

        {orphanLive.length > 0 && (
          <View style={styles.halftimeAlertsBox}>
            <View style={styles.halftimeAlertsHeader}>
              <Ionicons name="flash" size={18} color="#B9A4FF" />
              <Text style={styles.halftimeAlertsTitle}>Autres paris en direct ({orphanLive.length})</Text>
            </View>
            {orphanLive.map((p) => renderLiveProposal(p, true))}
          </View>
        )}

        {plan && plan.slots.length > 0 ? (
          plan.slots.map(renderSlot)
        ) : (
          <View style={styles.emptyState}>
            <Ionicons name="calendar-outline" size={64} color="#8C8376" />
            <Text style={styles.emptyText}>{stalePlanDate ? "Le planning d'aujourd'hui n'est pas encore généré" : "Aucun match programmé aujourd'hui"}</Text>
            <Text style={styles.emptySubText}>
              {stalePlanDate ? `Le planning du ${stalePlanDate} est masqué. Tire pour actualiser ou lance le scan matinal.` : 'Lance le scan matinal pour détecter les matchs'}
            </Text>
          </View>
        )}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  counterBox: { marginTop: 4, marginBottom: 4 },
  counterText: { color: '#F5EFE6', fontSize: 13, fontWeight: '600' },
  counterTrack: { height: 6, borderRadius: 3, backgroundColor: '#2E2A24', marginTop: 4, overflow: 'hidden' },
  counterFill: { height: 6, borderRadius: 3 },
  container: {
    flex: 1,
    backgroundColor: '#141210',
  },
  header: {
    padding: 16,
    paddingBottom: 8,
  },
  title: {
    fontSize: 24,
    fontWeight: 'bold',
    color: '#F5EFE6',
  },
  subtitle: {
    fontSize: 13,
    color: '#A39A8C',
    marginTop: 2,
  },
  scanButton: {
    minHeight: 48,
    backgroundColor: '#F5B83D',
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginHorizontal: 16,
    padding: 12,
    borderRadius: 8,
    gap: 8,
    marginBottom: 16,
  },
  scanButtonText: {
    color: '#141210',
    fontWeight: 'bold',
    fontSize: 14,
  },
  scrollContent: {
    padding: 16,
    paddingTop: 0,
    paddingBottom: 40,
  },
  slotCard: {
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#3A352D',
    overflow: 'hidden',
  },
  slotHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    padding: 14,
  },
  slotLeft: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 10,
    flex: 1,
  },
  slotTime: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#F5EFE6',
  },
  matchCountBadge: {
    backgroundColor: '#2E2A24',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 6,
  },
  matchCountText: {
    fontSize: 12,
    color: '#D9D2C6',
    fontWeight: '600',
  },
  slotRight: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  t90Badge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    backgroundColor: 'rgba(16, 185, 129, 0.1)',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
  },
  t90Text: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#7BD88F',
  },
  countdownText: {
    fontSize: 12,
    color: '#F5B83D',
    fontWeight: '600',
  },
  slotContent: {
    borderTopWidth: 1,
    borderColor: '#3A352D',
    padding: 14,
  },
  matchRow: {
    flexDirection: 'row',
    alignItems: 'center',
    marginBottom: 8,
    gap: 8,
  },
  matchFlag: {
    fontSize: 16,
  },
  matchText: {
    fontSize: 13,
    color: '#D9D2C6',
    flex: 1,
  },
  proposalsSection: {
    marginTop: 12,
    paddingTop: 12,
    borderTopWidth: 1,
    borderColor: '#3A352D',
  },
  proposalsTitle: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#F5EFE6',
    marginBottom: 10,
  },
  proposalCard: {
    padding: 12,
    borderRadius: 8,
    marginBottom: 10,
    borderWidth: 1,
  },
  proposalValid: {
    backgroundColor: 'rgba(16, 185, 129, 0.05)',
    borderColor: '#7BD88F',
  },
  proposalRejected: {
    backgroundColor: 'rgba(239, 68, 68, 0.05)',
    borderColor: '#F58A7E',
  },
  proposalHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 8,
  },
  proposalTypeTag: {
    backgroundColor: '#2E2A24',
    paddingHorizontal: 8,
    paddingVertical: 3,
    borderRadius: 4,
  },
  proposalTypeText: {
    fontSize: 12,
    color: '#141210',
    fontWeight: 'bold',
  },
  validationBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 4,
    paddingHorizontal: 6,
    paddingVertical: 3,
    borderRadius: 4,
  },
  validBadge: {
    backgroundColor: 'rgba(16, 185, 129, 0.15)',
  },
  rejectedBadge: {
    backgroundColor: 'rgba(239, 68, 68, 0.15)',
  },
  validationText: {
    fontSize: 12,
    fontWeight: 'bold',
  },
  validText: {
    color: '#7BD88F',
  },
  rejectedText: {
    color: '#F58A7E',
  },
  proposalTitle: {
    fontSize: 13,
    fontWeight: 'bold',
    color: '#F5EFE6',
    marginBottom: 4,
  },
  proposalOdds: {
    fontSize: 12,
    color: '#A39A8C',
    marginBottom: 6,
  },
  proposalAnalysis: {
    fontSize: 12,
    color: '#A39A8C',
    fontStyle: 'italic',
    marginBottom: 8,
  },
  legText: {
    fontSize: 12,
    color: '#D9D2C6',
    marginBottom: 3,
  },
  blockersBox: {
    marginTop: 8,
    padding: 8,
    backgroundColor: 'rgba(239, 68, 68, 0.1)',
    borderRadius: 4,
  },
  blockerRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  blockerText: {
    fontSize: 12,
    color: '#F58A7E',
    fontWeight: '600',
    flex: 1,
  },
  warningsBox: {
    marginTop: 8,
    padding: 8,
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderRadius: 4,
  },
  warningRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginBottom: 4,
  },
  warningText: {
    fontSize: 12,
    color: '#FF9F5A',
    fontWeight: '600',
    flex: 1,
  },
  placeLockedText: {
    marginTop: 10,
    fontSize: 12,
    color: '#8C8376',
    fontStyle: 'italic',
  },
  placeBetButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    marginTop: 10,
    backgroundColor: '#7BD88F',
    borderRadius: 8,
    paddingVertical: 10,
  },
  placeBetButtonText: {
    color: '#141210',
    fontWeight: 'bold',
    fontSize: 13,
  },
  placedBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 6,
    marginTop: 10,
    paddingVertical: 8,
  },
  placedBadgeText: {
    color: '#7BD88F',
    fontSize: 12,
    fontWeight: '600',
  },
  placeStakeRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginTop: 10,
  },
  stakeInput: {
    flex: 1,
    backgroundColor: '#141210',
    borderRadius: 8,
    borderWidth: 1,
    borderColor: '#3A352D',
    paddingHorizontal: 12,
    paddingVertical: 8,
    color: '#F5EFE6',
    fontSize: 13,
  },
  confirmStakeButton: {
    minHeight: 48,
    backgroundColor: '#7BD88F',
    borderRadius: 8,
    paddingHorizontal: 16,
    paddingVertical: 9,
  },
  confirmStakeText: {
    color: '#141210',
    fontWeight: 'bold',
    fontSize: 13,
  },
  cancelStakeButton: {
    minHeight: 48,
    padding: 8,
  },
  emptyState: {
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 60,
  },
  emptyText: {
    fontSize: 16,
    fontWeight: 'bold',
    color: '#A39A8C',
    marginTop: 16,
  },
  emptySubText: {
    fontSize: 13,
    color: '#8C8376',
    marginTop: 4,
  },
  liveBetRow: {
    paddingVertical: 8,
    borderTopWidth: 1,
    borderTopColor: 'rgba(167, 139, 250, 0.2)',
  },
  waitOdds: {
    fontSize: 12,
    color: '#FF9F5A',
    marginBottom: 2,
  },
  legNotFound: {
    fontSize: 12,
    color: '#B9A4FF',
    textDecorationLine: 'underline',
    marginLeft: 22,
    marginBottom: 4,
  },
  liveBetMatch: {
    fontSize: 12,
    fontWeight: '700',
    color: '#B9A4FF',
    marginBottom: 2,
  },
  liveBetTitle: { color: '#B9A4FF', fontSize: 14, fontWeight: '600' },
  sideWord: { color: '#F58A7E', fontWeight: '800' },
  liveBetLeg: { color: '#B9A4FF', fontSize: 12, marginTop: 2 },
  liveBetStatusRow: { flexDirection: 'row', alignItems: 'center', gap: 8, marginTop: 6, flexWrap: 'wrap' },
  liveBetBadge: { fontSize: 12, fontWeight: '600', paddingHorizontal: 8, paddingVertical: 3, borderRadius: 8, overflow: 'hidden' },
  badgePlayed: { backgroundColor: 'rgba(59,130,246,0.25)', color: '#F5B83D' },
  badgeNotPlayed: { backgroundColor: 'rgba(100,116,139,0.25)', color: '#D9D2C6' },
  badgeWon: { backgroundColor: 'rgba(16,185,129,0.25)', color: '#7BD88F' },
  badgeLost: { backgroundColor: 'rgba(239,68,68,0.25)', color: '#F58A7E' },
  badgePending: { backgroundColor: 'rgba(245,158,11,0.2)', color: '#FF9F5A' },
  liveBetPlaceButton: { minHeight: 48, justifyContent: 'center', backgroundColor: '#7BD88F', paddingHorizontal: 12, paddingVertical: 4, borderRadius: 8, marginLeft: 'auto' },
  slotLiveSummary: {
    color: '#B9A4FF',
    fontSize: 13,
    fontWeight: '600',
    paddingHorizontal: 16,
    paddingBottom: 12,
  },
  slotLiveBox: {
    marginHorizontal: 12,
    marginBottom: 12,
  },
  infoLine: {
    color: '#A39A8C',
    fontSize: 12,
    marginBottom: 10,
  },
  oddsWarningBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 10,
    backgroundColor: 'rgba(245, 158, 11, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(245, 158, 11, 0.35)',
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  oddsWarningText: {
    flex: 1,
    color: '#FF9F5A',
    fontSize: 12,
    lineHeight: 18,
  },
  halftimeAlertsBox: {
    backgroundColor: 'rgba(167, 139, 250, 0.1)',
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.35)',
    borderRadius: 10,
    padding: 12,
    marginBottom: 12,
  },
  halftimeAlertsHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 8,
  },
  halftimeAlertsTitle: {
    color: '#B9A4FF',
    fontSize: 13,
    fontWeight: 'bold',
  },
  halftimeAlertRow: {
    paddingVertical: 6,
    borderTopWidth: 1,
    borderTopColor: 'rgba(167, 139, 250, 0.2)',
  },
  halftimeAlertMatch: {
    color: '#F5EFE6',
    fontSize: 13,
    fontWeight: '600',
  },
  halftimeAlertWindow: {
    color: '#B9A4FF',
    fontSize: 12,
    fontWeight: '600',
    marginTop: 2,
  },
  halftimeAlertSelection: {
    color: '#B9A4FF',
    fontSize: 12,
    marginTop: 2,
    lineHeight: 15,
  },
});
