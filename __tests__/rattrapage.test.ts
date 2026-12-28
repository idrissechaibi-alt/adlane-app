import { DELAIS, RELAIS, arretee, dus, prouve } from '../server/preuve';

const pages = [{ title: 'Hapoel Rishon vs Petah Tikva', url: 'u', extrait: 'Full time: Hapoel Rishon LeZion 2-1 Hapoel Petah Tikva. Corners: 4 - 6.' }];

test('calendrier : 5 min, puis toutes les 10 min pendant 40 min, puis FreeLLM', () => {
  expect([4, 5, 15, 45].map((a) => dus(DELAIS, a))).toEqual([0, 1, 2, 5]);
  expect([50, 55].map((a) => dus(RELAIS, a))).toEqual([0, 1]);
});

test('FreeLLM : rien sans passage recopié qui contient les nombres', () => {
  const p = (t: object) => prouve(t, pages, 'Hapoel Rishon LeZion', 'Hapoel Petah Tikva');
  expect(p({ butsDom: 2, butsExt: 1, preuve: 'Hapoel Rishon LeZion 2-1 Hapoel Petah Tikva' })?.url).toBe('u');
  expect(p({ cornersDom: 4, cornersExt: 6, preuve: 'Corners: 4 - 6.' })?.url).toBe('u');
  expect(p({ butsDom: 3, butsExt: 1, preuve: 'Hapoel Rishon LeZion 2-1 Hapoel Petah Tikva' })).toBeNull(); // nombre absent
  expect(p({ butsDom: 3, butsExt: 0, preuve: 'Full time 3-0 for Hapoel' })).toBeNull(); // passage inventé
  expect(p({ preuve: 'Corners: 4 - 6.' })).toBeNull();
  expect(prouve({ cornersDom: 4, cornersExt: 6, preuve: 'Corners: 4 - 6.' }, pages, 'Arsenal', 'Chelsea')).toBeNull(); // autre match
});

test('match arrêté : reconnu, sans confondre avec des joueurs suspendus', () => {
  const a = (extrait: string) => arretee({ title: 'Hapoel Rishon vs Petah Tikva', url: 'u', extrait }, 'Hapoel Rishon LeZion', 'Hapoel Petah Tikva');
  expect([a('match abandoned (Israel Cup)'), a('Suspended 5 \\- 1'), a('two suspended players miss out'), a('Full Time 2-1')]).toEqual([true, true, false, false]);
});
