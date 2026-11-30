import express from 'express';
import crypto from 'node:crypto';
import { STUDY_PARTICIPATION_REASONS } from './studyParticipantMetadata';
import { requireManagementRole, type AuthenticatedRequest } from './auth';
import {
  getStudentRecordsForManagement,
  updateStudentStudyMetadata,
  type ResearchStudyMetadataUpdateInput,
} from './persistence';

const router = express.Router();

function rosterRevision(students: Awaited<ReturnType<typeof getStudentRecordsForManagement>>) {
  return crypto.createHash('sha256').update(JSON.stringify(students.map((row) => [row.researchId, row.participationRevision]).sort())).digest('hex');
}

router.get('/study-participants/revision', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, rosterRevision: rosterRevision(await getStudentRecordsForManagement()) });
  } catch {
    return res.status(503).json({ success: false, error: 'STUDY_PARTICIPANTS_UNAVAILABLE' });
  }
});

router.get('/study-participants', requireManagementRole(['researcher']), async (_req, res) => {
  try {
    const students = await getStudentRecordsForManagement();
    const rows = students
      .filter((student) => student.formalStudyParticipant)
      .map((student) => ({
        researchId: student.researchId,
        classId: student.classId,
        gradeLevel: student.gradeLevel,
        active: student.active,
        studySiteId: student.studySiteId,
        schoolCondition: student.schoolCondition,
        studyStartDate: student.studyStartDate,
      }))
      .sort((a, b) => String(a.studySiteId).localeCompare(String(b.studySiteId))
        || String(a.classId).localeCompare(String(b.classId), 'ja')
        || String(a.researchId).localeCompare(String(b.researchId)));
    res.setHeader('Cache-Control', 'no-store');
    return res.json({
      success: true,
      participants: rows,
      rosterRevision: rosterRevision(students),
      reasons: STUDY_PARTICIPATION_REASONS,
      roster: students.map((row) => ({
        researchId: row.researchId, classId: row.classId, gradeLevel: row.gradeLevel,
        active: row.active, formalStudyParticipant: row.formalStudyParticipant,
        studySiteId: row.studySiteId, schoolCondition: row.schoolCondition, studyStartDate: row.studyStartDate,
        assignedPartnerCountry: row.assignedPartnerCountry,
        decision: row.participationDecision, reasonCode: row.participationReasonCode, revision: row.participationRevision,
        history: (row.participationHistory || []).map((item) => ({
          previousParticipation: item.previous?.formalStudyParticipant === true,
          nextParticipation: item.next?.formalStudyParticipant === true,
          reasonCode: Object.hasOwn(STUDY_PARTICIPATION_REASONS, item.reasonCode) ? item.reasonCode : '',
          updatedAt: item.updatedAt, updatedBy: item.updatedBy,
        })),
      })),
      counts: {
        total: rows.length,
        registered: students.length,
        explicitlyExcluded: students.filter((row) => row.participationDecision === 'excluded').length,
        intervention: rows.filter((row) => row.schoolCondition === 'intervention').length,
        comparison: rows.filter((row) => row.schoolCondition === 'comparison').length,
      },
    });
  } catch (error: any) {
    console.error('Study participant list failed', { message: error?.message });
    return res.status(503).json({ success: false, error: 'STUDY_PARTICIPANTS_UNAVAILABLE' });
  }
});

router.post('/study-participants/metadata', requireManagementRole(['researcher']), async (req: AuthenticatedRequest, res) => {
  try {
    const inputs = Array.isArray(req.body?.participants) ? req.body.participants as ResearchStudyMetadataUpdateInput[] : [];
    if (!inputs.length || inputs.length > 250) {
      return res.status(400).json({ success: false, error: 'INVALID_RESEARCH_STUDY_METADATA_BATCH' });
    }
    const results = await updateStudentStudyMetadata(inputs, req.managementUser?.username || 'researcher');
    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, updated: results.filter((row) => row.changed).length, results });
  } catch (error: any) {
    const message = String(error?.message || '');
    console.error('Study participant metadata update failed', { message });
    const validation = /^(?:INVALID_|FORMAL_|COMPARISON_|INTERVENTION_|RESEARCH_PARTICIPANT_)/.test(message);
    return res.status(message === 'RESEARCH_PARTICIPANT_REVISION_CONFLICT' ? 409 : validation ? 400 : 503).json({
      success: false,
      error: validation ? message : 'STUDY_PARTICIPANT_UPDATE_UNAVAILABLE',
    });
  }
});

export function createStudyParticipantRouter() {
  return router;
}
