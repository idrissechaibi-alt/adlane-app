// Écran Rapports & Évolution IA
// Affiche la calibration des marchés, les leçons apprises, et génère les rapports quotidiens

import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TouchableOpacity,
  SafeAreaView,
  ActivityIndicator,
  Alert
} from 'react-native';
import { AppState, Dimensions, InteractionManager, Linking } from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import MarketTrendChart from '../components/MarketTrendChart';
import { MarketDayPoint, TRACKED_MARKETS, TrackedMarket, marketLabel, readInPlayProposals, readMarketSeries, readMarketSeriesReal, readMarketSeriesFictional, readCumulativeCounts, readPaperBets, readAccuracySnapshots } from '../core/learnStore';
import { getAllBets, getAllLessons, getDailyReports } from '../database/storage';
import { MarketStat, marketStats, pcCounter } from '../core/calibration';
import { LegExplanation, Pattern, describePattern, getPatterns, patternStatus, readExplanations } from '../core/patternEngine';
import { generateImprovementReport } from '../core/reporter';
import { Lesson, Bet, DailyReport } from '../types';
import { useIsFocused } from '@react-navigation/native';
import { sendTelegramMessage } from '../core/telegram';
import { loadOmnirouteConfig } from '../core/focusEnrichment';
import { getWebCapableRoutes } from '../core/llmRouter';
import { getHubStatus } from '../api/footballDataAPIs/liveDataHub';
import { ensureDeltaSamplesLoaded } from '../core/deltaLearning';
import { getRecentSearchSource, probeAnySearch } from '../core/webSearch';
import { getComboProgress } from '../core/comboTrainer';
import { getAgentLearningDigest, getAccuracyTrend, AccuracyTrend, buildMarketDayPointsFromPaperBets, buildLearningReport } from '../core/autoLearn';
import Hero from '../components/Hero';

export default function EvolutionScreen() {
  const isFocused = useIsFocused();
  const [stats, setStats] = useState<(ReturnType<typeof marketStats> & { pc: ReturnType<typeof pcCounter> }) | null>(null);
  const [lessons, setLessons] = useState<Lesson[]>([]);
  const [bets, setBets] = useState<Bet[]>([]);
  const [loading, setLoading] = useState(true);
  const [patterns, setPatterns] = useState<Pattern[]>([]);
  const [patternInfo, setPatternInfo] = useState<{ matches: number; validated: number; realReady: number } | null>(null);
  const [explanations, setExplanations] = useState<LegExplanation[]>([]);
  const [selectedTab, setSelectedTab] = useState<'courbes' | 'calibration' | 'lessons' | 'report'>('courbes');
  const [marketSeries, setMarketSeries] = useState<MarketDayPoint[]>([]);
  /** Séries séparées réel/fictif — comparaison visuelle des deux pipelines
   * (voir learnStore.ts) ; marketSeries (combiné) reste utilisé uniquement
   * pour dater le dernier bilan effectué. */
  const [marketSeriesReal, setMarketSeriesReal] = useState<MarketDayPoint[]>([]);
  /** Taux d'erreur actuel + évolution vs hier — calculé sur les paris papier
   * (toujours fiable), pas sur les courbes par marché (qui dépendent du
   * règlement des scores finaux et peuvent rester vides plus longtemps). */
  const [accuracyTrend, setAccuracyTrend] = useState<AccuracyTrend | null>(null);
  /** Entraînement du fictif aux combinés (règle : plus de 65 % sur 500 combinés) et combinés réels déjà joués. */
  const [comboInfo, setComboInfo] = useState<{ progress: Awaited<ReturnType<typeof getComboProgress>>; real: { settled: number; won: number } } | null>(null);
  const [marketSeriesFictional, setMarketSeriesFictional] = useState<MarketDayPoint[]>([]);
  /** Dérivée des paris papier déjà réglés (voir autoLearn.ts) — comble les
   * courbes (buts 1ère mi-temps/corners/cartons/fautes) avec un échantillon
   * déjà conséquent et fiable, sans attendre le système à checkpoints
   * (marketSeriesFictional) qui reste jeune après sa remise en état. Ne
   * remplace jamais un point déjà présent côté checkpoints, ne fait que
   * combler les dates manquantes (voir fictionalPointsFor plus bas). */
  const [paperBetDayPoints, setPaperBetDayPoints] = useState<MarketDayPoint[]>([]);
  const [paperBetsSummary, setPaperBetsSummary] = useState<{ total: number; settled: number; matches: number; won: number } | null>(null);
  const [dailyReports, setDailyReports] = useState<DailyReport[]>([]);
  /** Paris annulés (toujours sans verdict 48 h après : stat introuvable), exclus des courbes et de la calibration. */
  const [voidedCount, setVoidedCount] = useState<{ fictional: number; real: number; total: number } | null>(null);
  /** Modèles avec accès internet vérifié (llmRouter) : null = pas encore chargé. */
  const [webCapableModels, setWebCapableModels] = useState<string[] | null>(null);
  /** Fournisseurs dont l'API de recherche web (OmniRoute /v1/search) répond. */
  const [searchProviders, setSearchProviders] = useState<string[]>([]);

  const [liveSources, setLiveSources] = useState<Awaited<ReturnType<typeof getHubStatus>>>({});

  const refreshWebAccess = async () => {
    try {
      setLiveSources(await getHubStatus());
    } catch {
      /* statut SofaScore indisponible */
    }
    try {
      const config = await loadOmnirouteConfig();
      if (!config) {
        setWebCapableModels([]);
        setSearchProviders([]);
        return;
      }
      const source = (await getRecentSearchSource()) ?? (await probeAnySearch(config));
      setSearchProviders(source ? [source] : []);
      setWebCapableModels(await getWebCapableRoutes(config));
    } catch {
      setWebCapableModels([]);
    }
  };

  /** Voyant accès internet du pipe fictif : vert si au moins un modèle a
   * prouvé son accès au web, rouge sinon (le pipe fictif ne peut alors ni
   * relever les matchs en direct, ni régler ses paris). */
  const renderWebAccessIndicator = () => {
    if (webCapableModels == null) return null;
    const ok = webCapableModels.length > 0 || searchProviders.length > 0;
    const parts = [
      ...(searchProviders.length > 0 ? [`tous les modèles cherchent via ${searchProviders.join(', ')}`] : []),
      ...(webCapableModels.length > 0
        ? [`${webCapableModels.length} modèle${webCapableModels.length > 1 ? 's' : ''} qui cherche${webCapableModels.length > 1 ? 'nt' : ''} lui-même (${webCapableModels.slice(0, 3).map((m) => m.split(' · ').pop()).join(', ')}${webCapableModels.length > 3 ? '…' : ''})`]
        : []),
    ];
    const sourceNames = Object.keys(liveSources);
    const sourcesOk = sourceNames.filter((n) => liveSources[n].ok);
    const liveOk = sourcesOk.length > 0;
    return (
      <View>
        <View style={styles.webAccessRow}>
          <View style={[styles.webAccessDot, { backgroundColor: ok ? '#7BD88F' : '#F58A7E' }]} />
          <Text style={styles.webAccessText}>
            {ok
              ? `Accès internet : ${parts.join(' + ')}`
              : "Pas d'accès internet : aucune source de recherche ne répond (OmniRoute, Gemini, Google Actualités, DuckDuckGo) et aucun modèle vérifié."}
          </Text>
        </View>
        <View style={styles.webAccessRow}>
          <View style={[styles.webAccessDot, { backgroundColor: liveOk ? '#7BD88F' : '#F58A7E' }]} />
          <Text style={styles.webAccessText}>
            {liveOk
              ? `Données live : ${sourcesOk.length}/${sourceNames.length} sources (${sourcesOk.map((n) => `${n} ${liveSources[n].count ?? 0}`).join(', ')})`
              : sourceNames.length === 0
                ? 'Données live : pas encore relevées (premier scan en attente)'
                : 'Données live injoignables : le pipe fictif utilise les fournisseurs IA'}
          </Text>
        </View>
      </View>
    );
  };

  const refreshLiveCounters = () => {
    void refreshWebAccess();
    try {
      const bets = readPaperBets();
      const cum = readCumulativeCounts('paper');
      setPaperBetsSummary({
        total: Math.max(bets.length, cum?.total ?? 0),
        settled: Math.max(bets.filter((b) => b.settled).length, cum?.settled ?? 0),
        matches: Math.max(new Set(bets.map((b) => b.fixtureId)).size, cum?.matches ?? 0),
        won: Math.max(bets.filter((b) => b.settled && b.won).length, cum?.won ?? 0),
      });
      setPaperBetDayPoints(buildMarketDayPointsFromPaperBets(bets));
    } catch (error) {
      console.warn('Paris fictifs indisponibles:', error);
    }
    getAllBets()
      .then((all) => {
        const proposals = readInPlayProposals();
        setStats({ ...marketStats(all, proposals), pc: pcCounter(proposals) });
      })
      .catch((error) => console.warn('Stats par marché indisponibles:', error));
    try {
      const allProps = readInPlayProposals();
      const legs = allProps.flatMap((p) => p.legs.map((l) => ({ l, real: p.real !== false })));
      setVoidedCount({
        fictional: legs.filter((x) => !x.real && x.l.voided).length,
        real: legs.filter((x) => x.real && x.l.voided).length,
        total: legs.length,
      });
    } catch (error) {
      console.warn('Compteur de paris annulés indisponible:', error);
    }
  };

  useEffect(() => {
    if (!isFocused) return;
    // Écran affiché d'abord, calculs (des milliers de paris) juste après : l'onglet s'ouvre sans attendre.
    const task = InteractionManager.runAfterInteractions(() => {
      void loadData();
      try {
        setMarketSeries(readMarketSeries());
        setMarketSeriesReal(readMarketSeriesReal());
        setMarketSeriesFictional(readMarketSeriesFictional());
      } catch (error) {
        console.warn('Série des marchés indisponible:', error);
      }
      void (async () => {
        try {
          const progress = await getComboProgress();
          const combos = readInPlayProposals().filter((p) => p.real !== false && p.legs.length > 1 && p.legs.every((l) => l.settled && !l.voided));
          setComboInfo({ progress, real: { settled: combos.length, won: combos.filter((p) => p.legs.every((l) => l.won)).length } });
        } catch (error) {
          console.warn('Suivi des combinés indisponible:', error);
        }
      })();
      try {
        setAccuracyTrend(getAccuracyTrend());
      } catch (error) {
        console.warn('Taux d\'erreur indisponible:', error);
      }
      refreshLiveCounters();
    });
    return () => task.cancel();
  }, [isFocused]);

  // L'app reste ouverte en arrière-plan : l'écran gardait les chiffres lus à son ouverture. Compteurs relus toutes les
  // minutes tant que l'onglet est affiché, et tout de suite quand on revient dans l'app.
  useEffect(() => {
    if (!isFocused) return;
    const refresh = () => {
      InteractionManager.runAfterInteractions(() => {
        refreshLiveCounters();
        try {
          setMarketSeries(readMarketSeries());
          setMarketSeriesReal(readMarketSeriesReal());
          setMarketSeriesFictional(readMarketSeriesFictional());
        } catch {
          // série indisponible : on garde l'affichage actuel
        }
      });
    };
    const timer = setInterval(refresh, 60_000);
    const sub = AppState.addEventListener('change', (state) => {
      if (state === 'active') refresh();
    });
    return () => {
      clearInterval(timer);
      sub.remove();
    };
  }, [isFocused]);

  /**
   * Envoie sur Telegram le rapport RÉDIGÉ (leçons tirées des ratés,
   * corrections appliquées) puis le détail chiffré (taux de base, marqueurs,
   * facteurs de recalibrage). Telegram plutôt qu'une Alert : trop long pour
   * tenir dans une boîte de dialogue.
   */
  const handleShowLearningDigest = async () => {
    await ensureDeltaSamplesLoaded().catch(() => undefined);
    const report = buildLearningReport();
    const digest = getAgentLearningDigest();
    if (!report && !digest) {
      Alert.alert(
        'Pas encore de leçons',
        "Aucun pari fictif réglé ni règle apprise pour l'instant. Réessaie après quelques tours de fond."
      );
      return;
    }
    let sent = true;
    if (report) sent = await sendTelegramMessage(report);
    if (sent && digest) sent = await sendTelegramMessage(`📊 Détail chiffré\n\n${digest}`);
    Alert.alert(
      sent ? '✅ Envoyé' : '⚠️ Telegram indisponible',
      sent
        ? "Vérifie ton chat Telegram : le rapport écrit des leçons et corrections, puis le détail chiffré, viennent d'y arriver."
        : "Le message n'est pas parti (Telegram non configuré ou injoignable). Vérifie Paramètres → Telegram."
    );
  };

  const loadData = async () => {
    try {
      const [dbBets, dbLessons, reports] = await Promise.all([
        getAllBets(),
        getAllLessons(),
        getDailyReports(3650),
      ]);

      setBets(dbBets);
      getPatterns(20).then(setPatterns).catch(() => {});
      patternStatus().then(setPatternInfo).catch(() => {});
      readExplanations().then(setExplanations).catch(() => {});
      setLessons(dbLessons);
      setDailyReports(reports);

    } catch (error) {
      console.error('Erreur chargement Evolution:', error);
    } finally {
      setLoading(false);
    }
  };

  if (loading) {
    return (
      <SafeAreaView style={styles.container}>
        <View style={styles.centered}>
          <ActivityIndicator color="#F5B83D" size="large" />
        </View>
      </SafeAreaView>
    );
  }

  /** Une carte par marché : prédictions (et réussies), taux prédit, taux réel, écart (réel − prédit). */
  const renderStatsCards = (title: string, rows: MarketStat[]) => (
    <View>
      <Text style={styles.sectionTitle}>{title}</Text>
      {rows.length === 0 && <Text style={styles.statsEmpty}>Aucun pari réglé</Text>}
      {rows.map((r) => {
        const gap = (r.actual - r.predicted) * 100;
        const statusColor = r.n < 5 ? '#8C8376' : gap < -15 ? '#FF9F5A' : '#7BD88F';
        const statusLabel = r.n < 5 ? 'Échantillon faible' : gap < -15 ? 'Suspect' : 'Calibré';
        return (
          <View key={r.market} style={styles.calibrationCard}>
            <View style={styles.calibrationHeader}>
              <Text style={styles.marketLabel}>{marketLabel(r.market)}</Text>
              <View style={[styles.statusBadge, { borderColor: statusColor }]}>
                <Text style={[styles.statusText, { color: statusColor }]}>{statusLabel}</Text>
              </View>
            </View>
            <View style={styles.calibrationStats}>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Prédictions</Text>
                <Text style={styles.statValue}>{r.n}</Text>
                <Text style={styles.statSub}>{r.won} réussies</Text>
              </View>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Taux Prédit</Text>
                <Text style={styles.statValue}>{(r.predicted * 100).toFixed(1)}%</Text>
              </View>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Taux Réel</Text>
                <Text style={[styles.statValue, { color: statusColor }]}>{(r.actual * 100).toFixed(1)}%</Text>
              </View>
              <View style={styles.statItem}>
                <Text style={styles.statLabel}>Écart</Text>
                <Text style={[styles.statValue, gap < 0 ? styles.negative : styles.positive]}>{gap > 0 ? '+' : ''}{gap.toFixed(1)}</Text>
              </View>
            </View>
          </View>
        );
      })}
    </View>
  );

  const renderCalibrationView = () =>
    stats && (
      <View>
        {([['Fictif', stats.pc.fictif], ['Réel', stats.pc.reel]] as const).map(([title, n]) => (
            <View key={title} style={styles.calibrationCard}>
              <View style={styles.calibrationHeader}>
                <Text style={styles.marketLabel}>{title}</Text>
              </View>
              <View style={styles.calibrationStats}>
                <View style={styles.statItem}>
                  <Text style={styles.statLabel}>Paris placés</Text>
                  <Text style={styles.counterValue}>{n.placed}</Text>
                </View>
                <View style={styles.statItem}>
                  <Text style={styles.statLabel}>Réussis</Text>
                  <Text style={[styles.counterValue, styles.positive]}>{n.won}</Text>
                </View>
              </View>
            </View>
        ))}
        {renderStatsCards('Fictif', stats.fictif)}
        {renderStatsCards('Réel', stats.reel)}
      </View>
    );

  /** Compteur d'un motif : matchs testés, fois où il s'est réalisé, %, et le suivi depuis sa validation (il reste testé). */
  const renderPatternCounter = (p: Pattern) => {
    const pct = (a: number, b: number) => (b > 0 ? Math.round((a / b) * 100) : 0);
    const post = p.postN > 0 ? pct(p.postHit, p.postN) : null;
    const drift = post != null && p.postN >= 20 ? post - Math.round(p.rate * 100) : null;
    return (
      <View style={{ flexDirection: 'row', flexWrap: 'wrap', gap: 6, marginBottom: 3 }}>
        <Text style={styles.patternChip}>🧪 testé {p.n} matchs</Text>
        <Text style={styles.patternChip}>✅ réalisé {p.hits} fois · {pct(p.hits, p.n)} %</Text>
        {p.validated && (
          <Text style={[styles.patternChip, drift != null && Math.abs(drift) >= 10 ? { color: '#FF9F5A', borderColor: '#FF9F5A' } : null]}>
            {post == null ? '🔁 depuis validation : pas encore de match' : `🔁 depuis validation : ${p.postHit}/${p.postN} · ${post} %${drift != null && Math.abs(drift) >= 10 ? ' (écart, en réévaluation)' : ''}`}
          </Text>
        )}
      </View>
    );
  };

  const renderLessonsView = () => {
    const validated = patterns.filter((p) => p.validated);
    const emerging = patterns.filter((p) => !p.validated).slice(0, 12);
    const byMarket = (list: Pattern[]) =>
      (['buts', 'corners', 'cartons', 'mi-temps', 'btts'] as const)
        .map((m) => ({ m, items: list.filter((p) => p.market === m) }))
        .filter((g) => g.items.length > 0);
    const marketTitle: Record<string, string> = { buts: 'Buts', corners: 'Corners', cartons: 'Cartons jaunes', 'mi-temps': 'But avant la pause', btts: 'Les deux équipes marquent' };
    const today = new Date().toISOString().slice(0, 10);
    const todays = explanations.filter((e) => e.day === today).slice(-25).reverse();
    const recent = todays.length > 0 ? todays : explanations.slice(-15).reverse();
    return (
      <View>
        <View style={{ flexDirection: 'row', gap: 8, marginBottom: 12 }}>
          {([
            ['Schéma : boucle d\'apprentissage', 'https://claude.ai/artifact/SZGQtKFPZqs2NoCgSkNqJQ'],
            ['Schéma : fictif → réel', 'https://claude.ai/artifact/LUTQ4YoRD6HkVMiZbnriep'],
          ] as const).map(([label, url]) => (
            <TouchableOpacity key={url} style={[styles.learningDigestButton, { flex: 1, marginBottom: 0 }]} onPress={() => Linking.openURL(url).catch(() => {})}>
              <Ionicons name="git-network-outline" size={14} color="#B9A4FF" />
              <Text style={[styles.learningDigestButtonText, { fontSize: 12 }]}>{label}</Text>
            </TouchableOpacity>
          ))}
        </View>
        <View style={styles.infoBox}>
          <Ionicons name="bulb" size={16} color="#FF9F5A" />
          <Text style={styles.infoText}>
            Chaque match terminé est rejoué à la 15e, 30e, mi-temps, 60e et 75e : l'app compare ce qui a suivi chaque situation au
            cas moyen. Un motif est retenu à partir de 100 matchs et 10 points d'écart ; il corrige alors les pronos, fictifs et
            réels. {patternInfo ? `${patternInfo.matches} matchs rejoués, ${patternInfo.validated} motifs validés, ${patternInfo.realReady} actifs sur le réel.` : ''}
          </Text>
        </View>

        <Text style={styles.sectionTitle}>Motifs validés</Text>
        {validated.length === 0 ? (
          <Text style={styles.lessonDetail}>Pas encore de motif validé : il faut 100 matchs rejoués par situation. Les premiers apparaîtront au fil des soirées.</Text>
        ) : (
          byMarket(validated).map(({ m, items }) => (
            <View key={m} style={styles.lessonCard}>
              <Text style={styles.lessonMotif}>{marketTitle[m]}</Text>
              {items.slice(0, 8).map((p, i) => (
                <View key={i} style={{ marginTop: 6 }}>
                  {renderPatternCounter(p)}
                  <Text style={[styles.lessonDetail, { color: p.delta >= 0 ? '#7BD88F' : '#F58A7E' }]}>
                    {p.real ? '● ' : '○ '}{describePattern(p)}
                  </Text>
                </View>
              ))}
            </View>
          ))
        )}

        {emerging.length > 0 && (
          <>
            <Text style={styles.sectionTitle}>En observation (moins de 100 matchs)</Text>
            <View style={styles.lessonCard}>
              {emerging.map((p, i) => (
                <View key={i} style={{ marginTop: 6 }}>
                  {renderPatternCounter(p)}
                  <Text style={styles.lessonDate}>{describePattern(p)}</Text>
                </View>
              ))}
            </View>
          </>
        )}

        <Text style={styles.sectionTitle}>{todays.length > 0 ? 'Pourquoi les paris du jour ont réussi ou raté' : 'Derniers paris expliqués'}</Text>
        {recent.length === 0 ? (
          <Text style={styles.lessonDetail}>Les explications arrivent quand les paris sont réglés (bilan horaire).</Text>
        ) : (
          recent.map((e, i) => (
            <View key={i} style={styles.lessonCard}>
              <Text style={styles.lessonOccurrences}>{e.real ? 'Réel' : 'Fictif'} · {e.match}</Text>
              <Text style={styles.lessonMotif}>{e.won ? '✅' : '❌'} {e.selection} ({Math.round(e.prob * 100)} %)</Text>
              <Text style={styles.lessonDetail}>{e.text}</Text>
            </View>
          ))
        )}
      </View>
    );
  };

  const renderReportView = () => {
    if (dailyReports.length === 0) {
      return (
        <View style={styles.infoBox}>
          <Ionicons name="information-circle" size={16} color="#F5B83D" />
          <Text style={styles.infoText}>
            Aucun bilan quotidien pour l'instant. Il est généré automatiquement à la clôture de chaque
            journée (premier tour de fond après minuit), à partir des paris réellement placés ce jour-là.
          </Text>
        </View>
      );
    }

    // Le plus récent en premier (getDailyReports trie déjà createdAt DESC côté stockage).
    const sorted = [...dailyReports].sort((a, b) => b.date.localeCompare(a.date));

    return (
      <View>
        {sorted.map((report) => (
          <View key={report.date} style={styles.reportCard}>
            <View style={styles.reportHeader}>
              <Ionicons name="document-text" size={20} color="#7BD88F" />
              <Text style={styles.reportTitle}>Rapport Quotidien - {report.date}</Text>
            </View>

            <Text style={styles.reportContent}>{report.details}</Text>
          </View>
        ))}
      </View>
    );
  };

  /**
   * Série fictive affichée pour un marché : les points à checkpoints
   * (marketSeriesFictional, voir dailyReview.ts) en priorité, comblés par les
   * points dérivés des paris papier déjà réglés (buts 1ère mi-temps/corners/
   * cartons/fautes uniquement, voir buildMarketDayPointsFromPaperBets) sur
   * les dates où les checkpoints n'ont encore rien à montrer. Ne masque
   * jamais un point à checkpoints déjà présent : une fois ce système de
   * nouveau alimenté (voir le correctif du suivi en direct), c'est lui qui
   * prime, les paris papier ne servant plus qu'à combler les trous restants.
   */
  const fictionalPointsFor = (market: TrackedMarket): MarketDayPoint[] => {
    const checkpointPoints = marketSeriesFictional.filter((p) => p.market === market);
    const coveredDates = new Set(checkpointPoints.map((p) => p.date));
    // Pronos de l'app uniquement : les paris d'entraînement du sous-modèle à marqueurs (sans cote) n'entrent pas dans les courbes.
    void coveredDates;
    return [...checkpointPoints].sort((a, b) => a.date.localeCompare(b.date));
  };

  /** Tous marchés confondus, jour par jour depuis la création de l'app (réel et fictif séparés). */
  const aggregateByDay = (pts: MarketDayPoint[]): MarketDayPoint[] => {
    const byDate = new Map<string, { n: number; ok: number; pSum: number }>();
    for (const p of pts) {
      const e = byDate.get(p.date) ?? { n: 0, ok: 0, pSum: 0 };
      e.n += p.predictions;
      e.ok += p.correct;
      e.pSum += p.meanPredicted * p.predictions;
      byDate.set(p.date, e);
    }
    return Array.from(byDate.entries())
      .filter(([, e]) => e.n > 0)
      .map(([date, e]) => ({ date, market: 'total_buts' as TrackedMarket, predictions: e.n, correct: e.ok, hitRate: e.ok / e.n, meanPredicted: e.pSum / e.n }))
      .sort((a, b) => a.date.localeCompare(b.date));
  };

  const renderOverallCurve = () => {
    const real = aggregateByDay(marketSeriesReal);
    const fict = aggregateByDay(TRACKED_MARKETS.flatMap((m) => fictionalPointsFor(m.key)));
    const snaps = readAccuracySnapshots();
    const all = [...real, ...fict];
    if (all.length === 0 && snaps.length === 0) return null;
    const first = all.length ? all.reduce((a, b) => (a.date < b.date ? a : b)).date : snaps[0].date;
    const sum = (pts: MarketDayPoint[]) => pts.reduce((s, p) => ({ n: s.n + p.predictions, ok: s.ok + p.correct }), { n: 0, ok: 0 });
    const pct = (s: { n: number; ok: number }) => (s.n ? `${Math.round((s.ok / s.n) * 100)} %` : '—');
    const fmt = (d: string) => `${d.slice(8, 10)}/${d.slice(5, 7)}`;
    const firstWeek = (pts: MarketDayPoint[]) => sum(pts.slice(0, 7));
    const lastWeek = (pts: MarketDayPoint[]) => sum(pts.slice(-7));
    return (
      <View style={styles.curvesIntro}>
        <Text style={styles.curvesIntroTitle}>Évolution de l'app depuis sa création</Text>
        <Text style={styles.curvesIntroText}>
          Pronos réglés chaque jour depuis le {fmt(first)}. Mise à jour à chaque bilan, sans limite de durée.
          {fict.length ? `\nFictif : ${pct(firstWeek(fict))} la 1ère semaine → ${pct(lastWeek(fict))} les 7 derniers jours (${sum(fict).n} paris réglés).` : ''}
          {real.length ? `\nRéel : ${pct(firstWeek(real))} la 1ère semaine → ${pct(lastWeek(real))} les 7 derniers jours (${sum(real).n} paris réglés).` : ''}
          {snaps.length ? `\nModèle à marqueurs : ${Math.round(snaps[0].hitRate * 100)} % le ${fmt(snaps[0].date)} → ${Math.round(snaps[snaps.length - 1].hitRate * 100)} % aujourd'hui.` : ''}
        </Text>
        <MarketTrendChart label="Tous marchés confondus" width={Dimensions.get('window').width - 32 - 24} points={real} fictionalPoints={fict} />
      </View>
    );
  };

  const renderCurvesView = () => {
    const chartWidth = Dimensions.get('window').width - 32 - 24; // marges écran + carte
    const lastUpdate = marketSeries.length > 0
      ? marketSeries[marketSeries.length - 1].date
      : null;

    return (
      <View>
        {(() => {
          // Taux de RÉUSSITE des pronos (paris réglés, réels + fictifs), depuis la création, et sa variation depuis hier.
          const pts = [...marketSeriesReal, ...TRACKED_MARKETS.flatMap((m) => fictionalPointsFor(m.key))];
          if (pts.length === 0) return null;
          const today = new Date().toISOString().slice(0, 10);
          const tally = (list: MarketDayPoint[]) => list.reduce((a, p) => ({ n: a.n + p.predictions, ok: a.ok + p.correct }), { n: 0, ok: 0 });
          const all = tally(pts);
          const untilYesterday = tally(pts.filter((p) => p.date < today));
          const rate = all.n ? (all.ok / all.n) * 100 : 0;
          const delta = untilYesterday.n && untilYesterday.n !== all.n ? rate - (untilYesterday.ok / untilYesterday.n) * 100 : null;
          const real = tally(marketSeriesReal);
          const fict = tally(TRACKED_MARKETS.flatMap((m) => fictionalPointsFor(m.key)));
          const pct = (t: { n: number; ok: number }) => (t.n ? `${Math.round((t.ok / t.n) * 100)} %` : '—');
          return (
            <View>
              <View style={styles.accuracyTrendBox}>
                <View style={styles.accuracyTrendCol}>
                  <Text style={[styles.accuracyTrendValue, { color: '#7BD88F' }]}>{rate.toFixed(1)}%</Text>
                  <Text style={styles.accuracyTrendLabel}>Pronos réussis (depuis le début)</Text>
                </View>
                <View style={styles.accuracyTrendDivider} />
                <View style={styles.accuracyTrendCol}>
                  {delta != null ? (
                    <Text style={[styles.accuracyTrendValue, { color: delta >= 0 ? '#7BD88F' : '#F58A7E' }]}>
                      {delta >= 0 ? '+' : ''}
                      {delta.toFixed(1)} pts
                    </Text>
                  ) : (
                    <Text style={styles.accuracyTrendValueMuted}>—</Text>
                  )}
                  <Text style={styles.accuracyTrendLabel}>Variation depuis hier</Text>
                </View>
              </View>
              <Text style={[styles.infoText, { marginBottom: 10, marginHorizontal: 4 }]}>
                {all.ok} pronos gagnés sur {all.n} réglés. Réel : {pct(real)} ({real.n}) · Fictif : {pct(fict)} ({fict.n}).
                {voidedCount && voidedCount.fictional + voidedCount.real > 0
                  ? `\n⊘ ${voidedCount.fictional + voidedCount.real} paris annulés (stat introuvable 48 h après : ${voidedCount.fictional} fictifs, ${voidedCount.real} réels), exclus des taux.`
                  : ''}
              </Text>
            </View>
          );
        })()}

        {comboInfo && (() => {
          const { progress: c, real } = comboInfo;
          const pct = (x: number) => `${Math.round(x * 100)} %`;
          const counted = c.leader?.n ?? 0;
          const done = Math.min(1, counted / c.needed);
          return (
            <View style={styles.comboBox}>
              <Text style={styles.comboTitle}>Combinés : entraînement du fictif</Text>
              <View style={styles.comboBarBg}>
                <View style={[styles.comboBarFill, { width: `${Math.round(done * 100)}%` }]} />
              </View>
              {[3, 2].map((size) => {
                const z = c.bySize[size];
                return (
                  <Text key={size} style={styles.infoText}>
                    Combinés de {size} : {z?.leader?.n ?? 0} / {c.needed} comptés pour la meilleure recette
                    {z?.leader ? ` · réussite ${pct(z.leader.rate)} (objectif plus de ${pct(c.target)})` : ''}
                    {z?.leader?.recentRate != null ? ` · 100 derniers : ${pct(z.leader.recentRate)}` : ''}
                    {z && z.validated > 0 ? ` · ${z.validated} validée(s) pour le réel` : ''}
                  </Text>
                );
              })}
              <Text style={styles.infoText}>
                Recettes validées : {c.validated} sur {c.recipes} · {c.slotsDone} créneaux comptés depuis le {c.since.slice(0, 10)}.
              </Text>
              <Text style={styles.infoText}>
                Combinés réels joués : {real.won} gagnés sur {real.settled} réglés{real.settled ? ` (${pct(real.won / real.settled)})` : ''}.
              </Text>
            </View>
          );
        })()}

        {renderWebAccessIndicator()}
        {paperBetsSummary && paperBetsSummary.total > 0 && (
          <View style={styles.paperBetsBox}>
            <Ionicons name="pulse" size={16} color="#B9A4FF" />
            <Text style={styles.paperBetsText}>
              <Text style={styles.paperBetsNumber}>{paperBetsSummary.total}</Text> paris du modèle à marqueurs (fenêtres de 10 et 25 min)
              {' '}(<Text style={styles.paperBetsNumber}>{paperBetsSummary.settled}</Text> réglés,{' '}
              <Text style={styles.paperBetsNumber}>{paperBetsSummary.won}</Text> réussis
              {paperBetsSummary.settled > 0 ? `, soit ${Math.round((paperBetsSummary.won / paperBetsSummary.settled) * 100)} %` : ''}) sur{' '}
              <Text style={styles.paperBetsNumber}>{paperBetsSummary.matches}</Text> match{paperBetsSummary.matches > 1 ? 's' : ''} —
              ce qui est réglé alimente déjà les courbes buts 1ère mi-temps/corners/cartons/fautes ci-dessous. Ce sont des paris
              d'entraînement d'un sous-modèle interne, souvent sur des événements peu probables (un corner dans les 10 min…) : leur taux
              n'est pas celui des pronos de l'app, affiché en haut.
            </Text>
          </View>
        )}

        <TouchableOpacity style={styles.learningDigestButton} onPress={handleShowLearningDigest}>
          <Ionicons name="bulb" size={16} color="#B9A4FF" />
          <Text style={styles.learningDigestButtonText}>
            Rapport des leçons apprises et corrections (sur Telegram)
          </Text>
        </TouchableOpacity>

        <View style={styles.curvesIntro}>
          <Text style={styles.curvesIntroTitle}>Évolution de l'IA, marché par marché</Text>
          <Text style={styles.curvesIntroText}>
            Taux de réussite CUMULÉ depuis le premier jour : chaque point = paris gagnés / paris réglés jusqu'à ce jour.
            Bleu = paris réels, violet = paris fictifs. Seuls les pronos jouables comptent (cote ≥ 1.40 : cote bookmaker
            saisie ou lue, sinon cote estimée). Un pari entre dans la courbe dès qu'il est gagné ou perdu ; celui dont la stat
            manque encore (match fini, corners pas encore connus…) attend son verdict. Pointillé = seuil de 60 %.
            {lastUpdate ? ` Dernier bilan : ${lastUpdate}.` : ' Aucun bilan encore effectué.'}
          </Text>
        </View>

        {renderOverallCurve()}

        {TRACKED_MARKETS.map((market) => (
          <MarketTrendChart
            key={market.key}
            label={market.label}
            width={chartWidth}
            points={marketSeriesReal.filter((p) => p.market === market.key)}
            fictionalPoints={fictionalPointsFor(market.key)}
          />
        ))}
      </View>
    );
  };

  return (
    <SafeAreaView style={styles.container}>
      <Hero title="Rapports & Évolution IA" caption="Calibration, leçons apprises, amélioration continue" />

      {/* Tabs */}
      <View style={styles.tabBar}>
        <TouchableOpacity
          style={[styles.tab, selectedTab === 'courbes' && styles.activeTab]}
          onPress={() => setSelectedTab('courbes')}
        >
          <Ionicons
            name="trending-up"
            size={18}
            color={selectedTab === 'courbes' ? '#F5B83D' : '#8C8376'}
          />
          <Text style={[styles.tabText, selectedTab === 'courbes' && styles.activeTabText]}>
            Courbes
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tab, selectedTab === 'calibration' && styles.activeTab]}
          onPress={() => setSelectedTab('calibration')}
        >
          <Ionicons
            name="analytics"
            size={18}
            color={selectedTab === 'calibration' ? '#F5B83D' : '#8C8376'}
          />
          <Text style={[styles.tabText, selectedTab === 'calibration' && styles.activeTabText]}>
            Calibration
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tab, selectedTab === 'lessons' && styles.activeTab]}
          onPress={() => setSelectedTab('lessons')}
        >
          <Ionicons
            name="school"
            size={18}
            color={selectedTab === 'lessons' ? '#F5B83D' : '#8C8376'}
          />
          <Text style={[styles.tabText, selectedTab === 'lessons' && styles.activeTabText]}>
            Leçons
          </Text>
        </TouchableOpacity>

        <TouchableOpacity
          style={[styles.tab, selectedTab === 'report' && styles.activeTab]}
          onPress={() => setSelectedTab('report')}
        >
          <Ionicons
            name="newspaper"
            size={18}
            color={selectedTab === 'report' ? '#F5B83D' : '#8C8376'}
          />
          <Text style={[styles.tabText, selectedTab === 'report' && styles.activeTabText]}>
            Rapport
          </Text>
        </TouchableOpacity>
      </View>

      <ScrollView contentContainerStyle={styles.scrollContent}>
        {selectedTab === 'courbes' && renderCurvesView()}
        {selectedTab === 'calibration' && renderCalibrationView()}
        {selectedTab === 'lessons' && renderLessonsView()}
        {selectedTab === 'report' && renderReportView()}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  calibrationCard: {
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#3A352D',
  },
  calibrationHeader: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    alignItems: 'center',
    marginBottom: 12,
  },
  marketLabel: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#F5EFE6',
  },
  statusBadge: {
    flexDirection: 'row',
    alignItems: 'center',
    paddingHorizontal: 8,
    paddingVertical: 4,
    borderRadius: 6,
    borderWidth: 1,
    gap: 4,
  },
  statusText: {
    fontSize: 12,
    fontWeight: 'bold',
  },
  calibrationStats: {
    flexDirection: 'row',
    justifyContent: 'space-between',
    gap: 8,
  },
  statItem: {
    flex: 1,
    backgroundColor: '#141210',
    borderRadius: 6,
    padding: 8,
    alignItems: 'center',
  },
  statLabel: {
    fontSize: 12,
    color: '#8C8376',
    marginBottom: 2,
  },
  statValue: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#F5EFE6',
  },
  counterValue: { fontSize: 24, fontWeight: '800', color: '#F5EFE6' },
  statSub: {
    fontSize: 12,
    color: '#8C8376',
    marginTop: 1,
  },
  statsEmpty: { color: '#A39A8C', fontSize: 14, paddingVertical: 12 },
  patternChip: {
    color: '#D9D2C6',
    fontSize: 12,
    borderWidth: 1,
    borderColor: '#3A352D',
    borderRadius: 10,
    paddingHorizontal: 7,
    paddingVertical: 1,
    overflow: 'hidden',
  },
  curvesIntro: {
    backgroundColor: 'rgba(96, 165, 250, 0.08)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(96, 165, 250, 0.25)',
    padding: 12,
    marginBottom: 12,
  },
  curvesIntroTitle: {
    color: '#F5B83D',
    fontSize: 13,
    fontWeight: 'bold',
    marginBottom: 4,
  },
  curvesIntroText: {
    color: '#A39A8C',
    fontSize: 12,
    lineHeight: 16,
  },
  paperBetsBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: 8,
    backgroundColor: 'rgba(167, 139, 250, 0.08)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.3)',
    padding: 12,
    marginBottom: 12,
  },
  accuracyTrendBox: {
    flexDirection: 'row',
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    borderWidth: 1,
    borderColor: '#3A352D',
    paddingVertical: 14,
    marginBottom: 12,
  },
  accuracyTrendCol: {
    flex: 1,
    alignItems: 'center',
    gap: 4,
  },
  accuracyTrendDivider: {
    width: 1,
    backgroundColor: '#2E2A24',
  },
  accuracyTrendValue: {
    color: '#F5EFE6',
    fontSize: 22,
    fontWeight: 'bold',
  },
  accuracyTrendValueMuted: {
    color: '#8C8376',
    fontSize: 22,
    fontWeight: 'bold',
  },
  comboBox: {
    backgroundColor: '#141210',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#3A352D',
    padding: 12,
    marginHorizontal: 4,
    marginBottom: 10,
    gap: 6,
  },
  comboTitle: {
    color: '#F5EFE6',
    fontSize: 13,
    fontWeight: '700',
  },
  comboBarBg: {
    height: 8,
    borderRadius: 4,
    backgroundColor: '#1E1B17',
    overflow: 'hidden',
  },
  comboBarFill: {
    height: 8,
    borderRadius: 4,
    backgroundColor: '#7BD88F',
  },
  accuracyTrendLabel: {
    color: '#A39A8C',
    fontSize: 12,
    textAlign: 'center',
    paddingHorizontal: 12,
  },
  webAccessRow: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    backgroundColor: '#1E1B17',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: '#3A352D',
    paddingHorizontal: 12,
    paddingVertical: 10,
    marginBottom: 12,
  },
  webAccessDot: {
    width: 12,
    height: 12,
    borderRadius: 6,
  },
  webAccessText: {
    flex: 1,
    color: '#F5EFE6',
    fontSize: 12,
  },
  learningDigestButton: {
    minHeight: 48,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    gap: 6,
    backgroundColor: 'rgba(167, 139, 250, 0.12)',
    borderRadius: 10,
    borderWidth: 1,
    borderColor: 'rgba(167, 139, 250, 0.35)',
    paddingVertical: 10,
    marginBottom: 12,
  },
  learningDigestButtonText: {
    color: '#B9A4FF',
    fontSize: 12,
    fontWeight: '600',
  },
  paperBetsText: {
    flex: 1,
    color: '#B9A4FF',
    fontSize: 12,
    lineHeight: 17,
  },
  paperBetsNumber: {
    fontWeight: 'bold',
    color: '#F5EFE6',
  },
  container: {
    flex: 1,
    backgroundColor: '#141210',
  },
  centered: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
  },
  tabBar: {
    flexDirection: 'row',
    paddingHorizontal: 16,
    marginBottom: 12,
    gap: 8,
  },
  tab: {
    flex: 1,
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    paddingVertical: 10,
    borderRadius: 8,
    backgroundColor: '#1E1B17',
    borderWidth: 1,
    borderColor: '#3A352D',
    gap: 6,
  },
  activeTab: {
    backgroundColor: 'rgba(59, 130, 246, 0.1)',
    borderColor: '#F5B83D',
  },
  tabText: {
    fontSize: 13,
    color: '#8C8376',
    fontWeight: '500',
  },
  activeTabText: {
    color: '#F5B83D',
    fontWeight: 'bold',
  },
  scrollContent: {
    padding: 16,
    paddingBottom: 40,
  },
  infoBox: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    backgroundColor: 'rgba(96, 165, 250, 0.1)',
    padding: 12,
    borderRadius: 8,
    marginBottom: 16,
    gap: 8,
    borderWidth: 1,
    borderColor: 'rgba(96, 165, 250, 0.3)',
  },
  infoText: {
    fontSize: 12,
    color: '#A39A8C',
    flex: 1,
    lineHeight: 16,
  },
  sectionTitle: {
    color: '#F5EFE6',
    fontSize: 14,
    fontWeight: 'bold',
    marginTop: 8,
    marginBottom: 8,
  },
  positive: {
    color: '#7BD88F',
  },
  negative: {
    color: '#F58A7E',
  },
  lessonCard: {
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    padding: 14,
    marginBottom: 12,
    borderWidth: 1,
    borderColor: '#3A352D',
  },
  lessonOccurrences: {
    fontSize: 12,
    fontWeight: 'bold',
    color: '#FF9F5A',
  },
  lessonMotif: {
    fontSize: 14,
    fontWeight: 'bold',
    color: '#F5EFE6',
    marginBottom: 6,
  },
  lessonDetail: {
    fontSize: 12,
    color: '#A39A8C',
    lineHeight: 17,
    marginBottom: 8,
  },
  lessonDate: {
    fontSize: 12,
    color: '#8C8376',
    fontStyle: 'italic',
  },
  reportCard: {
    backgroundColor: '#1E1B17',
    borderRadius: 12,
    padding: 16,
    borderWidth: 1,
    borderColor: '#7BD88F',
  },
  reportHeader: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
    marginBottom: 12,
  },
  reportTitle: {
    fontSize: 15,
    fontWeight: 'bold',
    color: '#F5EFE6',
  },
  reportContent: {
    fontSize: 12,
    color: '#D9D2C6',
    lineHeight: 18,
  },
});
