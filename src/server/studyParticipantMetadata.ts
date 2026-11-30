import crypto from 'node:crypto';
import { STUDY1_FORMAL_PARTICIPANT_HASHES } from './study1FormalParticipantHashes';

export type StudySiteId = 'site_a' | 'site_b';
export type SchoolCondition = 'intervention' | 'comparison';

export interface StudyParticipantMetadata {
  formalStudyParticipant: boolean;
  studySiteId: StudySiteId | '';
  schoolCondition: SchoolCondition | '';
  gradeLevel: 5 | 6 | '';
  studyStartDate: string;
}

const LEGACY_FORMAL_CLASS_SIZES: Record<string, number> = {
  '5-1': 26,
  '5-2': 25,
  '5-3': 25,
  '6-1': 34,
  '6-2': 35,
};

export function formalStudy1ParticipantHash(studentId: string): string {
  return crypto.createHash('sha256').update(`study1-formal-v1|${String(studentId || '').trim()}`).digest('hex');
}

export function isLegacyFormalStudy1ParticipantHash(
  studentIdHash: string,
  classId: string,
  attendanceNumber: number | '',
): boolean {
  const max = LEGACY_FORMAL_CLASS_SIZES[classId];
  const attendance = Number(attendanceNumber);
  return STUDY1_FORMAL_PARTICIPANT_HASHES.has(studentIdHash)
    && Boolean(max)
    && Number.isInteger(attendance)
    && attendance >= 1
    && attendance <= max;
}

export function isLegacyFormalStudy1Participant(student: {
  studentId: string;
  classId: string;
  attendanceNumber: number | '';
}): boolean {
  return isLegacyFormalStudy1ParticipantHash(
    formalStudy1ParticipantHash(student.studentId),
    student.classId,
    student.attendanceNumber,
  );
}

export function gradeLevelForStudyClassId(classId: unknown): 5 | 6 | '' {
  const normalized = String(classId || '').trim();
  if (/^5-/.test(normalized)) return 5;
  if (/^6-/.test(normalized)) return 6;
  return '';
}

function normalizedStudyStartDate(value: unknown): string {
  const text = typeof value === 'string' ? value.trim() : '';
  return /^\d{4}-\d{2}-\d{2}$/.test(text) ? text : '';
}

function keyValueConfig(raw: string, fallback: string): Map<string, string> {
  const source = String(raw || fallback);
  const out = new Map<string, string>();
  for (const item of source.split(',')) {
    const index = item.indexOf('=');
    if (index < 1) continue;
    const key = item.slice(0, index).trim().toUpperCase();
    const value = item.slice(index + 1).trim();
    if (key && value) out.set(key, value);
  }
  return out;
}

function configuredComparisonFallback(
  classId: string,
  attendanceNumber: number | '',
  active: unknown,
): { startDate: string; participantCount: number } | null {
  if (active === false || !validComparisonClassId(classId)) return null;
  const configuredClasses = new Set(
    String(process.env.STUDY_COMPARISON_CLASS_IDS || '6-C1')
      .split(',')
      .map((value) => value.trim().toUpperCase())
      .filter((value) => validComparisonClassId(value)),
  );
  if (!configuredClasses.has(classId)) return null;
  const startDates = keyValueConfig(process.env.STUDY_COMPARISON_START_DATES || '', '6-C1=2026-10-06');
  const participantCounts = keyValueConfig(process.env.STUDY_COMPARISON_PARTICIPANT_COUNTS || '', '6-C1=28');
  const startDate = normalizedStudyStartDate(startDates.get(classId));
  const participantCount = Number(participantCounts.get(classId) || 0);
  const attendance = Number(attendanceNumber);
  if (!startDate || !Number.isInteger(participantCount) || participantCount < 1) return null;
  if (!Number.isInteger(attendance) || attendance < 1 || attendance > participantCount) return null;
  return { startDate, participantCount };
}

export function normalizeStudyParticipantMetadata(
  record: Record<string, any> | undefined,
  fallback: { studentId?: string; classId?: string; attendanceNumber?: number | '' } = {},
): StudyParticipantMetadata {
  const classId = String(record?.classId || fallback.classId || '').trim();
  const attendanceNumber = Number.isInteger(Number(record?.attendanceNumber))
    ? Number(record?.attendanceNumber)
    : (fallback.attendanceNumber ?? '');
  const studentId = String(record?.studentId || fallback.studentId || '').trim();

  const explicitSite: StudySiteId | '' = record?.studySiteId === 'site_a' || record?.studySiteId === 'site_b'
    ? record.studySiteId
    : '';
  const explicitCondition: SchoolCondition | '' = record?.schoolCondition === 'intervention' || record?.schoolCondition === 'comparison'
    ? record.schoolCondition
    : '';
  const explicitGrade = Number(record?.studyGradeLevel);
  const gradeLevel: 5 | 6 | '' = explicitGrade === 5 || explicitGrade === 6
    ? explicitGrade
    : gradeLevelForStudyClassId(classId);
  const explicitFormal = record?.formalStudyParticipant === true;

  // A reviewed exclusion is authoritative even for the historical hash roster
  // and configured comparison classes. Country availability is never consent.
  if (record?.formalStudyParticipant === false) {
    return {
      formalStudyParticipant: false,
      studySiteId: explicitSite,
      schoolCondition: explicitCondition,
      gradeLevel,
      studyStartDate: normalizedStudyStartDate(record?.studyStartDate),
    };
  }

  if (explicitFormal && explicitSite && explicitCondition && gradeLevel) {
    return {
      formalStudyParticipant: true,
      studySiteId: explicitSite,
      schoolCondition: explicitCondition,
      gradeLevel,
      studyStartDate: normalizedStudyStartDate(record?.studyStartDate),
    };
  }

  const comparisonFallback = configuredComparisonFallback(classId, attendanceNumber as number | '', record?.active);
  if (comparisonFallback && gradeLevel) {
    return {
      formalStudyParticipant: true,
      studySiteId: 'site_b',
      schoolCondition: 'comparison',
      gradeLevel,
      studyStartDate: normalizedStudyStartDate(record?.studyStartDate) || comparisonFallback.startDate,
    };
  }

  if (studentId && isLegacyFormalStudy1Participant({
    studentId,
    classId,
    attendanceNumber: attendanceNumber as number | '',
  })) {
    return {
      formalStudyParticipant: true,
      studySiteId: 'site_a',
      schoolCondition: 'intervention',
      gradeLevel: gradeLevelForStudyClassId(classId),
      studyStartDate: '2026-09-17',
    };
  }

  return {
    formalStudyParticipant: false,
    studySiteId: '',
    schoolCondition: '',
    gradeLevel,
    studyStartDate: normalizedStudyStartDate(record?.studyStartDate),
  };
}

export function normalizeStudySiteId(value: unknown): StudySiteId | '' {
  return value === 'site_a' || value === 'site_b' ? value : '';
}

export function normalizeSchoolCondition(value: unknown): SchoolCondition | '' {
  return value === 'intervention' || value === 'comparison' ? value : '';
}

export function normalizeStudyGradeLevel(value: unknown): 5 | 6 | '' {
  const numeric = Number(value);
  return numeric === 5 || numeric === 6 ? numeric : '';
}

export function validComparisonClassId(classId: unknown): boolean {
  return /^[56]-C[1-9]$/.test(String(classId || '').trim());
}

export const STUDY_PARTICIPATION_REASONS = {
  participation_confirmed: '研究参加を確認',
  not_participating: '今回の研究に不参加',
  consent_not_obtained: '研究参加の同意未確認',
  withdrawn: '研究参加を撤回',
  roster_correction: '研究参加者名簿の訂正',
} as const;

export function isFormalStudyParticipant(student: { formalStudyParticipant?: unknown } | null | undefined): boolean {
  return student?.formalStudyParticipant === true;
}

/** Apply the current roster after reading cached/raw responses or sampled items. */
export function filterFormalStudyParticipantRecords<T extends { researchId?: unknown }>(
  records: T[],
  students: Array<{ researchId: string; formalStudyParticipant: boolean }>,
): T[] {
  const allowed = new Set(students.filter(isFormalStudyParticipant).map((row) => row.researchId.trim().toUpperCase()));
  return records.filter((row) => allowed.has(String(row.researchId || '').trim().toUpperCase()));
}
