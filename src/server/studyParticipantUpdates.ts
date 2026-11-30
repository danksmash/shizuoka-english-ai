import crypto from 'node:crypto';
import { isSupportedResearchIdFormat } from './researchIdFormat';
import {
  STUDY_PARTICIPATION_REASONS,
  normalizeSchoolCondition,
  normalizeStudyGradeLevel,
  normalizeStudyParticipantMetadata,
  normalizeStudySiteId,
} from './studyParticipantMetadata';
import type { ResearchStudyMetadataUpdateInput } from './persistence';

export function studyParticipantRevision(records: Record<string, any>[]): string {
  const state = records.map((row) => [row._name, row._updateTime, row.updatedAt, row.formalStudyParticipant])
    .sort((a, b) => String(a[0]).localeCompare(String(b[0])));
  return crypto.createHash('sha256').update(JSON.stringify(state)).digest('hex');
}

/** Validate the entire request before issuing one conditional, field-only commit. */
export function planStudyParticipantUpdates(
  inputs: ResearchStudyMetadataUpdateInput[], records: Record<string, any>[], updatedBy: string,
  now = new Date().toISOString(),
) {
  if (!Array.isArray(inputs) || inputs.length < 1 || inputs.length > 250) throw new Error('INVALID_RESEARCH_STUDY_METADATA_BATCH');
  const seen = new Set<string>();
  const writes: Array<{ id: string; expectedUpdateTime: string; data: Record<string, unknown> }> = [];
  const results = inputs.map((input) => {
    const researchId = String(input?.researchId || '').trim().toUpperCase();
    if (!isSupportedResearchIdFormat(researchId)) throw new Error('INVALID_RESEARCH_ID');
    if (seen.has(researchId)) throw new Error('INVALID_RESEARCH_PARTICIPANT_DUPLICATE');
    seen.add(researchId);
    const matched = records.filter((row) => String(row.researchId || '').trim().toUpperCase() === researchId);
    if (!matched.length) throw new Error('RESEARCH_PARTICIPANT_NOT_FOUND');
    const ids = new Set(matched.map((row) => String(row.studentId || '')));
    if (ids.size !== 1 || ids.has('') || records.some((row) => ids.has(String(row.studentId || '')) && String(row.researchId || '').trim().toUpperCase() !== researchId)) {
      throw new Error('RESEARCH_PARTICIPANT_IDENTITY_CONFLICT');
    }
    if (input.formalStudyParticipant !== true && input.formalStudyParticipant !== false) throw new Error('INVALID_RESEARCH_PARTICIPATION_DECISION');
    const formalStudyParticipant = input.formalStudyParticipant;
    const revision = studyParticipantRevision(matched);
    if (input.expectedRevision !== undefined && input.expectedRevision !== revision) throw new Error('RESEARCH_PARTICIPANT_REVISION_CONFLICT');
    const reasonCode = String(input.reasonCode || (formalStudyParticipant ? 'participation_confirmed' : ''));
    if (!Object.hasOwn(STUDY_PARTICIPATION_REASONS, reasonCode)
      || (formalStudyParticipant ? !['participation_confirmed', 'roster_correction'].includes(reasonCode) : reasonCode === 'participation_confirmed')) {
      throw new Error('INVALID_RESEARCH_PARTICIPATION_REASON');
    }
    const reviewRequired = !formalStudyParticipant || matched.some((row) => row.formalStudyParticipant === false);
    if (reviewRequired && (input.confirmedResearchId !== researchId || input.expectedRevision !== revision
      || typeof input.expectedClassId !== 'string' || matched.some((row) => row.classId !== input.expectedClassId))) {
      throw new Error('RESEARCH_PARTICIPANT_CONFIRMATION_REQUIRED');
    }
    let changed = false;
    const metadata = matched.map((record) => {
      const current = normalizeStudyParticipantMetadata(record);
      // Exclusion preserves site, dates and assignment metadata; it only changes eligibility.
      const studySiteId = formalStudyParticipant ? normalizeStudySiteId(input.studySiteId) : current.studySiteId;
      const schoolCondition = formalStudyParticipant ? normalizeSchoolCondition(input.schoolCondition) : current.schoolCondition;
      const studyGradeLevel = formalStudyParticipant ? normalizeStudyGradeLevel(input.studyGradeLevel) : current.gradeLevel;
      const rawStart = input.studyStartDate === undefined ? current.studyStartDate : String(input.studyStartDate || '').trim();
      if (rawStart && (!/^\d{4}-\d{2}-\d{2}$/.test(rawStart) || !Number.isFinite(Date.parse(`${rawStart}T00:00:00Z`)) || new Date(`${rawStart}T00:00:00Z`).toISOString().slice(0, 10) !== rawStart)) throw new Error('INVALID_STUDY_START_DATE');
      const studyStartDate = formalStudyParticipant ? rawStart : current.studyStartDate;
      if (formalStudyParticipant && (!studySiteId || !schoolCondition || !studyGradeLevel)) throw new Error('INVALID_RESEARCH_STUDY_METADATA');
      if (formalStudyParticipant && !(schoolCondition === 'comparison' ? /^[56]-C[1-9]$/ : /^[56]-[123]$/).test(String(record.classId || ''))) throw new Error('INVALID_RESEARCH_STUDY_CLASS');
      if (formalStudyParticipant && Number(String(record.classId || '')[0]) !== studyGradeLevel) throw new Error('INVALID_RESEARCH_STUDY_GRADE');
      if (schoolCondition === 'comparison' && studySiteId !== 'site_b') throw new Error('COMPARISON_SITE_MISMATCH');
      if (schoolCondition === 'intervention' && studySiteId !== 'site_a') throw new Error('INTERVENTION_SITE_MISMATCH');
      const next = { formalStudyParticipant, studySiteId, schoolCondition, gradeLevel: studyGradeLevel, studyStartDate };
      const differs = record.formalStudyParticipant !== formalStudyParticipant || JSON.stringify(current) !== JSON.stringify(next) || record.studyParticipationReasonCode !== reasonCode;
      if (differs) {
        const id = String(record._name || '').split('/').pop();
        if (!id || !record._updateTime) throw new Error('RESEARCH_PARTICIPANT_VERSION_REQUIRED');
        writes.push({ id, expectedUpdateTime: record._updateTime, data: {
          formalStudyParticipant, studySiteId, schoolCondition, studyGradeLevel, studyStartDate,
          studyParticipationReasonCode: reasonCode,
          researchStudyMetadataHistory: [...(Array.isArray(record.researchStudyMetadataHistory) ? record.researchStudyMetadataHistory : []), {
            previous: current, next, reasonCode, updatedAt: now, updatedBy: String(updatedBy || 'researcher').slice(0, 100),
          }],
          updatedAt: now,
        } });
        changed = true;
      }
      return next;
    });
    return { researchId, changed, ...metadata[0], studyGradeLevel: metadata[0].gradeLevel };
  });
  if (writes.length > 500) throw new Error('INVALID_RESEARCH_STUDY_METADATA_BATCH');
  return { writes, results };
}
