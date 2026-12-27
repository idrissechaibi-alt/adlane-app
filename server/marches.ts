// Les 10 marchés du Scouting et leurs pourcentages : la formule de l'app seule, FreeLLM n'écrit que le texte.
// Un marché sans donnée n'est pas proposé, et les cotes seules n'en proposent aucun (elles pèsent 20 % au plus).
import { computeDixonColesModel, estimateExpectedGoalsFromMarket, lineNearMean, poissonOverProb } from '../src/core/poisson';
import type { AIAnalysisOutput } from '../src/core/omniroute';

type Buts = { home: number; away: number };
type Cotes = { home: number; draw: number; away: number; btts_yes: number; btts_no: number; over_2_5: number; under_2_5: number };
type Moyennes = { home: { cornersFor: number; cardsFor: number }; away: { cornersFor: number; cardsFor: number } };

const MI_TEMPS = 0.45; // part des buts marqués avant la pause

export function marches(home: string, away: string, cotes: Cotes, buts: Buts | null, moyennes: Moyennes | null): AIAnalysisOutput['markets'] {
  const out: AIAnalysisOutput['markets'] = [];
  /** La possibilité la plus probable parmi celles d'un marché : [chance, libellé, cote]. */
  const garder = (market: string, ...choix: Array<[number, string, number?]>) => {
    const [p, selection, c] = choix.sort((a, b) => b[0] - a[0])[0];
    out.push({ market, selection, estimated_prob: +p.toFixed(3), odds: c && c > 1 ? c : null, confidence: p >= 0.7 ? 'Élevé' : p >= 0.55 ? 'Moyen' : 'Faible', reasoning: '' } as AIAnalysisOutput['markets'][number]);
  };
  if (buts) {
    const marche = estimateExpectedGoalsFromMarket(cotes);
    const xg = marche ? { home: 0.8 * buts.home + 0.2 * marche.home, away: 0.8 * buts.away + 0.2 * marche.away } : buts;
    const M = computeDixonColesModel(xg.home, xg.away), p = M.prob1X2, total = xg.home + xg.away;
    const mt = computeDixonColesModel(xg.home * MI_TEMPS, xg.away * MI_TEMPS).prob1X2;
    garder('1X2', [p.home, `${home} gagne`, cotes.home], [p.draw, 'Match nul', cotes.draw], [p.away, `${away} gagne`, cotes.away]);
    garder('double_chance', [p.home + p.draw, `${home} ou match nul`], [p.draw + p.away, `Match nul ou ${away}`], [p.home + p.away, `${home} ou ${away}`]);
    garder('BTTS', [M.probBTTS.yes, 'Les deux équipes marquent : Oui', cotes.btts_yes], [M.probBTTS.no, 'Les deux équipes marquent : Non', cotes.btts_no]);
    const plus25 = poissonOverProb(total, 2.5), plus15 = poissonOverProb(total, 1.5), butAvant = poissonOverProb(total * MI_TEMPS, 0.5);
    garder('OU_2_5', [plus25, 'Plus de 2,5 buts', cotes.over_2_5], [1 - plus25, 'Moins de 2,5 buts', cotes.under_2_5]);
    garder('OU_1_5', [plus15, 'Plus de 1,5 buts'], [1 - plus15, 'Moins de 1,5 buts']);
    garder('1ere_mi_temps', [butAvant, 'Plus de 0,5 but en 1re mi-temps'], [1 - butAvant, 'Moins de 0,5 but en 1re mi-temps']);
    garder('mi_temps_1X2', [mt.home, `${home} mène à la mi-temps`], [mt.draw, 'Match nul à la mi-temps'], [mt.away, `${away} mène à la mi-temps`]);
    const [favori, autre] = p.home >= p.away ? [home, away] : [away, home];
    const large = M.scoreMatrix.reduce((s, l, i) => s + l.reduce((t, q, j) => t + ((favori === home ? i - j : j - i) >= 2 ? q : 0), 0), 0);
    garder('handicap', [large, `${favori} -1,5`], [1 - large, `${autre} +1,5`]);
  }
  for (const [market, mot, lambda] of moyennes
    ? ([['corners', 'corners', moyennes.home.cornersFor + moyennes.away.cornersFor], ['cartons', 'cartons', moyennes.home.cardsFor + moyennes.away.cardsFor]] as const)
    : []) {
    if (!(lambda > 0)) continue;
    const ligne = lineNearMean(lambda), p = poissonOverProb(lambda, ligne), dit = String(ligne).replace('.', ',');
    garder(market, [p, `Plus de ${dit} ${mot}`], [1 - p, `Moins de ${dit} ${mot}`]);
  }
  return out;
}
