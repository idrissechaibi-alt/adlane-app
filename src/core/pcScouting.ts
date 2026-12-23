// PLANNING ET SCOUTING DU PC : le PC construit le planning du matin et fait analyser les matchs par Claude (server/matin.ts) ;
// le téléphone les rapatrie et les affiche, il ne calcule plus rien (choix de l'utilisateur, 23/12).
import AsyncStorage from './kvStore';
import { fetchRepoText } from './gitAutoSync';
import { importPreMatchOpinions, type PreMatchOpinion } from './coaches/coachPreMatch';
import type { AIAnalysisOutput } from './omniroute';
import type { ScoutingRecord } from './learnStore';
import { DailyPlan, getDailyPlan, saveDailyPlan } from './scheduler';

export const PC_PLAN_PATH = 'data/server/planning.json';
export const PC_SCOUTING_PATH = 'data/server/scouting.json';
const SCOUTING_KEY = '@pc_scouting';

export interface PcAnalysis {
  at: string;
  result: AIAnalysisOutput;
  trendInfo: string | null;
  sources: Array<{ title: string; url: string }>;
  outcome?: ScoutingRecord['outcome'] | null;
}
export interface PcScouting {
  day: string;
  analyses: Record<string, PcAnalysis>;
  avis: PreMatchOpinion[];
}

export const isPlan = (p: any): p is DailyPlan =>
  /^\d{4}-\d\d-\d\d$/.test(p?.date) && Array.isArray(p.slots) &&
  p.slots.every((s: any) => Array.isArray(s?.matches) && s.matches.every((m: any) => typeof m?.id === 'string' && typeof m.homeTeam === 'string' && typeof m.awayTeam === 'string' && Number.isFinite(Date.parse(m.kickoff_utc)) && m.odds));

const parse = (text: string | null): any => {
  try {
    return text ? JSON.parse(text) : null;
  } catch {
    return null;
  }
};

/** Planning du PC enregistré sur le téléphone ; un planning plus ancien que celui déjà là est ignoré. */
export async function pullPcPlan(): Promise<DailyPlan | null> {
  const plan = parse(await fetchRepoText(PC_PLAN_PATH));
  const current = await getDailyPlan().catch(() => null);
  if (!isPlan(plan) || (current && current.date > plan.date)) return current;
  await saveDailyPlan(plan);
  return plan;
}

export async function readPcScouting(): Promise<PcScouting | null> {
  return parse(await AsyncStorage.getItem(SCOUTING_KEY));
}

/** Analyses et avis d'avant-match du PC enregistrés sur le téléphone. */
export async function pullPcScouting(): Promise<PcScouting | null> {
  const s = parse(await fetchRepoText(PC_SCOUTING_PATH));
  if (typeof s?.day !== 'string' || typeof s.analyses !== 'object' || !s.analyses || !Array.isArray(s.avis)) return readPcScouting();
  await AsyncStorage.setItem(SCOUTING_KEY, JSON.stringify(s));
  await importPreMatchOpinions(s.avis);
  return s;
}
