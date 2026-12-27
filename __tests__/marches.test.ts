import { marches } from '../server/marches';
import { settleBTTS, settleDoubleChance, settleHandicap, settleOverUnder, settleOverUnderFreeLine, settleWinnerSelection } from '../src/core/matchSettlement';

const cotes = { home: 1.5, draw: 4.2, away: 6, btts_yes: 1.9, btts_no: 1.9, over_2_5: 1.8, under_2_5: 2 };
const moyennes = { home: { cornersFor: 6, cardsFor: 2 }, away: { cornersFor: 4, cardsFor: 2.4 } };

test('Scouting : 10 marchés calculés par la formule, tous relisibles par le bilan', () => {
  const l = marches('Liverpool', 'Hull City', cotes, { home: 2.3, away: 0.8 }, moyennes);
  expect(l).toHaveLength(10);
  for (const m of l) {
    expect(m.estimated_prob).toBeGreaterThan(0);
    expect(m.estimated_prob).toBeLessThan(1);
    const s = m.selection, eq = ['Liverpool', 'Hull City', 3, 0] as const;
    const verdict = {
      '1X2': () => settleWinnerSelection(s, ...eq), mi_temps_1X2: () => settleWinnerSelection(s, ...eq),
      double_chance: () => settleDoubleChance(s, ...eq), handicap: () => settleHandicap(s, ...eq),
      BTTS: () => settleBTTS(s, 3, 0), OU_2_5: () => settleOverUnder(s, 3, 2.5), OU_1_5: () => settleOverUnder(s, 3, 1.5),
      '1ere_mi_temps': () => settleOverUnder(s, 1, 0.5), corners: () => settleOverUnderFreeLine(s, 9), cartons: () => settleOverUnderFreeLine(s, 3),
    }[m.market]!();
    expect([m.market, verdict]).not.toEqual([m.market, null]);
  }
  expect(l[0]).toMatchObject({ selection: 'Liverpool gagne', odds: 1.5 });
});

test('sans statistiques, aucun pourcentage tiré des seules cotes', () => {
  expect(marches('A', 'B', cotes, null, null)).toEqual([]);
  expect(marches('A', 'B', cotes, null, moyennes).map((m) => m.market)).toEqual(['corners', 'cartons']);
});
