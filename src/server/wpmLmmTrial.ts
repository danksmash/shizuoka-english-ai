import { fitTrial, inLmmScope, type LmmScope, type TrialObservation } from './questionnaireLmmTrial';
import type { StudyScheduleRecord } from './studySchedulePersistence';

type Row = Record<string, unknown>;
type Schedule = Pick<StudyScheduleRecord, 'classId' | 'appStartDate' | 'exchangeDate'>;
const waves = ['pre_app', 'mid_pre_reveal', 'post_pre_exchange'] as const;

// Use the same three periods as the Study 1 report. Calendar boundaries are
// computed before quality filters, so missing sessions cannot shift a lesson.
export function buildWpmTrial(rows: Row[], schedules: Schedule[], scope: LmmScope, activeOnly: boolean) {
  const schedule = new Map(schedules.map(s => [s.classId, s]));
  const comparisonDays = new Map<string, Set<string>>();
  const lessons = rows.filter(row => {
    const condition = row.school_condition;
    if (condition !== 'intervention' && condition !== 'comparison') return false;
    if (Number(row.formal_study_participant) !== 1 || row.lesson_context_inferred !== 'in_lesson'
        || !inLmmScope(scope, Number(row.grade_level), condition)) return false;
    const id = String(row.class_id);
    const dates = schedule.get(id);
    const day = String(row.local_date || '');
    if (!dates?.appStartDate || day < dates.appStartDate || (dates.exchangeDate && day > dates.exchangeDate)) return false;
    if (condition === 'comparison') {
      const days = comparisonDays.get(id) || new Set<string>();
      days.add(day);
      comparisonDays.set(id, days);
    }
    return true;
  });
  const calendar = new Map([...comparisonDays].map(([id, days]) => [id, [...days].sort()]));
  const totals = new Map<string, { observation: TrialObservation; seconds: number; words: number }>();
  let sessions = 0;
  let legacy = 0;
  for (const row of lessons) {
    const seconds = Number(row.analysis_duration_seconds);
    const words = Number(row.child_total_words);
    const researchId = String(row.research_id || '').trim();
    if (!researchId || row.duration_quality !== 'valid' || Number(row.session_completed) !== 1 ||
        !['complete', 'missing_reflection'].includes(String(row.data_quality_flag)) ||
        !Number.isFinite(seconds) || seconds <= 0 || !Number.isSafeInteger(words) || words < 0 ||
        row.child_total_words == null || row.child_total_words === '') continue;
    const measured = row.duration_quality_reason === 'measured_active_time';
    if (activeOnly && !measured) continue;
    const condition = row.school_condition === 'comparison' ? 'comparison' : 'intervention';
    const id = String(row.class_id);
    const day = String(row.local_date);
    let index = ['period1', 'period2', 'period3'].indexOf(String(row.analysis_period));
    if (condition === 'comparison') {
      const lesson = calendar.get(id)!.indexOf(day);
      if (lesson < 0 || lesson >= 8) continue;
      index = lesson < 4 ? 0 : lesson < 6 ? 1 : 2;
    } else if (id === '6-1' && day === '2026-11-20' && schedule.get(id)?.exchangeDate === day
        && /^08:[123]\d:/.test(String(row.local_start_time))) {
      // Confirmed pre-exchange morning lesson on the exchange date.
      index = 2;
    }
    if (index < 0) continue;
    const key = JSON.stringify([condition, researchId, index]);
    const total = totals.get(key) || {
      observation: { researchId, grade: Number(row.grade_level), wave: waves[index], condition, value: 0 },
      words: 0, seconds: 0,
    };
    total.seconds += seconds;
    total.words += words;
    totals.set(key, total);
    sessions++;
    if (!measured) legacy++;
  }
  const observations = [...totals.values()].map(({ observation, words, seconds }) =>
    ({ ...observation, value: 60 * words / seconds }));
  const result = fitTrial(observations, 'wpm', scope);
  return { ...result, sessions, legacy, activeOnly };
}
