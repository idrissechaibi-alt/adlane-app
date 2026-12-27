// Écran Scouting & Analyse IA
// Affiche la liste des matchs du jour. Cliquez sur un match pour lancer l'analyse IA.

import React, { useState, useEffect } from 'react';
import {
  StyleSheet,
  Text,
  View,
  ScrollView,
  TextInput,
  TouchableOpacity,
  ActivityIndicator,
  SafeAreaView,
  Alert,
  RefreshControl
} from 'react-native';
import { Ionicons } from '@expo/vector-icons';
import type { AIAnalysisOutput } from '../core/omniroute';
import type { ScoutingRecord } from '../core/learnStore';
import { pullPcPlan, pullPcScouting } from '../core/pcScouting';
import { getDailyPlan } from '../core/scheduler';
import { ScheduledMatchDetail } from '../types/database';
import { useIsFocused } from '@react-navigation/native';
import CoachStatsCard from '../components/CoachStatsCard';
import { preMatchStatus, type PreMatchStatus } from '../core/coaches/coachPreMatch';
import Hero from '../components/Hero';

interface AIDiagnostic {
  status: 'success' | 'error';
  message: string;
  timestamp: string;
}

export default function ScoutingScreen() {
  const isFocused = useIsFocused();
  /** Avis technique d'avant-match de l'entraîneur de la ligue, par match (id du planning). */
  const [coachStatus, setCoachStatus] = useState<Record<string, PreMatchStatus>>({});
  const [openOpinions, setOpenOpinions] = useState<Record<string, boolean>>({});
  const [matches, setMatches] = useState<ScheduledMatchDetail[]>([]);
  const [selectedMatch, setSelectedMatch] = useState<ScheduledMatchDetail | null>(null);
  const [loading, setLoading] = useState(false);
  const [planLoading, setPlanLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [analysisResult, setAnalysisResult] = useState<AIAnalysisOutput | null>(null);
  const [diagnostic, setDiagnostic] = useState<AIDiagnostic | null>(null);
  const [calibrationOutcome, setCalibrationOutcome] = useState<ScoutingRecord['outcome'] | null>(null);
  const [analysisError, setAnalysisError] = useState<string | null>(null);
  const [trendInfo, setTrendInfo] = useState<string | null>(null);
  const [webSources, setWebSources] = useState<Array<{ title: string; url: string }>>([]);

  useEffect(() => {
    void loadMatches();
  }, []);

  const loadMatches = async () => {
    try {
      const plan = await getDailyPlan();
      if (plan) {
        setMatches(plan.slots.flatMap(s => s.matches));
      }
    } catch (error) {
      console.error('Erreur chargement matchs scouting:', error);
    } finally {
      setPlanLoading(false);
      setRefreshing(false);
    }
  };

  /** Avis des entraîneurs rédigés par le PC : rapatriés, puis relus sans réseau. */
  const refreshCoachOpinions = async (list: ScheduledMatchDetail[], pull: boolean) => {
    try {
      if (pull) await pullPcScouting();
      const next: Record<string, PreMatchStatus> = {};
      for (const m of list) next[m.id] = await preMatchStatus(m);
      setCoachStatus(next);
    } catch (error) {
      console.warn('Avis des entraîneurs indisponibles:', error);
    }
  };

  useEffect(() => {
    if (!isFocused || matches.length === 0) return;
    void refreshCoachOpinions(matches, false).then(() => refreshCoachOpinions(matches, true));
    const timer = setInterval(() => void refreshCoachOpinions(matches, true), 3 * 60_000);
    return () => clearInterval(timer);
  }, [isFocused, matches]);

  const handleSelectMatch = (match: ScheduledMatchDetail) => {
    setSelectedMatch(match);

    // Lancer l'analyse immédiatement
    void triggerAnalysis(match);
  };

  /** Analyse faite par le PC (server/matin.ts) : affichée telle quelle. */
  const triggerAnalysis = async (match: ScheduledMatchDetail) => {
    setLoading(true);
    setAnalysisResult(null);
    setAnalysisError(null);
    setWebSources([]);
    setTrendInfo(null);
    setCalibrationOutcome(null);
    setDiagnostic(null);
    try {
      const a = (await pullPcScouting())?.analyses[match.id];
      if (!a) {
        setAnalysisError(Date.parse(match.kickoff_utc) > Date.now() ? "Le PC n'a pas encore analysé ce match." : "Le PC n'a pas analysé ce match avant le coup d'envoi.");
        return;
      }
      setAnalysisResult(a.result);
      setTrendInfo(a.trendInfo);
      setWebSources(a.sources);
      setCalibrationOutcome(a.outcome ?? null);
      setDiagnostic({ status: 'success', message: `${a.result.markets.length} marché(s) reçu(s)`, timestamp: a.at });
    } catch (error: any) {
      setAnalysisError(error?.message || 'Erreur inconnue');
    } finally {
      setLoading(false);
    }
  };

  const renderCoachOpinion = (m: ScheduledMatchDetail) => {
    const st = coachStatus[m.id];
    if (!st || st.state === 'hors_ligue') return null;
    if (st.state === 'attente_compo') {
      return <Text style={styles.coachWait}>{st.coachName} donnera son avis technique dès la composition officielle (en général 1 h avant le coup d'envoi).</Text>;
    }
    if (st.state === 'en_cours') return <Text style={styles.coachWait}>{st.coachName} rédige son avis…</Text>;
    if (st.state === 'indisponible') return <Text style={styles.coachWait}>Avis de {st.coachName} indisponible pour l'instant : {st.reason}. Nouvel essai automatique.</Text>;
    const o = st.opinion;
    const open = !!openOpinions[m.id];
    const stanceColor = (x: string) => (x === 'soutient' ? '#7BD88F' : x === 'conteste' ? '#F58A7E' : '#A39A8C');
    return (
      <View style={styles.coachBox}>
        <Text style={styles.coachHead}>Avis de {o.coachName} · composition officielle · {new Date(o.at).toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit' })}</Text>
        <Text style={styles.coachText}>{o.summary_fr}</Text>
        {open && (
          <View style={{ gap: 6 }}>
            {!!o.matchup_fr && <Text style={styles.coachText}><Text style={styles.coachLabel}>Duel tactique : </Text>{o.matchup_fr}</Text>}
            {o.key_duels_fr.length > 0 && <Text style={styles.coachText}><Text style={styles.coachLabel}>Duels clés : </Text>{o.key_duels_fr.join(' · ')}</Text>}
            {!!o.lineup_fr && <Text style={styles.coachText}><Text style={styles.coachLabel}>Compositions : </Text>{o.lineup_fr}</Text>}
            {!!o.script_fr && <Text style={styles.coachText}><Text style={styles.coachLabel}>Scénario probable : </Text>{o.script_fr}</Text>}
            {o.risks_fr.length > 0 && <Text style={styles.coachText}><Text style={styles.coachLabel}>Risques : </Text>{o.risks_fr.join(' · ')}</Text>}
            {!!o.web_fr && <Text style={styles.coachText}><Text style={styles.coachLabel}>Sources web : </Text>{o.web_fr}</Text>}
            {o.opinions.map((x, i) => (
              <Text key={i} style={styles.coachText}>
                <Text style={{ color: stanceColor(x.stance), fontWeight: '700' }}>{x.stance}</Text> · {x.market} {x.direction} ({Math.round(x.confidence * 100)} %) — {x.why_fr}
              </Text>
            ))}
          </View>
        )}
        {open && (o.webSources?.length ?? 0) > 0 && (
          <Text style={styles.coachSources}>Consultées ({o.webSources.length}) : {o.webSources.map((x) => x.title).slice(0, 6).join(' · ')}</Text>
        )}
        <TouchableOpacity onPress={() => setOpenOpinions((p) => ({ ...p, [m.id]: !open }))}>
          <Text style={styles.coachToggle}>{open ? 'Réduire' : "Lire l'avis complet"}</Text>
        </TouchableOpacity>
      </View>
    );
  };

  const renderMatchList = () => (
    <View style={styles.card}>
      <Text style={styles.cardTitle}>Matchs du Jour (Scan Matinal)</Text>
      {matches.length > 0 ? (
        matches.map((m) => (
          <View key={m.id} style={styles.matchBlock}>
            <TouchableOpacity style={styles.matchItem} onPress={() => handleSelectMatch(m)}>
              <View style={styles.matchLeft}>
                <Text style={styles.flag}>{m.flag}</Text>
                <View>
                  <Text style={styles.teamsText}>{m.homeTeam} - {m.awayTeam}</Text>
                  <Text style={styles.leagueText}>{m.leagueName} • {m.creneau_display}</Text>
                </View>
              </View>
              <Ionicons name="chevron-forward" size={18} color="#8C8376" />
            </TouchableOpacity>
            {renderCoachOpinion(m)}
          </View>
        ))
      ) : (
        <View style={styles.emptyContainer}>
          <Ionicons name="calendar-outline" size={40} color="#8C8376" />
          <Text style={styles.emptyText}>Aucun match détecté. Lancez le scan matinal dans l'onglet Planning.</Text>
        </View>
      )}
    </View>
  );

  const renderAnalysis = () => (
    <View>
      <TouchableOpacity
        style={styles.backButton}
        onPress={() => { setSelectedMatch(null); setAnalysisResult(null); setAnalysisError(null); setDiagnostic(null); setWebSources([]); setCalibrationOutcome(null); }}
      >
        <Ionicons name="arrow-back" size={20} color="#F5B83D" />
        <Text style={styles.backButtonText}>Retour à la liste</Text>
      </TouchableOpacity>

      <View style={styles.resultCard}>
        <View style={styles.resultHeader}>
          <Ionicons name="sparkles" size={20} color="#7BD88F" />
          <Text style={styles.resultTitle}>Analyse : {selectedMatch?.homeTeam} vs {selectedMatch?.awayTeam}</Text>
        </View>

        {loading ? (
          <View style={styles.loadingBox}>
            <ActivityIndicator size="large" color="#F5B83D" />
            <Text style={styles.loadingText}>L'IA Adlane analyse le match...</Text>
          </View>
        ) : analysisError ? (
          <View style={styles.errorBox}>
            <Ionicons name="alert-circle" size={22} color="#F58A7E" />
            <Text style={styles.errorTitle}>Analyse impossible</Text>
            <Text style={styles.errorMessage}>{analysisError}</Text>
            {selectedMatch && (
              <TouchableOpacity style={styles.retryButton} onPress={() => triggerAnalysis(selectedMatch)}>
                <Ionicons name="refresh" size={16} color="#141210" />
                <Text style={styles.retryButtonText}>Réessayer</Text>
              </TouchableOpacity>
            )}
          </View>
        ) : analysisResult ? (
          <View>
            <Text style={styles.generalAnalysisText}>{analysisResult.generalAnalysis}</Text>

            <Text style={styles.sectionSubTitle}>Probabilités par Marché ({analysisResult.markets.length}) :</Text>
            {analysisResult.markets.map((m, idx) => (
              <View key={idx} style={styles.marketBox}>
                <View style={styles.marketTop}>
                  <Text style={styles.marketName}>[{m.market}] {m.selection}</Text>
                  <Text style={styles.marketProb}>{(m.estimated_prob * 100).toFixed(1)}%</Text>
                </View>
                <Text style={styles.marketReason}>{m.reasoning}</Text>
              </View>
            ))}
          </View>
        ) : null}

        {trendInfo && (
          <View style={styles.webSourcesBox}>
            <Text style={styles.webSourceText}>{trendInfo.startsWith('Tendances utilisées') ? '📊 ' : '⚠️ '}{trendInfo}</Text>
          </View>
        )}

        {webSources.length > 0 && (
          <View style={styles.webSourcesBox}>
            <Text style={styles.sectionSubTitle}>Sources web utilisées ({webSources.length}) :</Text>
            {webSources.map((s, idx) => (
              <View key={idx} style={styles.webSourceRow}>
                <Ionicons name="globe-outline" size={12} color="#7BD88F" />
                <Text style={styles.webSourceText} numberOfLines={2}>{s.title}</Text>
              </View>
            ))}
          </View>
        )}

        {diagnostic && (
          <View style={styles.diagnosticBox}>
            <Ionicons
              name={diagnostic.status === 'success' ? 'checkmark-circle' : 'close-circle'}
              size={14}
              color={diagnostic.status === 'success' ? '#7BD88F' : '#F58A7E'}
            />
            <Text style={styles.diagnosticText}>
              Moteur : FreeLLM
              {' • '}{new Date(diagnostic.timestamp).toLocaleTimeString('fr-FR')}
              {'\n'}{diagnostic.message}
            </Text>
          </View>
        )}

        {calibrationOutcome && (
          <View style={styles.calibrationBox}>
            <Text style={styles.sectionSubTitle}>
              Calibration vs réalité — score final {calibrationOutcome.goalsHome}-{calibrationOutcome.goalsAway}
            </Text>
            {calibrationOutcome.settledLegs.map((leg, idx) => (
              <View key={idx} style={styles.calibrationLegRow}>
                <Ionicons
                  name={leg.correct ? 'checkmark-circle' : 'close-circle'}
                  size={14}
                  color={leg.correct ? '#7BD88F' : '#F58A7E'}
                />
                <Text style={styles.calibrationLegText}>
                  {leg.market} — {leg.selection} ({(leg.estimated_prob * 100).toFixed(0)}% annoncé)
                </Text>
              </View>
            ))}
          </View>
        )}
      </View>
    </View>
  );

  return (
    <SafeAreaView style={styles.container}>
      <Hero title="Scouting & Analyse IA" caption="Cliquez sur un match pour lancer l'analyse probabiliste" />
      <ScrollView
        contentContainerStyle={styles.scrollContent}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); void pullPcPlan().catch(() => null).then(loadMatches); }} tintColor="#F5B83D" />}
      >

        {!selectedMatch && <CoachStatsCard />}

        {selectedMatch ? renderAnalysis() : renderMatchList()}
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: '#141210' },
  scrollContent: { padding: 16, paddingBottom: 40 },
  header: { marginBottom: 16 },
  title: { fontSize: 24, fontWeight: 'bold', color: '#F5EFE6' },
  subtitle: { fontSize: 13, color: '#A39A8C', marginTop: 2 },
  card: { backgroundColor: '#1E1B17', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#3A352D' },
  cardTitle: { fontSize: 15, fontWeight: '600', color: '#F5EFE6', marginBottom: 12 },
  matchBlock: { borderBottomWidth: 1, borderBottomColor: '#3A352D', paddingBottom: 10 },
  coachWait: { color: '#A39A8C', fontSize: 12, lineHeight: 17, marginTop: -4, marginBottom: 2, paddingHorizontal: 4 },
  coachBox: { backgroundColor: '#141210', borderRadius: 8, borderWidth: 1, borderColor: '#3A352D', padding: 10, gap: 6, marginBottom: 2 },
  coachHead: { color: '#7BD88F', fontSize: 12, fontWeight: '700' },
  coachText: { color: '#D9D2C6', fontSize: 12, lineHeight: 18 },
  coachLabel: { color: '#F5EFE6', fontWeight: '700' },
  coachSources: { color: '#8C8376', fontSize: 12, lineHeight: 16 },
  coachToggle: { color: '#F5B83D', fontSize: 12, fontWeight: '600' },
  matchItem: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', paddingVertical: 14 },
  matchLeft: { flexDirection: 'row', alignItems: 'center', gap: 12 },
  flag: { fontSize: 20 },
  teamsText: { color: '#F5EFE6', fontSize: 14, fontWeight: '600' },
  leagueText: { color: '#8C8376', fontSize: 12, marginTop: 2 },
  emptyContainer: { alignItems: 'center', paddingVertical: 30 },
  emptyText: { color: '#8C8376', fontSize: 13, textAlign: 'center', marginTop: 10, lineHeight: 18 },
  backButton: { minHeight: 48, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 16 },
  backButtonText: { color: '#F5B83D', fontWeight: '600', fontSize: 14 },
  resultCard: { backgroundColor: '#1E1B17', borderRadius: 12, padding: 16, borderWidth: 1, borderColor: '#7BD88F' },
  resultHeader: { flexDirection: 'row', alignItems: 'center', gap: 8, marginBottom: 16 },
  resultTitle: { fontSize: 15, fontWeight: 'bold', color: '#F5EFE6' },
  loadingBox: { paddingVertical: 40, alignItems: 'center', gap: 16 },
  loadingText: { color: '#A39A8C', fontSize: 14, fontStyle: 'italic' },
  generalAnalysisText: { fontSize: 13, color: '#D9D2C6', lineHeight: 20, marginBottom: 16 },
  sectionSubTitle: { fontSize: 12, fontWeight: '700', color: '#8C8376', marginBottom: 10, textTransform: 'uppercase' },
  marketBox: { backgroundColor: '#141210', borderRadius: 8, padding: 12, marginBottom: 10, borderWidth: 1, borderColor: '#3A352D' },
  marketTop: { flexDirection: 'row', justifyContent: 'space-between', marginBottom: 6 },
  marketName: { fontSize: 13, fontWeight: 'bold', color: '#F5EFE6' },
  marketProb: { fontSize: 13, fontWeight: 'bold', color: '#7BD88F' },
  marketReason: { fontSize: 12, color: '#A39A8C', lineHeight: 16 },
  errorBox: { alignItems: 'center', paddingVertical: 20, gap: 8 },
  errorTitle: { color: '#F58A7E', fontSize: 14, fontWeight: 'bold' },
  errorMessage: { color: '#A39A8C', fontSize: 12, textAlign: 'center', lineHeight: 18, paddingHorizontal: 8 },
  retryButton: { minHeight: 48, justifyContent: 'center', flexDirection: 'row', alignItems: 'center', gap: 6, backgroundColor: '#F5B83D', borderRadius: 8, paddingVertical: 10, paddingHorizontal: 18, marginTop: 8 },
  retryButtonText: { color: '#141210', fontSize: 13, fontWeight: 'bold' },
  diagnosticBox: { flexDirection: 'row', alignItems: 'flex-start', gap: 6, marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#3A352D' },
  diagnosticText: { color: '#8C8376', fontSize: 12, flex: 1 },
  calibrationBox: { marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#3A352D' },
  calibrationLegRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginTop: 6 },
  calibrationLegText: { color: '#A39A8C', fontSize: 12, flex: 1 },
  webSourcesBox: { marginTop: 14, paddingTop: 12, borderTopWidth: 1, borderTopColor: '#3A352D' },
  webSourceRow: { flexDirection: 'row', alignItems: 'center', gap: 6, marginBottom: 6 },
  webSourceText: { color: '#A39A8C', fontSize: 12, flex: 1 },
});
