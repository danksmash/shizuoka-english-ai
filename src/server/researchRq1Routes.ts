import express from 'express';
import { getPersonaChoiceReasonRecords } from './personaChoiceReasonAnalysis';
import { PERSONA_REASON_RQ1_LINK_HEADERS, buildPersonaReasonRq1LinkRows } from './personaReasonRq1Link';
import { requireManagementRole, type AuthenticatedRequest } from './auth';
import { getStudentRecordsForManagement, managementSessionsWithAssignments } from './persistence';
import { buildResearchAnalysisExportSessionRows, projectResearchAnalysisSessionPage } from './researchDashboard';
import { readResearchSessionPage } from './researchExportPaging';
import { auditLessonCoverage, getAllStudySchedules } from './studySchedulePersistence';
import { buildAnalysisSessionRowsFromExportRows } from './researchAnalysisSessions';
import {
  freezeRq1TargetTable,
  getRq1TargetStatus,
  initializeRq1InterventionTargets,
  saveRq1TargetMapping,
  unfreezeRq1TargetTable,
} from './researchRq1Targets';
import {
  RQ1_ANALYSIS_SPEC,
  RQ1_CHOICE_HEADERS,
  RQ1_PERIOD_SUMMARY_HEADERS,
  RQ1_TRANSITION_HEADERS,
  buildRq1ChoiceRowsFromSessionRows,
  buildRq1PeriodSummaryRows,
  buildRq1TransitionRows,
  serializeRq1Csv,
  type Rq1AnalysisParticipant,
} from './researchRq1Analysis';

const router = express.Router();

function text(value: unknown, max = 500) {
  return typeof value === 'string' ? value.trim().slice(0, max) : '';
}

function rq1ErrorStatus(message: string) {
  if (message.endsWith('_REQUIRED') || message === 'RQ1_INTERVENTION_ASSIGNMENTS_INCOMPLETE' || message === 'RQ1_PARTICIPATION_PREFLIGHT_FAILED' || message.endsWith('_INVALID') || message === 'RQ1_FORMAL_PARTICIPANT_NOT_FOUND') return 400;
  if (message.includes('FROZEN') || message.includes('NOT_READY') || message.includes('MUST_MATCH') || message.includes('REVISION_CONFLICT') || message.includes('BOTH_CONDITIONS')) return 409;
  return 503;
}

function rq1Error(res: express.Response, error: any, fallback: string) {
  const message = String(error?.message || '');
  return res.status(message.startsWith('RQ1_') ? rq1ErrorStatus(message) : 503).json({
    success: false,
    ...(error?.preflight ? { preflight: error.preflight } : {}),
    error: message.startsWith('RQ1_') ? message : fallback,
  });
}

function csvCell(value: unknown) {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

const TARGET_TABLE_HEADERS = [
  'research_id','site_id','school_condition','class_id','grade_level','target_country','target_source','target_revision','target_updated_at','target_note','intervention_current_assignment','intervention_mismatch',
] as const;

function targetTableCsv(status: Awaited<ReturnType<typeof getRq1TargetStatus>>) {
  const rows = status.participants.map((row) => ({
    research_id: row.researchId,
    site_id: row.siteId,
    school_condition: row.schoolCondition,
    class_id: row.classId,
    grade_level: row.gradeLevel,
    target_country: row.targetCountry,
    target_source: row.targetSource,
    target_revision: row.targetRevision,
    target_updated_at: row.targetUpdatedAt,
    target_note: row.targetNote,
    intervention_current_assignment: row.schoolCondition === 'intervention' ? row.assignedPartnerCountry : '',
    intervention_mismatch: row.interventionMismatch ? 1 : 0,
  }));
  return '\uFEFF' + [
    TARGET_TABLE_HEADERS.map(csvCell).join(','),
    ...rows.map((row) => TARGET_TABLE_HEADERS.map((header) => csvCell((row as any)[header])).join(',')),
  ].join('\n') + '\n';
}

function stableBucket(value: string, size: number) {
  if (size <= 1) return 0;
  let hash = 2166136261;
  for (const char of value) {
    hash ^= char.charCodeAt(0);
    hash = Math.imul(hash, 16777619) >>> 0;
  }
  return hash % size;
}

function analysisParticipants(
  status: Awaited<ReturnType<typeof getRq1TargetStatus>>,
  schedules: Awaited<ReturnType<typeof getAllStudySchedules>>,
): Rq1AnalysisParticipant[] {
  const interventionProfilesByGrade = new Map<number, Array<{ classId: string; countries: string[] }>>();
  for (const schedule of schedules) {
    if (/^[56]-C[1-9]$/.test(schedule.classId) || !schedule.announcedVisitorCountries.length) continue;
    const grade = Number(String(schedule.classId).split('-')[0]);
    if (grade !== 5 && grade !== 6) continue;
    const list = interventionProfilesByGrade.get(grade) || [];
    list.push({ classId: schedule.classId, countries: schedule.announcedVisitorCountries.slice() });
    interventionProfilesByGrade.set(grade, list);
  }
  for (const list of interventionProfilesByGrade.values()) list.sort((a, b) => a.classId.localeCompare(b.classId, 'ja'));

  return status.participants.map((row) => {
    if (row.schoolCondition === 'intervention') {
      const schedule = schedules.find((item) => item.classId === row.classId);
      return {
        researchId: row.researchId,
        siteId: row.siteId,
        schoolCondition: row.schoolCondition,
        classId: row.classId,
        gradeLevel: row.gradeLevel,
        targetCountry: row.targetCountry,
        visitorCountries: schedule?.announcedVisitorCountries || [],
        visitorSetSource: schedule?.announcedVisitorCountries.length ? 'intervention_class_schedule' : '',
      };
    }
    const profiles = interventionProfilesByGrade.get(Number(row.gradeLevel)) || [];
    const profile = profiles.length ? profiles[stableBucket(`rq1-visitor-set-v1|${row.researchId}`, profiles.length)] : null;
    return {
      researchId: row.researchId,
      siteId: row.siteId,
      schoolCondition: row.schoolCondition,
      classId: row.classId,
      gradeLevel: row.gradeLevel,
      targetCountry: row.targetCountry,
      visitorCountries: profile?.countries || [],
      visitorSetSource: profile ? `comparison_seeded_profile:${profile.classId}` : '',
    };
  });
}

const RQ1_SESSION_FIELDS = [
  'sessionId', 'studentId', 'researchId', 'classId', 'startedAt', 'endedAt', 'gradeLevel',
  'personaId', 'aiStudentId', 'personaCountry', 'personaGender', 'actualDurationSeconds',
  'schemaVersion', 'sessionStatus', 'history', 'systemEvents', 'reflection',
];

async function loadRq1SessionRows() {
  const students = await getStudentRecordsForManagement();
  const sessions: ReturnType<typeof projectResearchAnalysisSessionPage> = [];
  let pageToken = '';
  do {
    const page = await readResearchSessionPage(pageToken, 250, RQ1_SESSION_FIELDS);
    sessions.push(...projectResearchAnalysisSessionPage(managementSessionsWithAssignments(page.rows, students)));
    pageToken = page.nextPageToken;
  } while (pageToken);
  return buildResearchAnalysisExportSessionRows(sessions);
}

async function formalData() {
  const [sessionRows, schedules, targetStatus] = await Promise.all([
    loadRq1SessionRows(),
    getAllStudySchedules(),
    getRq1TargetStatus(),
  ]);
  const analysisSessions = await buildAnalysisSessionRowsFromExportRows(sessionRows, schedules);
  const participants = analysisParticipants(targetStatus, schedules);
  const choices = buildRq1ChoiceRowsFromSessionRows({
    sessionRows,
    schedules,
    analysisSessionRows: analysisSessions,
    participants,
  });
  const periodSummary = buildRq1PeriodSummaryRows(choices, participants);
  const transitions = buildRq1TransitionRows(choices, participants);
  return { targetStatus, choices, periodSummary, transitions, schedules };
}

function crc32(buffer: Buffer): number {
  let crc = 0xffffffff;
  for (const byte of buffer) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit += 1) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function buildStoredZip(files: Array<{ name: string; content: string }>): Buffer {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const file of files) {
    const name = Buffer.from(file.name, 'utf8');
    const data = Buffer.from(file.content, 'utf8');
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); local.writeUInt16LE(20, 4); local.writeUInt16LE(0, 6); local.writeUInt16LE(0, 8);
    local.writeUInt32LE(crc, 14); local.writeUInt32LE(data.length, 18); local.writeUInt32LE(data.length, 22); local.writeUInt16LE(name.length, 26); local.writeUInt16LE(0, 28);
    localParts.push(local, name, data);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); central.writeUInt16LE(20, 4); central.writeUInt16LE(20, 6); central.writeUInt16LE(0, 8); central.writeUInt16LE(0, 10);
    central.writeUInt32LE(crc, 16); central.writeUInt32LE(data.length, 20); central.writeUInt32LE(data.length, 24); central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30); central.writeUInt16LE(0, 32); central.writeUInt16LE(0, 34); central.writeUInt16LE(0, 36); central.writeUInt32LE(0, 38); central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0); end.writeUInt16LE(files.length, 8); end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12); end.writeUInt32LE(offset, 16);
  return Buffer.concat([...localParts, ...centralParts, end]);
}

router.get('/research-rq1/persona-choice-link', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const [responses, rq1] = await Promise.all([getPersonaChoiceReasonRecords(), formalData()]);
    const rows = buildPersonaReasonRq1LinkRows(responses, rq1.periodSummary);
    const statusCounts = {
      complete: rows.filter((row) => row.rq1_join_status === 'complete').length,
      partial: rows.filter((row) => row.rq1_join_status === 'partial_periods').length,
      notFound: rows.filter((row) => row.rq1_join_status === 'rq1_not_found').length,
      mismatched: rows.filter((row) => row.rq1_join_status === 'mismatch_or_duplicate_period').length,
    };
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      success: true,
      counts: { linkedSurveyRespondents: rows.length, ...statusCounts },
      rq1TargetTableFormalReady: Boolean(rq1.targetStatus.formalReady),
      rows,
      note: 'RQ1の既存有効セッション・期間判定を再利用。回答理由は調査時点の回顧でありPhase別測定ではない。空欄の比率を0と見なさない。',
    });
  } catch (error: any) {
    console.error('Persona reason RQ1 link failed', { message: error?.message });
    return res.status(503).json({ success: false, error: 'PERSONA_REASON_RQ1_LINK_UNAVAILABLE' });
  }
});

router.get('/research-rq1/persona-choice-link.csv', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const [responses, rq1] = await Promise.all([getPersonaChoiceReasonRecords(), formalData()]);
    const rows = buildPersonaReasonRq1LinkRows(responses, rq1.periodSummary);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="persona_choice_reason_rq1_link.csv"');
    res.setHeader('Cache-Control', 'no-store');
    return res.send(serializeRq1Csv(rows, PERSONA_REASON_RQ1_LINK_HEADERS));
  } catch (error: any) {
    console.error('Persona reason RQ1 CSV failed', { message: error?.message });
    return res.status(503).json({ success: false, error: 'PERSONA_REASON_RQ1_LINK_EXPORT_UNAVAILABLE' });
  }
});

router.get('/research-rq1/status', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, ...(await getRq1TargetStatus()) });
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_STATUS_UNAVAILABLE');
  }
});

router.post('/research-rq1/initialize-targets', requireManagementRole(['researcher']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await initializeRq1InterventionTargets(req.managementUser?.username || 'researcher');
    return res.json({ success: true, ...result });
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_TARGET_INITIALIZE_UNAVAILABLE');
  }
});

router.post('/research-rq1/target', requireManagementRole(['researcher']), async (req: AuthenticatedRequest, res) => {
  try {
    const result = await saveRq1TargetMapping({
      researchId: text(req.body?.researchId, 80),
      targetCountry: text(req.body?.targetCountry, 120),
      note: text(req.body?.note, 500),
      expectedRevision: req.body?.expectedRevision === undefined ? undefined : Number(req.body.expectedRevision),
      updatedBy: req.managementUser?.username || 'researcher',
    });
    return res.json({ success: true, ...result, status: await getRq1TargetStatus() });
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_TARGET_SAVE_UNAVAILABLE');
  }
});

router.post('/research-rq1/freeze', requireManagementRole(['researcher']), async (req: AuthenticatedRequest, res) => {
  try {
    if (text(req.body?.confirmText, 60) !== 'RQ1対応国表を固定') throw new Error('RQ1_FREEZE_CONFIRM_TEXT_REQUIRED');
    return res.json({ success: true, status: await freezeRq1TargetTable(req.managementUser?.username || 'researcher') });
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_TARGET_FREEZE_UNAVAILABLE');
  }
});

router.post('/research-rq1/unfreeze', requireManagementRole(['researcher']), async (req: AuthenticatedRequest, res) => {
  try {
    if (text(req.body?.confirmText, 80) !== 'RQ1対応国表の固定解除') throw new Error('RQ1_UNFREEZE_CONFIRM_TEXT_REQUIRED');
    return res.json({ success: true, status: await unfreezeRq1TargetTable(req.managementUser?.username || 'researcher') });
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_TARGET_UNFREEZE_UNAVAILABLE');
  }
});

router.get('/research-rq1/analysis-spec', requireManagementRole(['researcher']), async (_req, res) => {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Disposition', 'attachment; filename="rq1_analysis_spec.json"');
  return res.json({ success: true, spec: RQ1_ANALYSIS_SPEC });
});

router.get('/research-rq1/target-table.csv', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const status = await getRq1TargetStatus();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="rq1_target_table.csv"');
    return res.send(targetTableCsv(status));
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_TARGET_EXPORT_UNAVAILABLE');
  }
});

router.get('/research-rq1/persona_choices.csv', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const { choices } = await formalData();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="persona_choices.csv"');
    return res.send(serializeRq1Csv(choices, RQ1_CHOICE_HEADERS));
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_CHOICE_EXPORT_UNAVAILABLE');
  }
});

router.get('/research-rq1/persona_period_summary.csv', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const { periodSummary } = await formalData();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="persona_period_summary.csv"');
    return res.send(serializeRq1Csv(periodSummary, RQ1_PERIOD_SUMMARY_HEADERS));
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_PERIOD_EXPORT_UNAVAILABLE');
  }
});

router.get('/research-rq1/persona_transition.csv', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const { transitions } = await formalData();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', 'attachment; filename="persona_transition.csv"');
    return res.send(serializeRq1Csv(transitions, RQ1_TRANSITION_HEADERS));
  } catch (error: any) {
    return rq1Error(res, error, 'RQ1_TRANSITION_EXPORT_UNAVAILABLE');
  }
});

router.get('/research-rq1/bundle.zip', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const { targetStatus, choices, periodSummary, transitions, schedules } = await formalData();
    const exportedAt = new Date().toISOString();
    const files = [
      { name: 'rq1_target_table.csv', content: targetTableCsv(targetStatus) },
      { name: 'persona_choices.csv', content: serializeRq1Csv(choices, RQ1_CHOICE_HEADERS) },
      { name: 'persona_period_summary.csv', content: serializeRq1Csv(periodSummary, RQ1_PERIOD_SUMMARY_HEADERS) },
      { name: 'persona_transition.csv', content: serializeRq1Csv(transitions, RQ1_TRANSITION_HEADERS) },
      { name: 'rq1_analysis_spec.json', content: JSON.stringify(RQ1_ANALYSIS_SPEC, null, 2) },
    ];
    // A frozen target table alone does not establish that the model is estimable.
    const coverage = ['intervention', 'comparison'].flatMap((condition) =>
      ['period1', 'period2', 'period3'].map((period) => {
        const rows = choices.filter((row) => row.school_condition === condition
          && row.analysis_period === period && Number(row.selection_included || 0) === 1);
        return { condition, period, included: rows.length,
          visitor: rows.filter((row) => row.visitor_match === 0 || row.visitor_match === 1).length,
          assigned: rows.filter((row) => row.assigned_target_reference_match === 0 || row.assigned_target_reference_match === 1).length };
      }));
    const comparisonClasses = [...new Set(targetStatus.participants
      .filter((row) => row.schoolCondition === 'comparison').map((row) => row.classId))];
    const lessonAudit = comparisonClasses.map((classId) => ({
      classId, ...auditLessonCoverage(schedules.find((item) => item.classId === classId),
        choices.filter((row) => row.class_id === classId)),
    }));
    const lessonsReady = lessonAudit.length > 0 && lessonAudit.every((row) => row.ready);
    const visitorReady = lessonsReady && coverage.filter((cell) => cell.period !== 'period3').every((cell) => cell.visitor > 0);
    const assignedReady = lessonsReady && coverage.filter((cell) => cell.period !== 'period1').every((cell) => cell.assigned > 0);
    const manifest = {
      analysis_period_coverage: coverage,
      comparison_lesson_audit: lessonAudit,
      analysis_period_rule: 'v2: JST session start. Comparison lesson periods independent of survey dates. Optional pre-exchange lesson window [start,end).',
      study_schedule_snapshot: Object.fromEntries(schedules.map(({ classId, revision, appStartDate, nationalityRevealDate,
        videoViewDate, assignmentRevealDate, exchangeDate, analysisLessons, preExchangeWindow }) =>
        [classId, { revision, appStartDate, nationalityRevealDate, videoViewDate, assignmentRevealDate, exchangeDate,
          analysisLessons: analysisLessons ?? null, preExchangeWindow: preExchangeWindow || '' }])),
      export_id: `rq1_export_${Date.now()}`,
      exported_at: exportedAt,
      target_table_status: targetStatus.config.status,
      target_table_revision: targetStatus.config.revision,
      target_table_snapshot_hash: targetStatus.config.snapshotHash,
      row_counts: {
        target_table: targetStatus.participants.length,
        persona_choices: choices.length,
        persona_choices_included: choices.filter((row) => Number(row.selection_included || 0) === 1).length,
        persona_period_summary: periodSummary.length,
        persona_transition: transitions.length,
      },
      readiness: {
        visitor_set_analysis: visitorReady,
        assigned_country_target_table_status: targetStatus.config.status,
        assigned_country_formal_ready: targetStatus.formalReady && assignedReady,
      },
      rule: 'Phase 1→2 visitor-set analysis is available once class visitor-country sets are configured. Final Phase 2→3 assigned-country inference requires a frozen target-country table. Raw session assignment snapshots are never backfilled.',
    };
    const zip = buildStoredZip([...files, { name: 'rq1_manifest.json', content: JSON.stringify(manifest, null, 2) }]);
    res.setHeader('X-RQ1-Readiness', !lessonsReady ? 'calendar' : !visitorReady || !assignedReady ? 'coverage'
      : !targetStatus.formalReady ? 'targets' : 'ready');
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('Content-Disposition', 'attachment; filename="rq1-analysis-bundle.zip"');
    return res.send(zip);
  } catch (error: any) {
    console.error('RQ1 bundle export failed', { message: error?.message });
    return rq1Error(res, error, 'RQ1_BUNDLE_UNAVAILABLE');
  }
});

export function createResearchRq1Router() {
  return router;
}
