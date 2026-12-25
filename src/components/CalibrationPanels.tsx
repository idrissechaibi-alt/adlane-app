// Partie Calibration : deux grands rectangles, Fictif et Réel, qui se partagent l'écran. En toucher un le replie en bande
// (réussite, réussis, perdus) et déroule dessous le tableau de ses marchés ; l'autre devient une bande.
import React, { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Animated, Easing, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';
import { MarketStat, marketStats, pcCounter } from '../core/calibration';
import { marketLabel } from '../core/learnStore';

type Side = 'fictif' | 'reel';
type Count = ReturnType<typeof pcCounter>[Side];
type Mode = 'repos' | 'ouvert' | 'bande';

const GAP = 10;
const BAND = 58;
const MOVE = { duration: 600, easing: Easing.bezier(0.22, 1, 0.36, 1) };
const NATIVE = Platform.OS !== 'web';

/** Évolution de la réussite : ▲ verte, ▼ rouge, « = stable » jaune, tiret tant qu'il n'y a rien à comparer. */
function Change({ label, d }: { label: string; d: number | null }) {
  const color = d == null ? '#A39A8C' : d > 0 ? GREEN : d < 0 ? RED : '#F5B83D';
  return (
    <View style={styles.changeBox}>
      <Text style={styles.boxLabel}>{label}</Text>
      <Text style={[styles.boxValue, { color }]}>{d == null ? '–' : d === 0 ? '= stable' : `${d > 0 ? '▲ +' : '▼ −'}${Math.abs(d).toFixed(2).replace('.', ',')}%`}</Text>
    </View>
  );
}

/** Un marché : prédictions (et réussies), taux prédit, taux réel, écart (réel − prédit), puis l'évolution sur 24 h et 10 jours. */
function Market({ r }: { r: MarketStat }) {
  const gap = (r.actual - r.predicted) * 100;
  const [status, color] = r.n < 5 ? ['Échantillon faible', '#8C8376'] : gap < -15 ? ['Suspect', '#FF9F5A'] : ['Calibré', GREEN];
  return (
    <View style={styles.market}>
      <View style={styles.marketHeader}>
        <Text style={styles.marketName}>{marketLabel(r.market)}</Text>
        <Text style={[styles.badge, { color, borderColor: color }]}>{status}</Text>
      </View>
      <View style={styles.row}>
        <View style={styles.box}>
          <Text style={styles.boxLabel}>Prédictions</Text>
          <Text style={styles.boxValue}>{r.n}</Text>
          <Text style={styles.boxLabel}>{r.won} réussies</Text>
        </View>
        <View style={styles.box}>
          <Text style={styles.boxLabel}>Taux Prédit</Text>
          <Text style={styles.boxValue}>{r.n ? `${(r.predicted * 100).toFixed(1)}%` : '–'}</Text>
        </View>
        <View style={styles.box}>
          <Text style={styles.boxLabel}>Taux Réel</Text>
          <Text style={[styles.boxValue, { color }]}>{r.n ? `${(r.actual * 100).toFixed(1)}%` : '–'}</Text>
        </View>
        <View style={styles.box}>
          <Text style={styles.boxLabel}>Écart</Text>
          <Text style={[styles.boxValue, r.n ? { color: gap < 0 ? RED : GREEN } : null]}>{r.n ? `${gap > 0 ? '+' : ''}${gap.toFixed(1)}` : '–'}</Text>
        </View>
      </View>
      <View style={[styles.row, styles.changes]}>
        <Change label="24 h" d={r.d1} />
        <Change label="10 jours" d={r.d10} />
      </View>
    </View>
  );
}

function Panel({ title, count, rows, mode, room, still, onPress }: { title: string; count: Count; rows: MarketStat[]; mode: Mode; room: number; still: boolean; onPress: () => void }) {
  const half = (room - GAP) / 2;
  const full = room - GAP - BAND;
  const small = half < 265;
  const target = mode === 'ouvert' ? full : mode === 'bande' ? BAND : half;
  const height = useRef(new Animated.Value(target)).current;
  /** 0 : grand rectangle ; 1 : replié en bande. */
  const band = useRef(new Animated.Value(mode === 'repos' ? 0 : 1)).current;
  /** 0 : tableau caché ; 1 : toutes les cartes en place. */
  const cascade = useRef(new Animated.Value(0)).current;
  const lastMode = useRef(mode);
  const list = useRef<ScrollView>(null);

  useEffect(() => {
    const moved = lastMode.current !== mode;
    lastMode.current = mode;
    if (!moved || still) {
      height.setValue(target);
      band.setValue(mode === 'repos' ? 0 : 1);
      cascade.setValue(mode === 'ouvert' ? 1 : 0);
      return;
    }
    if (mode === 'ouvert') list.current?.scrollTo({ y: 0, animated: false });
    const move = Animated.parallel([
      Animated.timing(height, { toValue: target, ...MOVE, useNativeDriver: false }),
      Animated.timing(band, { toValue: mode === 'repos' ? 0 : 1, ...MOVE, useNativeDriver: false }),
      Animated.timing(cascade, mode === 'ouvert' ? { toValue: 1, duration: 1100, delay: 120, easing: Easing.linear, useNativeDriver: NATIVE } : { toValue: 0, duration: 220, useNativeDriver: NATIVE }),
    ]);
    move.start();
    return () => move.stop();
  }, [mode, target, still, height, band, cascade]);

  const from = (big: number, tiny: number) => band.interpolate({ inputRange: [0, 1], outputRange: [big, tiny] });
  const big = small ? 38 : 52;
  const head = small ? 58 : 92;
  const rate = count.rate;
  return (
    <Animated.View style={[styles.panel, { height }]}>
      <View style={[styles.table, { height: full - BAND }]} pointerEvents={mode === 'ouvert' ? 'auto' : 'none'} accessibilityElementsHidden={mode !== 'ouvert'} importantForAccessibility={mode === 'ouvert' ? 'auto' : 'no-hide-descendants'} aria-hidden={mode !== 'ouvert'}>
        <ScrollView ref={list} contentContainerStyle={styles.tableContent} showsVerticalScrollIndicator={false}>
          {rows.length === 0 && <Animated.Text style={[styles.empty, { opacity: cascade }]}>Aucun pari réglé</Animated.Text>}
          {rows.map((r, i) => {
            const start = Math.min(i, 9) * 0.055;
            // Ralenti en fin de course par paliers : le téléphone refuse « easing » ici quand l'animation est native.
            const at = (a: number, b: number) => cascade.interpolate({ inputRange: [start, start + 0.125, start + 0.25, start + 0.5], outputRange: [a, a + (b - a) * 0.58, a + (b - a) * 0.875, b], extrapolate: 'clamp' });
            return (
              <Animated.View key={r.market} style={{ opacity: at(0, 1), transform: [{ translateY: at(-26, 0) }] }}>
                <Market r={r} />
              </Animated.View>
            );
          })}
        </ScrollView>
      </View>
      <Pressable onPress={onPress} style={[styles.press, { height: mode === 'repos' ? half : BAND }]} accessibilityRole="button" accessibilityState={{ expanded: mode === 'ouvert' }} accessibilityLabel={`${title}, ${rate == null ? 'aucun pari terminé' : `${Math.round(rate * 100)} % de réussite`}, ${count.won} réussis, ${count.settled - count.won} perdus`}>
        <Animated.View style={[styles.head, { paddingTop: from(small ? 6 : 18, 10) }]}>
          <Animated.Text maxFontSizeMultiplier={1.15} style={[styles.rate, { color: rate == null ? '#A39A8C' : rate < 0.5 ? RED : GREEN, fontSize: from(big, 26), lineHeight: from(big + 8, 36) }]}>{rate == null ? '–' : `${Math.round(rate * 100)} %`}</Animated.Text>
          <Animated.Text maxFontSizeMultiplier={1.15} style={[styles.title, { fontSize: from(small ? 18 : 22, 15) }]}>{title}</Animated.Text>
          <Animated.View style={[styles.tally, { opacity: band.interpolate({ inputRange: [0, 0.5, 1], outputRange: [0, 0, 1] }), transform: [{ translateX: from(14, 0) }] }]}>
            <Text maxFontSizeMultiplier={1.15} style={[styles.tallyText, { color: GREEN }]}>{count.won} réussis</Text>
            <Text maxFontSizeMultiplier={1.15} style={[styles.tallyText, { color: RED }]}>{count.settled - count.won} perdus</Text>
          </Animated.View>
        </Animated.View>
        <Animated.View style={[styles.summary, { top: head, height: half - head - 14, opacity: band.interpolate({ inputRange: [0, 0.45, 1], outputRange: [1, 0, 0] }), transform: [{ translateY: from(0, -24) }] }]}>
          <View style={[styles.row, styles.bigRow]}>
            <View style={[styles.box, styles.bigBox]}>
              <Text style={styles.boxLabel}>Paris terminés</Text>
              <Text style={styles.bigValue}>{count.settled}</Text>
            </View>
            <View style={[styles.box, styles.bigBox]}>
              <Text style={styles.boxLabel}>Réussis</Text>
              <Text style={[styles.bigValue, { color: GREEN }]}>{count.won}</Text>
            </View>
          </View>
          {([['En attente de résultat', count.placed - count.settled], ['Paris placés', count.placed]] as const).map(([label, value]) => (
            <View key={label} style={[styles.line, small && styles.lineSmall]}>
              <Text style={styles.lineLabel}>{label}</Text>
              <Text style={styles.lineValue}>{value}</Text>
            </View>
          ))}
        </Animated.View>
      </Pressable>
    </Animated.View>
  );
}

export default function CalibrationPanels({ stats }: { stats: ReturnType<typeof marketStats> & { pc: ReturnType<typeof pcCounter> } }) {
  const [open, setOpen] = useState<Side | null>(null);
  const [room, setRoom] = useState(0);
  const [still, setStill] = useState(false);
  useEffect(() => {
    // « Réduire les animations » du téléphone : tout s'ouvre d'un coup.
    AccessibilityInfo.isReduceMotionEnabled().then(setStill).catch(() => {});
  }, []);
  return (
    <View style={styles.zone} onLayout={(e) => setRoom(Math.round(e.nativeEvent.layout.height))}>
      {room > 0 && ([['fictif', 'Fictif'], ['reel', 'Réel']] as const).map(([side, title]) => (
        <Panel key={side} title={title} count={stats.pc[side]} rows={stats[side]} room={room} still={still} mode={open == null ? 'repos' : open === side ? 'ouvert' : 'bande'} onPress={() => setOpen(open === side ? null : side)} />
      ))}
    </View>
  );
}

const GREEN = '#7BD88F';
const RED = '#F58A7E';
const BOX = { backgroundColor: '#141210', borderRadius: 8, paddingVertical: 8, paddingHorizontal: 2, alignItems: 'center' } as const;
const styles = StyleSheet.create({
  zone: { flex: 1, marginHorizontal: 16, marginBottom: 12, gap: GAP, overflow: 'hidden' },
  panel: { backgroundColor: '#1E1B17', borderRadius: 16, borderWidth: 1, borderColor: '#3A352D', overflow: 'hidden' },
  press: { position: 'absolute', top: 0, left: 0, right: 0 },
  head: { flexDirection: 'row', alignItems: 'center', gap: 10, paddingHorizontal: 14 },
  rate: { fontWeight: '800' },
  title: { fontWeight: 'bold', color: '#F5EFE6' },
  tally: { marginLeft: 'auto', flexDirection: 'row', gap: 10 },
  tallyText: { fontSize: 14, fontWeight: 'bold' },
  summary: { position: 'absolute', left: 14, right: 14 },
  row: { flexDirection: 'row', gap: 8 },
  bigRow: { flex: 1 },
  box: { ...BOX, flex: 1 },
  bigBox: { justifyContent: 'center', paddingVertical: 2 },
  boxLabel: { fontSize: 12, color: '#A39A8C' },
  boxValue: { fontSize: 14, fontWeight: 'bold', color: '#F5EFE6', marginTop: 2 },
  bigValue: { fontSize: 26, fontWeight: '800', color: '#F5EFE6' },
  line: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', backgroundColor: '#141210', borderRadius: 8, paddingHorizontal: 12, paddingVertical: 8, marginTop: 8 },
  lineSmall: { paddingVertical: 4, marginTop: 6 },
  lineLabel: { fontSize: 14, color: '#A39A8C' },
  lineValue: { fontSize: 16, fontWeight: 'bold', color: '#F5EFE6' },
  table: { position: 'absolute', top: BAND - 2, left: 0, right: 0 },
  tableContent: { paddingHorizontal: 10, paddingBottom: 10 },
  market: { backgroundColor: '#26221D', borderRadius: 12, padding: 12, marginBottom: 8 },
  marketHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, marginBottom: 10 },
  marketName: { flexShrink: 1, fontSize: 15, fontWeight: 'bold', color: '#F5EFE6' },
  badge: { fontSize: 12, fontWeight: 'bold', borderWidth: 1, borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3 },
  changes: { justifyContent: 'center', marginTop: 8 },
  changeBox: { ...BOX, width: '32%' },
  empty: { color: '#A39A8C', fontSize: 14, padding: 12 },
});
