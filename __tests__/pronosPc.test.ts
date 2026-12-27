// @ts-nocheck
jest.mock('expo-file-system', () => jest.requireActual('../server/shims/expo-file-system'));
jest.mock('expo-secure-store', () => ({}));
jest.mock('expo-notifications', () => ({ setNotificationHandler: () => {} }));
jest.mock('expo-task-manager', () => ({ defineTask: () => {} }));
jest.mock('expo-background-task', () => ({}));
jest.mock('@react-native-async-storage/async-storage', () => ({ __esModule: true, default: {} }));
jest.mock('react-native', () => ({ Platform: { OS: 'android' } }));
jest.mock('../src/database/storage', () => ({}));

import { settleReprojectedLeg } from '../src/core/dailyReview';
import { mergePicks, pcIndicators } from '../src/core/pcPicks';
import { versApp, texteBilan } from '../server/pronosFormat';

const pari = (q, sens, marche, extra = {}) => ({ id: `J|A|60|${q}|${sens}`, match: '2026-12-23|Kalba - Baniyas', quand: 60, ligue: 'L', reel: true, minute: 60, score: '1-0', marche, q, sens, prob: 0.62, raison: 'r', at: '2026-12-23T13:00:00.000Z', ...extra });
const fin = { goalsHome: 2, goalsAway: 1, htHome: 1, htAway: 0, cornersFT: 9, cornersHomeFT: 5, cornersAwayFT: 4, foulsFT: 20, cardsFT: 3 };

test('chaque pari du PC est lu par l’app dans le bon sens', () => {
  const cas = [['buts>2.5', 'total_buts', true], ['dom', '1X2', true], ['ext', '1X2', false], ['btts', 'btts', true], ['dom>2.5', 'buts_equipe', false], ['ext>0.5', 'buts_equipe', true], ['corners>8.5', 'corners', true], ['cartons>3.5', 'cartons', false], ['cd>5.5', 'corners_equipe', false], ['ce>3.5', 'corners_equipe', true], ['fautes>19.5', 'fautes', true]];
  for (const [q, m, vrai] of cas) {
    const o = versApp(pari(q, 'o', m)).legs[0], n = versApp(pari(q, 'n', m)).legs[0];
    expect([q, settleReprojectedLeg(m, o.selection, fin)]).toEqual([q, vrai]);
    // « ne gagne pas » : l'app ne sait pas le régler seule (null) et attend le verdict du PC, jamais un verdict faux.
    expect([q, settleReprojectedLeg(m, n.selection, fin)]).toEqual([q, m === '1X2' ? null : !vrai]);
  }
});

test('voyants : état réel des pronos sur le PC', () => {
  const info = { at: '2026-12-24T15:00:00Z', liveMatches: 14 }, v = (claude, alive = true) => pcIndicators({ alive, info: { ...info, claude } });
  expect(v({ at: info.at, ok: true })[0]).toMatchObject({ ok: true, text: expect.stringContaining('Pronos sur le PC') });
  expect(v({ at: info.at, ok: false })[0].ok).toBe(false);
  expect(v(undefined)[0].ok).toBe(true); // ancien serveur : pas encore d'information
  expect(v(null)[1].text).toContain('14');
  expect(v({ at: info.at, ok: true }, false)).toHaveLength(1);
  expect(pcIndicators({ alive: false, info: null })[0].ok).toBe(false);
});

test('fusion : nouveaux paris ajoutés une fois, verdict reporté, cote saisie et anciens paris gardés', () => {
  const vieux = { id: 'inplay-1', legs: [{ selection: 'x' }] };
  const p = versApp(pari('dom', 'o', '1X2'));
  const a = mergePicks([vieux], [p]);
  expect(a.fresh).toHaveLength(1);
  a.all[1].legs[0].bookOdds = 1.9;
  expect(mergePicks(a.all, [p])).toMatchObject({ changed: false, fresh: [] });
  const b = mergePicks(a.all, [versApp(pari('dom', 'o', '1X2', { gagne: false }))]);
  expect(b.changed).toBe(true);
  expect(b.all).toHaveLength(2);
  expect(b.all[0]).toBe(vieux);
  expect(b.all[1].legs[0]).toMatchObject({ settled: true, won: false, bookOdds: 1.9, pc: true });
});

test('la vraie cote du site est transmise, jamais une estimation à sa place', () => {
  expect(versApp(pari('dom', 'o', '1X2', { cote: 1.55 })).legs[0]).toMatchObject({ siteOdds: 1.55, estOdds: 1.55 });
  expect(versApp(pari('dom', 'o', '1X2')).legs[0].siteOdds).toBeUndefined();
  const recu = versApp(pari('dom', 'o', '1X2')), m = mergePicks([recu], [versApp(pari('dom', 'o', '1X2', { cote: 1.55 }))]); // pari déjà reçu sans la vraie cote
  expect([m.changed, m.fresh.length, m.all[0].legs[0].siteOdds, m.all[0].legs[0].settled]).toEqual([true, 0, 1.55, undefined]);
});

test('bilan du soir', () => {
  expect(texteBilan([pari('dom', 'o', '1X2', { gagne: true }), pari('ext', 'n', '1X2')], '2026-12-23')).toContain('1 réussis sur 1 (100%), annoncé 62%, 1 en attente');
});

test('prochain but, 1re mi-temps et joueur : texte clair', () => {
  const t = (q, sens, extra = {}) => versApp(pari(q, sens, 'x', extra)).legs[0].selection;
  expect(t('prochain:ext>1-0', 'o')).toBe('Prochain but : Baniyas');
  expect(t('prochain:dom>1-0', 'n')).toBe('Prochain but : pas Kalba');
  expect(t('mt>1.5', 'n')).toBe('Moins de 1.5 but(s) en 1ère mi-temps');
  expect(t('tc:7>0.5', 'o', { affirmation: 'Plus de 0.5 tir(s) cadré(s) — A. Test (Kalba)' })).toContain('A. Test (Kalba)');
});

describe('planning et Scouting du PC', () => {
  const { isPlan } = require('../src/core/pcScouting');
  const m = { id: 'm-1', homeTeam: 'A', awayTeam: 'B', kickoff_utc: '2026-12-26T15:00:00Z', odds: { home: 2 } };
  it('accepte le planning du PC et refuse un fichier incomplet', () => {
    expect(isPlan({ date: '2026-12-26', slots: [{ matches: [m] }] })).toBe(true);
    expect(isPlan({ date: '2026-12-26', slots: [] })).toBe(true);
    expect(isPlan({ date: '2026-12-26', slots: [{ matches: [{ ...m, odds: undefined }] }] })).toBe(false);
    expect(isPlan(null)).toBe(false);
  });
});
