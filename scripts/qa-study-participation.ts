import assert from 'node:assert/strict';
import express from 'express';
import { once } from 'node:events';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { STUDY1_FORMAL_PARTICIPANT_HASHES } from '../src/server/study1FormalParticipantHashes';
import { formalStudy1ParticipantHash, normalizeStudyParticipantMetadata } from '../src/server/studyParticipantMetadata';
import { planStudyParticipantUpdates } from '../src/server/studyParticipantUpdates';
import { createStudyParticipantRouter } from '../src/server/studyParticipantRoutes';
import { authenticateManagement, createPasswordRecord } from '../src/server/auth';
import { getAllSessionsForManagement, getStudentRecordsForManagement, managementSessionsWithAssignments, learningCodeKey, reissueStudentCode, resolveStudentByCode, updateStudentResearchAssignments } from '../src/server/persistence';
import { buildResearchDashboardData, buildResearchExportDataSets, filterResearchExportDataSets } from '../src/server/researchDashboard';
import { buildResearchDailyAggregateDocuments, researchDailyAggregateDocumentsToDashboardSessions } from '../src/server/researchDailyAggregates';
import { buildRq1ChoiceRows } from '../src/server/researchRq1Analysis';
import { buildRq1ComparisonAllocationPlan } from '../src/server/researchRq1Allocation';
import { buildRq1ParticipationPreflight, rq1FormalParticipantsFromStudents } from '../src/server/researchRq1Targets';
import { buildRq2Candidates } from '../src/server/researchRq2Sampling';
import { getRq2Items, getRq2ReliabilityCodes } from '../src/server/researchRq2Persistence';
import { getRq3Items } from '../src/server/researchRq3Persistence';
import { getAllQuestionnaireRecords, QUESTIONNAIRE_ITEMS } from '../src/server/questionnaireResearch';
import { getPersonaChoiceReasonRecords } from '../src/server/personaChoiceReasonAnalysis';
import { getAllReflectionRecordsForTeacher } from '../src/server/reflectionPersistence';
import { buildResearchLessonReflectionRows } from '../src/server/researchLessonReflectionExport';
import { buildStreamingPreparationFromSessions, buildStreamingRowsForPage } from '../src/server/researchStreamingExportRuntime';
import { ingestQuestionnaireAutoSubmission, QUESTIONNAIRE_PRE_FORM_ID } from '../src/server/questionnaireAutoSync';
import { createResearchRq1Router } from '../src/server/researchRq1Routes';
import type { StudyScheduleRecord } from '../src/server/studySchedulePersistence';

// All fixtures are synthetic. No cloud credential or production write is used.
const hash = formalStudy1ParticipantHash('qa-legacy-only');
STUDY1_FORMAL_PARTICIPANT_HASHES.add(hash);
assert.equal(normalizeStudyParticipantMetadata({ studentId: 'qa-legacy-only', classId: '5-1', attendanceNumber: 1 }).formalStudyParticipant, true);
assert.equal(normalizeStudyParticipantMetadata({ studentId: 'qa-legacy-only', classId: '5-1', attendanceNumber: 1, formalStudyParticipant: false }).formalStudyParticipant, false);
assert.equal(normalizeStudyParticipantMetadata({ classId: '6-C1', attendanceNumber: 1, formalStudyParticipant: false }).formalStudyParticipant, false);

const collections = new Map<string, Map<string, Record<string, any>>>();
let tick = 0, commitCount = 0, forceConflict = false;
const rq1PageTokens: string[] = [];
function collection(name: string) { if (!collections.has(name)) collections.set(name, new Map()); return collections.get(name)!; }
function put(name: string, id: string, data: Record<string, any>) {
  collection(name).set(id, { ...structuredClone(data), _name: `projects/qa/databases/(default)/documents/${name}/${id}`, _updateTime: `2026-11-30T00:00:00.${String(++tick).padStart(6, '0')}Z` });
}
function encode(v: any): any {
  if (typeof v === 'boolean') return { booleanValue: v };
  if (typeof v === 'number') return { integerValue: String(v) };
  if (typeof v === 'string') return { stringValue: v };
  if (Array.isArray(v)) return { arrayValue: { values: v.map(encode) } };
  if (v == null) return { nullValue: null };
  return { mapValue: { fields: Object.fromEntries(Object.entries(v).map(([k, x]) => [k, encode(x)])) } };
}
function decode(v: any): any {
  if ('booleanValue' in v) return v.booleanValue;
  if ('stringValue' in v) return v.stringValue;
  if ('integerValue' in v) return Number(v.integerValue);
  if ('arrayValue' in v) return (v.arrayValue.values || []).map(decode);
  if ('mapValue' in v) return Object.fromEntries(Object.entries(v.mapValue.fields || {}).map(([k, x]) => [k, decode(x)]));
  return null;
}
function document(row: Record<string, any>) {
  const { _name, _updateTime, ...fields } = row;
  return { name: _name, updateTime: _updateTime, fields: Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, encode(v)])) };
}
const realFetch = globalThis.fetch;
globalThis.fetch = async (input: any, init?: RequestInit) => {
  const url = String(input);
  if (url.startsWith('http://metadata.google.internal/')) return Response.json({ access_token: 'qa-token', expires_in: 3600 });
  assert.ok(url.startsWith('https://firestore.googleapis.com/'), `unexpected outbound request: ${url}`);
  const suffix = url.split('/documents')[1];
  if (suffix.startsWith(':commit')) {
    const { writes } = JSON.parse(String(init?.body));
    if (forceConflict) { forceConflict = false; return Response.json({ error: { status: 'FAILED_PRECONDITION' } }, { status: 400 }); }
    for (const w of writes) {
      const [name, id] = w.update.name.split('/documents/')[1].split('/');
      const current = collection(name).get(id);
      if (w.currentDocument?.updateTime && current?._updateTime !== w.currentDocument.updateTime) return Response.json({ error: { status: 'FAILED_PRECONDITION' } }, { status: 400 });
      if (w.currentDocument?.exists === false && current) return Response.json({ error: { status: 'ALREADY_EXISTS' } }, { status: 409 });
    }
    for (const w of writes) {
      const [name, id] = w.update.name.split('/documents/')[1].split('/');
      const fields = Object.fromEntries(Object.entries(w.update.fields).map(([k, v]) => [k, decode(v)]));
      put(name, id, { ...collection(name).get(id), ...fields });
    }
    commitCount++;
    return Response.json({ writeResults: [] });
  }
  if (suffix.startsWith(':runQuery')) {
    const { structuredQuery: q } = JSON.parse(String(init?.body));
    let rows = [...collection(q.from[0].collectionId).values()];
    const filters = q.where?.compositeFilter?.filters || (q.where ? [q.where] : []);
    for (const f of filters) if (f.fieldFilter) rows = rows.filter(r => r[f.fieldFilter.field.fieldPath] === decode(f.fieldFilter.value));
    return Response.json(rows.map(row => ({ document: document(row) })));
  }
  const [name, id] = suffix.split('?')[0].slice(1).split('/').map(decodeURIComponent);
  if (id) { const row = collection(name).get(id); return row ? Response.json(document(row)) : new Response('', { status: 404 }); }
  const search = new URL(url).searchParams;
  const fields = search.getAll('mask.fieldPaths');
  if (name === 'sessions' && fields.includes('history')) {
    const pageToken = search.get('pageToken') || '';
    rq1PageTokens.push(pageToken);
    const rows = [...collection(name).values()];
    const page = pageToken ? rows.slice(1) : rows.slice(0, 1);
    return Response.json({
      documents: page.map((row) => document({
        ...Object.fromEntries(fields.filter((field) => field in row).map((field) => [field, row[field]])),
        _name: row._name,
      })),
      nextPageToken: pageToken ? '' : 'test-second-page',
    });
  }
  return Response.json({ documents: [...collection(name).values()].map(document) });
};
const savedEnv = { ...process.env };
process.env.LEARNING_CODE_PEPPER = 'qa-only-pepper';
process.env.MANAGEMENT_SESSION_SECRET = 'qa-only-session';
process.env.MANAGEMENT_ACCOUNTS_JSON = JSON.stringify([{ username: 'qa', role: 'researcher', ...createPasswordRecord('qa-only') }, { username: 'teacher', role: 'teacher', ...createPasswordRecord('qa-only') }]);

const base = { active: true, attendanceNumber: 1, createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z' };
put('students', 'a', { ...base, studentId: 'qa-a', researchId: 'R999991', classId: '6-1', formalStudyParticipant: true, studySiteId: 'site_a', schoolCondition: 'intervention', studyGradeLevel: 6, studyStartDate: '2026-09-17', assignedPartnerCountry: 'UK', learningId: 'AAAA' });
put('students', 'b', { ...base, studentId: 'qa-legacy-only', researchId: 'R999992', classId: '5-1', assignedPartnerCountry: '', learningId: 'BBBB' });
put('students', 'b-old', { ...collection('students').get('b'), active: false, learningId: 'BBBC' });
put('students', 'c', { ...base, studentId: 'qa-c', researchId: 'R999993', classId: '6-C1', learningId: 'CCCC' });
const rawSessions: Record<string, any>[] = ['a', 'b', 'c'].map(id => {
  const student = collection('students').get(id)!;
  const start = Date.parse('2026-10-07T01:00:00Z');
  return { ...student, sessionId: `qa-session-${id}`, aiStudentId: 'emma_usa', personaId: 'emma_usa', topic: 'intro', targetDurationMinutes: 1,
    formalStudyParticipant: true, schoolCondition: id === 'c' ? 'comparison' : 'intervention', studySiteId: id === 'c' ? 'site_b' : 'site_a',
    localDate: '2026-10-07', startedAt: new Date(start).toISOString(), endedAt: new Date(start + 60_000).toISOString(), actualDurationSeconds: 60,
    totalTurns: 1, totalChildWords: 3,
    history: [{ id: `ai-${id}`, sender: 'ai', englishText: 'Hello.', timestamp: start }, { id: `child-${id}`, sender: 'child', englishText: 'I like soccer.', timestamp: start + 10_000 }],
    reflection: { scaleVersion: '4point-v1', conveyedIdeas: 3, understoodPartner: 3, noticedLanguageCulture: 3 }, systemEvents: [{ type: 'session_finish', timestamp: start + 60_000 }] };
});
for (const row of rawSessions) put('sessions', row.sessionId, row);
const schedules = ['5-1', '6-1', '6-C1'].map(classId => ({ classId, revision: 1, appStartDate: '2026-09-17', nationalityRevealDate: '2026-10-10', announcedVisitorCountries: ['United States'], announcedVisitorCountryCounts: {}, videoViewDate: '', assignmentRevealDate: '2026-10-20', exchangeDate: '2026-11-01', updatedAt: '', updatedBy: 'qa', history: [] })) as StudyScheduleRecord[];
for (const row of rawSessions) {
  put('student_questionnaires', row.researchId, { researchId: row.researchId, classId: row.classId, gradeLevel: row.classId.startsWith('5') ? 5 : 6, surveyWave: 'pre_app', items: Object.fromEntries(QUESTIONNAIRE_ITEMS.map(item => [item.id, 3])), submittedAt: '2026-10-07T00:00:00Z' });
  put('persona_choice_reason_responses', row.researchId, { researchId: row.researchId });
  put('lesson_reflections', row.researchId, { ...row, reflectionId: row.researchId, status: 'submitted', todayGoal: 'Hello', reflectionText: 'Hello', goalRating: 3, communicationRating: 3 });
  for (const name of ['research_rq2_items', 'research_rq3_items']) put(name, row.researchId, { researchId: row.researchId, runId: 'qa-run', sequenceId: row.researchId });
  put('research_rq2_reliability', row.researchId, { runId: 'qa-run', sequenceId: row.researchId });
}

const app = express(); app.use(express.json()); app.use('/api/management', createStudyParticipantRouter()); app.use('/api/management', createResearchRq1Router()); app.use(express.static('public'));
const server = app.listen(0, '127.0.0.1'); await once(server, 'listening');
const origin = `http://127.0.0.1:${(server.address() as any).port}`;
const cookie = `mgmt_session=${authenticateManagement('qa', 'qa-only')!.token}`;
async function request(path: string, payload?: any, auth = cookie) {
  return realFetch(origin + '/api/management/' + path, { method: payload ? 'POST' : 'GET', headers: { Cookie: auth, 'Content-Type': 'application/json' }, ...(payload ? { body: JSON.stringify(payload) } : {}) });
}
try {
  assert.equal((await request('study-participants', undefined, '')).status, 401);
  const teacher = `mgmt_session=${authenticateManagement('teacher', 'qa-only')!.token}`;
  assert.equal((await request('study-participants/metadata', { participants: [] }, teacher)).status, 401);
  const before = await (await request('study-participants')).json() as any;
  assert.equal(before.counts.total, 3);
  const publicJson = JSON.stringify(before);
  for (const field of ['learningId', 'studentId', 'attendanceNumber', '_name']) assert.ok(!publicJson.includes(`"${field}"`), 'researcher roster must stay anonymous');
  const preflight = buildRq1ParticipationPreflight(await getStudentRecordsForManagement());
  assert.deepEqual(preflight.reasonCounts, { country_blank: 1 });
  assert.equal(preflight.issues[0].researchId, 'R999992');
  const b = before.roster.find((r: any) => r.researchId === 'R999992');
  const change = { researchId: b.researchId, formalStudyParticipant: false, reasonCode: 'not_participating', expectedRevision: b.revision, expectedClassId: b.classId, confirmedResearchId: b.researchId };
  const original = structuredClone(collection('students').get('b'))!;
  assert.throws(() => planStudyParticipantUpdates([{ ...change, reasonCode: 'private free text' }], [...collection('students').values()], 'qa'), /INVALID_RESEARCH_PARTICIPATION_REASON/);
  assert.equal((await request('study-participants/metadata', { participants: [{ ...change, confirmedResearchId: 'R999991' }] })).status, 400);
  assert.equal(commitCount, 0);
  assert.equal((await request('study-participants/metadata', { participants: [{ ...change, expectedClassId: '6-2' }] })).status, 400);
  assert.equal((await request('study-participants/metadata', { participants: [change, { ...change, researchId: 'R999998' }] })).status, 400, 'invalid later input must not partially commit');
  assert.equal(commitCount, 0);
  forceConflict = true;
  assert.equal((await request('study-participants/metadata', { participants: [change] })).status, 409);
  assert.equal(collection('students').get('b')?.formalStudyParticipant, undefined);
  assert.equal((await request('study-participants/metadata', { participants: [change] })).status, 200);
  assert.equal(commitCount, 1, 'all historical codes must change atomically');
  assert.equal(collection('students').get('b-old')?.formalStudyParticipant, false);
  const changed = collection('students').get('b')!;
  for (const key of ['studentId', 'researchId', 'learningId', 'classId', 'active', 'assignedPartnerCountry', 'createdAt']) assert.deepEqual(changed[key], original[key]);
  assert.equal(changed.researchStudyMetadataHistory.length, 1);
  assert.throws(() => planStudyParticipantUpdates([{ researchId: b.researchId, formalStudyParticipant: true, studySiteId: 'site_a', schoolCondition: 'intervention', studyGradeLevel: 5 }], [...collection('students').values()], 'qa'), /RESEARCH_PARTICIPANT_CONFIRMATION_REQUIRED/, 'bulk activation cannot undo an explicit exclusion');
  assert.equal(changed.researchStudyMetadataHistory[0].reasonCode, 'not_participating');
  assert.equal((await request('study-participants/metadata', { participants: [change] })).status, 409, 'stale review must be rejected');

  const students = await getStudentRecordsForManagement();
  const current = await getAllSessionsForManagement();
  const formal = filterResearchExportDataSets(buildResearchExportDataSets(current), { dataScope: 'main', schoolCondition: 'all' });
  assert.deepEqual(formal.sessions.map(r => r.research_id).sort(), ['R999991', 'R999993']);
  assert.ok(formal.utterances.every(r => r.research_id !== 'R999992'));
  assert.ok(formal.expressions.every(r => r.research_id !== 'R999992'));
  const aggregate = managementSessionsWithAssignments(researchDailyAggregateDocumentsToDashboardSessions(buildResearchDailyAggregateDocuments(rawSessions)), students);
  const dashboard = buildResearchDashboardData(aggregate, { dataScope: 'main', schoolCondition: 'all' }) as any;
  assert.equal(dashboard.metrics.participantCount, 2, 'stale daily aggregates must rejoin the current roster before WPM/metrics');
  assert.equal(dashboard.metrics.totalSessions, 2);
  const participants = rq1FormalParticipantsFromStudents(students);
  const plan = buildRq1ComparisonAllocationPlan(participants, 'qa-fixed-seed');
  assert.deepEqual(plan, buildRq1ComparisonAllocationPlan([...participants].reverse(), 'qa-fixed-seed'), 'seed and input must remain reproducible');
  assert.equal(plan.gradeSummaries[0].interventionCountryCounts['United Kingdom'], 1);
  assert.equal(buildRq1ParticipationPreflight(students).ready, true);
  const unrecognized = students.map(r => r.researchId === 'R999991' ? { ...r, assignedPartnerCountry: 'unrecognized country' } : r);
  assert.equal(buildRq1ParticipationPreflight(unrecognized).issues[0].reason, 'country_unrecognized');
  const analysisRows = current.map(r => ({ session_id: r.sessionId, dialogue_analysis_included: 1, lesson_context_final: 'in_lesson' }));
  const choices = buildRq1ChoiceRows({ rawSessions: current, schedules, analysisSessionRows: analysisRows, participants: participants.map(r => ({ ...r, targetCountry: r.assignedPartnerCountry })) });
  assert.ok(choices.length > 0 && choices.every(r => r.research_id !== 'R999992'));
  assert.equal((await request('research-rq1/bundle.zip', undefined, '')).status, 401);
  const bundle = await request('research-rq1/bundle.zip');
  assert.equal(bundle.status, 200);
  assert.equal(bundle.headers.get('Content-Type'), 'application/zip');
  assert.equal(bundle.headers.get('Cache-Control'), 'no-store');
  assert.deepEqual(rq1PageTokens, ['', 'test-second-page']);
  const archive = Buffer.from(await bundle.arrayBuffer());
  const rq1Page = await readFile('public/research-rq1.html', 'utf8');
  const validator = rq1Page.slice(rq1Page.indexOf('const rq1BundleEntries'), rq1Page.indexOf('async function downloadRq1Bundle'));
  const assertZip = runInNewContext(validator + '\nassertCompleteRq1Bundle', { DataView, TextDecoder }) as (blob: Blob) => Promise<void>;
  await assertZip(new Blob([archive]));
  await assert.rejects(assertZip(new Blob([archive.subarray(0, -3)])), /RQ1_ZIP_INCOMPLETE/);
  const members = new Map<string, string>();
  let fileOffset = 0;
  while (archive.readUInt32LE(fileOffset) === 0x04034b50) {
    const nameStart = fileOffset + 30;
    const nameEnd = nameStart + archive.readUInt16LE(fileOffset + 26);
    const dataStart = nameEnd + archive.readUInt16LE(fileOffset + 28);
    const dataEnd = dataStart + archive.readUInt32LE(fileOffset + 18);
    members.set(archive.toString('utf8', nameStart, nameEnd), archive.toString('utf8', dataStart, dataEnd));
    fileOffset = dataEnd;
  }
  assert.equal(members.size, 6);
  assert.equal(JSON.parse(members.get('rq1_manifest.json')!).row_counts.persona_choices, 2);
  assert.doesNotMatch(members.get('persona_choices.csv')!, /R999992/);
  assert.equal(members.get('persona_choices.csv')!.slice(1), await (await request('research-rq1/persona_choices.csv')).text());
  const rq2 = buildRq2Candidates(current, schedules, { lessonOnly: false });
  assert.ok(rq2.length > 0 && rq2.every(r => r.researchId !== 'R999992'));
  for (const read of [getRq2Items, getRq3Items, getRq2ReliabilityCodes]) assert.deepEqual((await read('qa-run')).map(r => r.sequenceId).sort(), ['R999991', 'R999993']);
  const preparation = buildStreamingPreparationFromSessions(current, schedules, '');
  const streamed = buildStreamingRowsForPage(current, preparation, schedules, '', { dataScope: 'main', schoolCondition: 'all' }, 'sessions');
  assert.deepEqual(streamed.map(r => r.research_id).sort(), ['R999991', 'R999993']);
  assert.deepEqual((await getAllQuestionnaireRecords()).map(r => r.researchId).sort(), ['R999991', 'R999993']);
  assert.equal((await getPersonaChoiceReasonRecords()).length, 2);
  assert.equal(buildResearchLessonReflectionRows(await getAllReflectionRecordsForTeacher(), { dataScope: 'main', schoolCondition: 'all' }).length, 2);

  // Reinstatement immediately affects cached questionnaires without rewriting answers.
  const latest = await (await request('study-participants')).json() as any;
  const row = latest.roster.find((r: any) => r.researchId === 'R999992');
  assert.equal((await request('study-participants/metadata', { participants: [{ ...change, formalStudyParticipant: true, studySiteId: 'site_a', schoolCondition: 'intervention', studyGradeLevel: 5, studyStartDate: '2026-09-17', reasonCode: 'participation_confirmed', expectedRevision: row.revision }] })).status, 200);
  assert.equal((await getAllQuestionnaireRecords()).length, 3, 'raw-answer cache must be filtered using the current roster on every read');
  const reincluded = (await getStudentRecordsForManagement()).find(r => r.researchId === b.researchId)!;
  assert.equal((await request('study-participants/metadata', { participants: [{ ...change, expectedRevision: reincluded.participationRevision }] })).status, 200);
  assert.equal((await getAllQuestionnaireRecords()).length, 2);
  await reissueStudentCode('qa-legacy-only', 'BBBB');
  const byCode = await resolveStudentByCode('BBBB');
  assert.equal(byCode?.formalStudyParticipant, false, 'reissuing a code must never revive fallback participation');
  assert.equal(byCode?.researchId, 'R999992');
  await updateStudentResearchAssignments([{ researchId: 'R999992', assignedPartnerCountry: 'Poland' }], 'qa');
  assert.equal((await resolveStudentByCode('BBBB'))?.formalStudyParticipant, false, 'country updates must not undo reviewed exclusion');
  assert.equal(collection('students').get(learningCodeKey('BBBB'))?.researchStudyMetadataHistory.length, 3);
  assert.equal(collection('students').size, 5);
  assert.equal(collection('sessions').size, 3);
  assert.equal(collection('student_questionnaires').size, 3);
  assert.deepEqual([...collection('sessions').values()].map(r => r.history), rawSessions.map(r => r.history), 'raw dialogue must remain unchanged');
  const page = await readFile('public/study-participants.html', 'utf8');
  assert.ok(page.includes('confirmedResearchId') && page.includes('expectedRevision') && page.includes('required'));
  console.log('Study participation QA: PASS (confirmation, atomic conflict, legacy/comparison exclusion, RQ1/2/3, questionnaire caches, WPM, formal/streaming CSV, reflection, code reissue, raw preservation)');
  // Explicit comparison exclusions cannot use the pre-activation PRE exception.
  const c = collection('students').get('c')!;
  put('students', learningCodeKey('CCCC'), { ...c, formalStudyParticipant: false });
  collection('students').delete('c');
  await assert.rejects(() => ingestQuestionnaireAutoSubmission({ formId: QUESTIONNAIRE_PRE_FORM_ID, formResponseId: 'qa-only', submittedAt: '2026-10-07T00:00:00Z', learningCode: 'CCCC', answers: {} }), /NOT_FORMAL_STUDY1_PARTICIPANT/);
  put('students', learningCodeKey('CCCC'), c);
  if (process.env.STUDY_PARTICIPATION_PREVIEW === '1') {
    app.get('/qa-login', (_req, res) => { res.setHeader('Set-Cookie', `${cookie}; Path=/; HttpOnly; SameSite=Strict`); res.redirect('/study-participants.html'); });
    console.log(`Synthetic preview: ${origin}/study-participants.html (use /qa-login for the test-only session)`);
    await new Promise(() => {});
  }
} finally {
  server.close(); globalThis.fetch = realFetch; STUDY1_FORMAL_PARTICIPANT_HASHES.delete(hash);
  for (const key of Object.keys(process.env)) if (!(key in savedEnv)) delete process.env[key];
  Object.assign(process.env, savedEnv);
}
