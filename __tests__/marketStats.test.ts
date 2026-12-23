// @ts-nocheck
import { marketStats } from '../src/core/calibration';
const leg = (market, won, prob, x = {}) => ({ market, won, prob, settled: true, fixtureId: 1, selection: market + won, ...x });
test('stats par marché : fictif et réel séparés, doublons et non réglés ignorés', () => {
  const r = marketStats(
    [{ id: 'a', status: 'won', legs: [{ market: 'OU_2_5', result: 'won', estimated_prob: 0.8 }] }, { id: 'live-1', status: 'won', legs: [{ market: 'BTTS', result: 'won' }] }, { id: 'b', status: 'pending', legs: [{ market: 'BTTS' }] }],
    [
      { kind: 'minute20', real: false, legs: [leg('corners', true, 0.6)] },
      { kind: 'minute20', real: false, legs: [leg('corners', true, 0.6)] },
      { kind: 'minute60', real: false, legs: [leg('corners', false, 0.8)] },
      { kind: 'minute60', real: false, legs: [leg('btts', true, 0.7, { settled: false }), leg('btts', false, 0.7, { voided: true })] },
      { kind: 'minute60', legs: [leg('total_buts', false, 0.6)] },
      { kind: 'minute60', real: true, legs: [leg('buts_equipe', true, 0.65)] },
    ]
  );
  expect(r.fictif).toEqual([{ market: 'corners', n: 2, won: 1, predicted: expect.closeTo(0.7), actual: 0.5 }]);
  expect(r.reel).toEqual([{ market: 'total_buts', n: 2, won: 1, predicted: expect.closeTo(0.7), actual: 0.5 }, { market: 'buts_equipe', n: 1, won: 1, predicted: 0.65, actual: 1 }]);
});
