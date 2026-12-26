import assert from 'node:assert/strict';
import { buildWpmTrial } from '../src/server/wpmLmmTrial';
import { buildQuestionnaireLmmTrial, buildQuestionnaireLmmTrialBundle } from '../src/server/questionnaireLmmTrial';
import { buildQuestionnaireTimingAudit } from '../src/server/questionnaireTimingAudit';
import {
  QUESTIONNAIRE_INSTRUMENT_VERSION,
  QUESTIONNAIRE_ITEMS,
  calculateQuestionnaireScores,
  type QuestionnaireItemScores,
  type QuestionnaireRecord,
  type QuestionnaireWave,
} from '../src/server/questionnaireResearch';
import type { StudyScheduleRecord } from '../src/server/studySchedulePersistence';

function assertClose(actual: number | null, expected: number, tolerance: number, label: string) {
  assert.ok(typeof actual === 'number' && Number.isFinite(actual), `${label} should be finite`);
  assert.ok(Math.abs(actual - expected) <= tolerance, `${label}: expected ${expected} ± ${tolerance}, got ${actual}`);
}

function scoresFromMean(seed: number): QuestionnaireItemScores {
  return Object.fromEntries(QUESTIONNAIRE_ITEMS.map((item, index) => {
    const raw = Math.max(1, Math.min(6, Math.round(seed + ((index % 3) - 1) * 0.25)));
    return [item.id, raw];
  })) as QuestionnaireItemScores;
}

function record(
  researchId: string,
  wave: QuestionnaireWave,
  seed: number,
  condition: 'intervention' | 'comparison' = 'intervention',
  classId = '5-1',
): QuestionnaireRecord {
  const items = scoresFromMean(seed);
  const scores = calculateQuestionnaireScores(items);
  const date = wave === 'pre_app' ? '2026-09-10' : wave === 'mid_pre_reveal' ? '2026-09-24' : '2026-10-08';
  return {
    responseId: `q-${researchId}-${wave}`,
    researchId,
    classId,
    gradeLevel: 5,
    dataScope: 'main',
    surveyWave: wave,
    surveyDate: date,
    submittedAt: `${date}T00:00:00.000Z`,
    instrumentVersion: QUESTIONNAIRE_INSTRUMENT_VERSION,
    items,
    ...scores,
    dataQualityFlag: 'complete',
    importedAt: '2026-09-10T00:00:00.000Z',
    schoolCondition: condition,
  } as QuestionnaireRecord;
}

const interventionOnly: QuestionnaireRecord[] = [];
for (let i = 0; i < 12; i += 1) {
  const jitter = (i % 4) * 0.2;
  interventionOnly.push(
    record(`I-${i}`, 'pre_app', 3 + jitter),
    record(`I-${i}`, 'mid_pre_reveal', 3.2 + jitter),
    record(`I-${i}`, 'post_pre_exchange', 3.8 + jitter),
  );
}
const within = buildQuestionnaireLmmTrial(interventionOnly, 'l2wtc');
assert.equal(within.mode, 'intervention_time_only');
assert.equal(within.status, 'ok');
assert.equal(within.nParticipants, 12);
assert.equal(within.complete3, 12);
const withinMidPost = within.contrasts.find((row) => row.id === 'mid_post');
assert.ok(withinMidPost);
assert.ok(typeof withinMidPost.estimate === 'number');
assert.ok((withinMidPost.estimate || 0) > 0);

const twoGroup: QuestionnaireRecord[] = [...interventionOnly];
for (let i = 0; i < 12; i += 1) {
  const jitter = (i % 4) * 0.2;
  twoGroup.push(
    record(`C-${i}`, 'pre_app', 3 + jitter, 'comparison', '5-2'),
    record(`C-${i}`, 'mid_pre_reveal', 3.2 + jitter, 'comparison', '5-2'),
    record(`C-${i}`, 'post_pre_exchange', 3.3 + jitter, 'comparison', '5-2'),
  );
}
const attitudeTrial = buildQuestionnaireLmmTrial(interventionOnly, 'attitude');
assert.equal(attitudeTrial.metric, 'attitude');
assert.equal(attitudeTrial.metricLabel, '主体的に学習に取り組む態度');
const grouped = buildQuestionnaireLmmTrial(twoGroup, 'l2wtc');
assert.equal(grouped.mode, 'group_time');
assert.equal(grouped.status, 'ok');
assert.equal(grouped.interventionParticipants, 12);
assert.equal(grouped.comparisonParticipants, 12);
const primary = grouped.contrasts.find((row) => row.id === 'mid_post');
assert.ok(primary);
assert.ok(typeof primary.estimate === 'number');
assert.ok((primary.estimate || 0) > 0, 'intervention Mid→Post change should exceed comparison in synthetic data');
assert.equal(grouped.estimationMethod, 'REML_random_intercept');
assert.equal(grouped.inferenceMethod, 'Wald_z_approximation');
// Independent reference fixture checked against statsmodels MixedLM REML.
assertClose(primary.estimate, 0.35, 1e-6, 'reference Mid→Post interaction estimate');
assertClose(primary.se, 0.090453, 2e-5, 'reference Mid→Post interaction SE');
assertClose(grouped.randomInterceptVariance, 0.083182, 3e-5, 'reference random-intercept variance');
assertClose(grouped.residualVariance, 0.024545, 3e-5, 'reference residual variance');

const missingTwoGroup = twoGroup.filter((row) => !(
  (row.researchId === 'C-0' && row.surveyWave === 'mid_pre_reveal')
  || (row.researchId === 'I-1' && row.surveyWave === 'post_pre_exchange')
  || (row.researchId === 'C-2' && row.surveyWave === 'pre_app')
));
const missingFit = buildQuestionnaireLmmTrial(missingTwoGroup, 'l2wtc');
assert.equal(missingFit.status, 'ok');
assert.equal(missingFit.mode, 'group_time');
assert.equal(missingFit.nObservations, 69);
assert.equal(missingFit.complete3, 21);
assert.equal(missingFit.partialParticipants, 3);
const missingPrimary = missingFit.contrasts.find((row) => row.id === 'mid_post');
assert.ok(missingPrimary);
assertClose(missingPrimary.estimate, 0.365725, 2e-5, 'missing-data Mid→Post interaction estimate');
assertClose(missingPrimary.se, 0.094429, 5e-5, 'missing-data Mid→Post interaction SE');

const oneComparison: QuestionnaireRecord[] = [
  ...interventionOnly,
  record('C-ONLY', 'pre_app', 3, 'comparison', '5-2'),
  record('C-ONLY', 'mid_pre_reveal', 3.2, 'comparison', '5-2'),
  record('C-ONLY', 'post_pre_exchange', 3.3, 'comparison', '5-2'),
];
const earlyComparison = buildQuestionnaireLmmTrial(oneComparison, 'l2wtc');
assert.equal(earlyComparison.mode, 'group_time');
assert.equal(earlyComparison.status, 'insufficient_data');
assert.equal(earlyComparison.comparisonParticipants, 1);
assert.ok(earlyComparison.note.includes('実践校内分析へ自動的に戻らず'));

const inconsistentCondition = interventionOnly.map((row) => (
  row.researchId === 'I-0' && row.surveyWave === 'mid_pre_reveal'
    ? { ...row, schoolCondition: 'comparison' as const }
    : row
));
const inconsistentFit = buildQuestionnaireLmmTrial(inconsistentCondition, 'l2wtc');
assert.equal(inconsistentFit.status, 'invalid_data');
assert.equal(inconsistentFit.mode, 'group_time');
assert.equal(inconsistentFit.conditionConflictParticipants, 1);

const duplicateWave = [
  ...interventionOnly,
  { ...interventionOnly[0], responseId: 'q-duplicate-pre' },
];
const duplicateFit = buildQuestionnaireLmmTrial(duplicateWave, 'l2wtc');
assert.equal(duplicateFit.status, 'ok');
assert.equal(duplicateFit.duplicateWaveKeys, 1);
assert.equal(duplicateFit.nObservations, 35);
assert.equal(duplicateFit.complete3, 11);
assert.equal(duplicateFit.partialParticipants, 1);

assert.equal(duplicateFit.duplicateRows, 2);
assert.equal(grouped.schools.length, 2);
assert.equal(grouped.schools[0].condition, 'intervention');
assert.equal(grouped.schools[1].condition, 'comparison');
for (const school of grouped.schools) {
  assert.deepEqual(school.means.map(m => m.n), [12, 12, 12]);
  for (const m of school.means) {
    assert.ok(m.ciLow! < m.estimate! && m.ciHigh! > m.estimate!);
  }
  assertClose(school.changes[2].estimate, school.means[2].estimate! - school.means[0].estimate!, 2e-6, 'within-school change');
  for (const c of school.changes) assert.ok(c.pHolm! >= c.p! && c.pHolm! <= 1);
}
assertClose(grouped.schools[0].changes[1].estimate! - grouped.schools[1].changes[1].estimate!,
  primary.estimate!, 2e-6, 'difference of changes');
assert.equal(buildQuestionnaireLmmTrial(twoGroup, 'attitude', 'grade6').status, 'insufficient_data');
const bothGrades = [...interventionOnly, ...twoGroup.map(row => ({
  ...row, researchId: 'G6-' + row.researchId, gradeLevel: 6 as const,
}))];
const fifth = buildQuestionnaireLmmTrialBundle(bothGrades, 'grade5');
assert.equal(fifth.primary.nParticipants, 12);
assert.equal(fifth.primary.schools.length, 1);
assert.equal(fifth.persistence.metric, 'persistence');
assert.equal(fifth.self_regulation.metric, 'self_regulation');
const sixth = buildQuestionnaireLmmTrialBundle(bothGrades, 'grade6');
assert.equal(sixth.secondary.nParticipants, 24);
assert.equal(sixth.secondary.schools.length, 2);
assertClose(sixth.primary.contrasts[1].se, primary.se!, 1e-6, 'sixth grade reference SE');

const sessions = ['intervention', 'comparison'].flatMap((condition, group) =>
  Array.from({ length: 8 }, (_, day) => Array.from({ length: 8 }, (_, child) => ({
    formal_study_participant: 1, lesson_context_inferred: 'in_lesson', session_completed: 1,
    class_id: group ? '6-C1' : '6-2', grade_level: 6, school_condition: condition,
    research_id: condition + child, local_date: '2026-10-0' + (day + 1),
    analysis_period: group ? '' : day < 4 ? 'period1' : day < 6 ? 'period2' : 'period3',
    duration_quality: 'valid', duration_quality_reason: day ? 'measured_active_time' : 'legacy_plausible_duration',
    data_quality_flag: 'complete', child_total_words: 10 + child + (day + child) % 3 + day,
    analysis_duration_seconds: day % 2 ? 120 : 60,
  }))).flat());
const dates = ['6-C1', '6-2'].map(classId => ({ classId, appStartDate: '2026-10-01', exchangeDate: '2026-10-08' }));
const wpm = buildWpmTrial([...sessions,
  { ...sessions[0], lesson_context_inferred: 'outside_lesson' },
  { ...sessions[0], duration_quality: 'invalid' },
  { ...sessions[0], analysis_duration_seconds: 0 },
  { ...sessions[0], session_completed: 0 },
  { ...sessions[0], data_quality_flag: 'missing_core' },
], dates, 'grade6', false);
assert.equal(wpm.status, 'ok');
assert.equal(wpm.sessions, 128);
assert.equal(wpm.nObservations, 48);
assert.equal(wpm.complete3, 16);
assert.equal(wpm.legacy, 16);
assert.equal(buildWpmTrial(sessions, dates, 'all', true).sessions, 112);
assertClose(wpm.contrasts[2].estimate, 0, 1e-6, 'matching period changes');
const first = sessions.slice(0, 32).reduce((sum, r) => sum + r.child_total_words, 0) / (8 * 6);
assertClose(wpm.schools[1].means[0].estimate, first, 1e-6, 'weighted words per minute');
assert.ok(!JSON.stringify(wpm).includes('intervention0'));

const schedules: StudyScheduleRecord[] = [{
  classId: '5-1',
  revision: 1,
  appStartDate: '2026-09-10',
  nationalityRevealDate: '2026-09-24',
  announcedVisitorCountries: ['United States'],
  announcedVisitorCountryCounts: { 'United States': 1 },
  videoViewDate: '2026-10-01',
  assignmentRevealDate: '2026-10-01',
  exchangeDate: '2026-10-08',
  updatedAt: '',
  updatedBy: '',
  history: [],
}];
const timingOk = buildQuestionnaireTimingAudit(interventionOnly.filter((row) => row.classId === '5-1'), schedules);
assert.equal(timingOk.issueCount, 0);
assert.equal(timingOk.status, 'ok');
const timingUnavailable = buildQuestionnaireTimingAudit(interventionOnly.slice(0, 1), []);
assert.equal(timingUnavailable.status, 'unavailable');
const badPost = record('BAD', 'post_pre_exchange', 4, 'intervention', '5-1');
badPost.surveyDate = '2026-10-09';
const timingBad = buildQuestionnaireTimingAudit([badPost], schedules);
assert.equal(timingBad.issueCount, 1);
assert.equal(timingBad.issues[0].code, 'POST_AFTER_EXCHANGE');

console.log('Questionnaire LMM trial and timing audit QA: PASS');
