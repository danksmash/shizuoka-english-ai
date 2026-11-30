import { AI_STUDENTS_MASTER_LIST, TARGET_20_AI_STUDENT_IDS } from '../data/curriculum';
import {
  buildProjectedResearchAnalysisSessions,
  buildResearchDataSets,
  projectResearchAnalysisSession,
} from './researchExport';
import { assessResearchDuration, rateEligibleDurationSeconds } from './researchDurationQuality';
import {
  buildResearchLessonContextDecisions,
  RESEARCH_LESSON_CONTEXT_RULE_VERSION,
} from './researchLessonContext';

export type ResearchExportDatasetName = 'sessions' | 'utterances' | 'expressions' | 'personas' | 'codebook';
export type ResearchFilterQuery = {
  start?: unknown;
  end?: unknown;
  classId?: unknown;
  grade?: unknown;
  dataScope?: unknown;
  schoolCondition?: unknown;
  personaId?: unknown;
  labelCondition?: unknown;
  topic?: unknown;
  completeOnly?: unknown;
};

type Row = Record<string, unknown>;
type ExportDataSets = Record<ResearchExportDatasetName, Row[]>;

export const RESEARCH_EXPORT_SCHEMA_VERSION = 'research-2026-v10';

const RESEARCH_PERSONAS = TARGET_20_AI_STUDENT_IDS.map((id) => {
  const persona = AI_STUDENTS_MASTER_LIST.find((item) => item.id === id);
  if (!persona) throw new Error(`RESEARCH_PERSONA_MISSING:${id}`);
  return persona;
});
const RESEARCH_PERSONA_IDS = new Set(RESEARCH_PERSONAS.map((persona) => String(persona.id)));

function isResearchTargetSession(session: Record<string, any>): boolean {
  const personaId = String(session.personaId || session.aiStudentId || '');
  return RESEARCH_PERSONA_IDS.has(personaId);
}

export const RESEARCH_EXPORT_HEADERS: Record<ResearchExportDatasetName, string[]> = {
  sessions: [
    'research_id','site_id','school_condition','formal_study_participant','study_start_date','class_id','session_id','grade_level',
    'local_date','local_start_time','local_end_time','local_started_at','local_ended_at',
    'lifetime_session_number','daily_session_number','days_since_previous_session',
    'persona_id','persona_country','persona_gender','ai_student_id',
    'assigned_partner_id','assigned_partner_country','assignment_announced_at',
    'topic',
    'child_total_words','mean_child_words_per_turn','max_child_words_per_turn','child_unique_word_types',
    'child_turn_count','ai_turn_count','dialogue_utterance_count',
    'child_repair_count','child_reason_expression_count',
    'target_duration_minutes','actual_duration_seconds','wall_duration_seconds','active_dialogue_seconds','duration_quality','duration_quality_reason','analysis_duration_seconds',
    'reflection_scale_version','reflection_understood_partner','reflection_conveyed_ideas','reflection_noticed_language_culture',
    'same_class_starts_5min','same_class_starts_10min','same_class_unique_participants_10min',
    'lesson_cluster_start_local','lesson_context_rule_version','usage_context_inferred','lesson_context_inferred',
    'persona_label_condition','country_label_visible','accent_label_visible','flag_visible',
    'help_open_count','vocab_bank_open_count',
    'speech_rate_change_count','student_selected_speech_rate',
    'tts_telemetry_version','tts_primary_provider','tts_actual_provider','tts_provider_observed','tts_provider_event_count','tts_fallback_count','tts_fallback_reason','tts_provider_deviation',
    'schema_version','research_schema_version','app_version','build',
    'session_completed','session_status','session_finish_reason','mic_error_count','data_quality_flag',
  ],
  utterances: [
    'research_id','site_id','school_condition','formal_study_participant','study_start_date','class_id','session_id','utterance_id','persona_id','topic',
    'turn_sequence','speaker_turn_number','speaker','local_timestamp',
    'english_text_anonymized','japanese_translation',
    'is_question','question_type','is_reciprocal_question','is_repair','is_reason_expression',
  ],
  expressions: [
    'research_id','site_id','school_condition','formal_study_participant','study_start_date','class_id','session_id','utterance_id','dictionary_source','expression_id','expression',
    'persona_id','profile_field','persona_category','curriculum_grade','curriculum_unit',
  ],
  personas: [
    'persona_id','name','country','gender','city','major','likes','heritage_landmark','profile_text_ja',
  ],
  codebook: ['file_name','variable','definition','data_type','allowed_values','analysis_use'],
};

const FILE_ANALYSIS_USE: Record<ResearchExportDatasetName, string> = {
  sessions: '縦断分析、告知前後比較、担当国Persona選択、発話量、振り返り、利用文脈のセッション単位分析',
  utterances: '原発話に基づく内容分析、相互行為、質問、repair、理由表現、専有の再判定',
  expressions: '教科書辞書・persona辞書との一致を用いた内容層・相手志向性の補助分析',
  personas: '研究対象20名の固定Persona属性とプロフィール刺激の再現性確認',
  codebook: '変数定義、値域、再現可能性、共同研究者とのデータ共有',
};

const FIELD_DEFINITION: Record<string, string> = {
  research_id:'児童を直接特定しない研究用匿名ID',
  site_id:'研究上の匿名実施校ID。実際の学校名は出力しない',
  school_condition:'研究条件。実践校はintervention、比較校はcomparison',
  formal_study_participant:'正式研究参加者として登録されている場合1',
  study_start_date:'当該児童の正式研究データ開始日。比較校の事前テスト混入防止にも使用',
  class_id:'匿名化された学級ID',
  session_id:'1対話ごとの一意なセッションID',
  grade_level:'学年',
  local_date:'日本時間での実施日',
  local_start_time:'日本時間での開始時刻',
  local_end_time:'日本時間での終了時刻',
  local_started_at:'日本時間の開始日時',
  local_ended_at:'日本時間の終了日時',
  lifetime_session_number:'研究用に日時から再計算した通算セッション番号',
  daily_session_number:'研究用に日時から再計算した当日セッション番号',
  days_since_previous_session:'同一research_idの前回セッションからの日数',
  persona_id:'AI留学生Personaの固定ID',
  persona_country:'選択したPersonaの国',
  persona_gender:'選択したPersonaの性別',
  ai_student_id:'アプリ内部のAI留学生ID',
  assigned_partner_id:'セッション初回保存時点で児童マスタに登録されていた担当留学生の研究用ID。後日の現在値では自動補完しない',
  assigned_partner_country:'セッション初回保存時点で児童マスタに登録されていた担当留学生の出身国。未保存の過去セッションは空欄のままとする',
  assignment_announced_at:'セッション初回保存時点で保持していた担当留学生国籍の告知基準日時。後日の担当変更で過去セッションを書き換えない',
  topic:'児童が選択した対話テーマ',
  child_total_words:'児童英語発話の総語数',
  mean_child_words_per_turn:'児童1発話あたり平均語数',
  max_child_words_per_turn:'児童1発話の最大語数',
  child_unique_word_types:'児童発話に出現した異なり語数',
  child_turn_count:'児童発話数',
  ai_turn_count:'AI発話数',
  dialogue_utterance_count:'児童とAIを合計した発話数',
  child_repair_count:'聞き返し・理解困難表現等のrepair数',
  child_reason_expression_count:'because等の理由表現数',
  target_duration_minutes:'児童が選択した対話時間（分）',
  actual_duration_seconds:'保存された対話時間（秒）。2026-10-09以降の新規計測では活動時間、それ以前の記録では壁時計時間（最大3600秒）',
  wall_duration_seconds:'開始から終了までの壁時計時間（最大3600秒）。旧データは空欄',
  active_dialogue_seconds:'画面が活動状態で確認できた対話時間。旧データは空欄',
  duration_quality:'時間指標の品質判定。Persona選択や発話内容の有効性とは別',
  duration_quality_reason:'時間指標の品質判定理由',
  analysis_duration_seconds:'WPM・ターン数/分の分母に使用できる秒数。時間に疑義があるときは空欄',
  reflection_scale_version:'AI対話直後の3項目自己評価で使用した尺度版',
  reflection_understood_partner:'相手の話を聞いて分かる振り返り',
  reflection_conveyed_ideas:'自分の考えを伝える振り返り',
  reflection_noticed_language_culture:'新しい言葉や文化に気づいた振り返り',
  same_class_starts_5min:'当該開始時刻の前後5分以内に開始した同学級セッション数（当該sessionを含む。旧利用集中指標）',
  same_class_starts_10min:'当該開始時刻の前後10分以内に開始した同学級セッション数（当該sessionを含む。旧利用集中指標）',
  same_class_unique_participants_10min:'当該開始時刻から10分以内に利用開始した同学級の異なるresearch_id数。同一児童の複数sessionは1名として数える',
  lesson_cluster_start_local:'同一学級・同一日で異なる児童15名以上が10分以内に開始した最初の授業クラスターの開始日時（日本時間）',
  lesson_context_rule_version:'授業内／授業外の自動判定規則の版',
  usage_context_inferred:'同学級の開始時刻の集中度だけから推定した一斉利用らしさ／個別利用らしさ（旧補助指標）',
  lesson_context_inferred:'同一学級・同一日で異なる児童15名以上が10分以内に開始した最初のクラスター開始から45分以内を授業内、それ以外を授業外として推定。学級・開始時刻が欠損する場合のみunknown',
  persona_label_condition:'Personaの国等のラベル提示条件',
  country_label_visible:'国ラベル表示の有無',
  accent_label_visible:'アクセント関連ラベル表示の有無',
  flag_visible:'国旗表示の有無',
  help_open_count:'ヘルプを開いた回数',
  vocab_bank_open_count:'語彙バンクを開いた回数',
  speech_rate_change_count:'児童による発話速度変更回数',
  student_selected_speech_rate:'児童が選択したAI音声の再生速度',
  tts_telemetry_version:'TTS provider観測方式の版。Pilot B等の旧CORS不具合期間はlegacy_unreliable',
  tts_primary_provider:'本研究で意図したPrimary TTS provider',
  tts_actual_provider:'当該sessionで観測されたTTS provider。複数providerの場合はmixed',
  tts_provider_observed:'TTS providerを少なくとも1回観測できた場合1',
  tts_provider_event_count:'当該sessionで記録されたTTS providerイベント数',
  tts_fallback_count:'Azure Speechから別providerへfallbackした回数',
  tts_fallback_reason:'最後に観測されたAzure Speech fallback理由',
  tts_provider_deviation:'PrimaryのAzureのみなら0、fallback・device・mixedなら1、観測不能は空欄',
  schema_version:'Firestore保存データ構造の版',
  research_schema_version:'正式研究Export構造の版',
  app_version:'アプリのバージョン',
  build:'アプリのビルド識別子',
  session_completed:'対話完了と判定された場合1',
  session_status:'セッション進行・完了状態',
  session_finish_reason:'session_finish記録時の終了理由。タイマー終了・児童による早期終了・旧データの理由不明を区別',
  mic_error_count:'当該セッションで記録されたマイク・音声認識エラー回数',
  data_quality_flag:'分析用データ品質区分',
  utterance_id:'発話を一意に識別する匿名ID',
  turn_sequence:'セッション内の発話順',
  speaker_turn_number:'話者ごとの発話順',
  speaker:'発話者',
  local_timestamp:'発話の日本時間日時',
  english_text_anonymized:'個人情報をマスクした英語発話本文',
  japanese_translation:'対応する日本語訳',
  is_question:'質問と判定された場合1',
  question_type:'質問タイプ',
  is_reciprocal_question:'How about you?等の相互的質問の場合1',
  is_repair:'repair表現の場合1',
  is_reason_expression:'理由表現の場合1',
  dictionary_source:'一致した辞書',
  expression_id:'辞書内表現ID',
  expression:'一致した英語表現',
  profile_field:'Personaプロフィール内の項目',
  persona_category:'Persona辞書カテゴリー',
  curriculum_grade:'教科書辞書に対応する学年',
  curriculum_unit:'教科書辞書に対応する単元',
  name:'AI留学生の英語名',
  country:'AI留学生の国',
  gender:'AI留学生Personaの性別',
  city:'出身都市',
  major:'専攻',
  likes:'好きなもの（|区切り）',
  heritage_landmark:'プロフィール上の関連名所',
  profile_text_ja:'児童へ提示する日本語プロフィール文',
  file_name:'変数が格納されるCSVファイル',
  variable:'CSV列名',
  definition:'変数の操作的定義',
  data_type:'CSV上のデータ型',
  allowed_values:'主な値域・カテゴリ',
  analysis_use:'主な分析用途',
};

const ALLOWED_VALUES: Record<string, string> = {
  grade_level:'5 | 6',
  site_id:'site_a | site_b',
  school_condition:'intervention | comparison',
  formal_study_participant:'0 | 1',
  study_start_date:'YYYY-MM-DD | blank',
  persona_gender:'male | female', gender:'male | female',
  target_duration_minutes:'1 | 2 | 3 | 5',
  duration_quality:'valid | needs_review | invalid',
  topic:'intro | favorites | shizuoka_culture | talents | daily_routine | free',
  reflection_scale_version:'legacy-135 | 4point-v1 | blank',
  reflection_understood_partner:'legacy-135: 1 | 3 | 5 / 4point-v1: 1 | 2 | 3 | 4',
  reflection_conveyed_ideas:'legacy-135: 1 | 3 | 5 / 4point-v1: 1 | 2 | 3 | 4',
  reflection_noticed_language_culture:'legacy-135: 1 | 3 | 5 / 4point-v1: 1 | 2 | 3 | 4',
  usage_context_inferred:'group_like | individual_like | unknown',
  lesson_context_inferred:'in_lesson | outside_lesson | unknown',
  lesson_context_rule_version:RESEARCH_LESSON_CONTEXT_RULE_VERSION,
  persona_label_condition:'shown | hidden',
  country_label_visible:'0 | 1', accent_label_visible:'0 | 1', flag_visible:'0 | 1', session_completed:'0 | 1',
  student_selected_speech_rate:'0.75–1.25',
  tts_telemetry_version:'cors-visible-v1 | legacy_unreliable',
  tts_primary_provider:'azure-speech',
  tts_actual_provider:'azure-speech | google-chirp3-hd | device-fallback | mixed | not_observed',
  tts_provider_observed:'0 | 1', tts_provider_deviation:'0 | 1 | blank',
  tts_fallback_reason:'timeout | http_429 | auth | azure_5xx | configuration | invalid_audio | network | unknown | cloud_unavailable | blank',
  research_schema_version:RESEARCH_EXPORT_SCHEMA_VERSION,
  session_finish_reason:'timer | user_early | unspecified | blank',
  speaker:'child | ai',
  dictionary_source:'curriculum | persona',
  profile_field:'likes | major | city | landmark',
  persona_category:'interest | major | place',
  curriculum_grade:'5 | 6',
  data_quality_flag:'complete | missing_reflection | interrupted | missing_core',
};

const NUMERIC_FIELDS = new Set([
  'grade_level','lifetime_session_number','daily_session_number','days_since_previous_session','child_total_words',
  'mean_child_words_per_turn','max_child_words_per_turn','child_unique_word_types','child_turn_count','ai_turn_count',
  'dialogue_utterance_count','child_repair_count','child_reason_expression_count','target_duration_minutes','actual_duration_seconds','wall_duration_seconds','active_dialogue_seconds','analysis_duration_seconds',
  'reflection_conveyed_ideas','reflection_understood_partner','reflection_noticed_language_culture','same_class_starts_5min',
  'same_class_starts_10min','same_class_unique_participants_10min','country_label_visible','accent_label_visible','flag_visible','help_open_count','vocab_bank_open_count',
  'speech_rate_change_count','student_selected_speech_rate','tts_provider_observed','tts_provider_event_count','tts_fallback_count','tts_provider_deviation','schema_version','session_completed','mic_error_count','turn_sequence','speaker_turn_number',
  'is_question','is_reciprocal_question','is_repair','is_reason_expression','formal_study_participant',
]);

function metaFor(file: ResearchExportDatasetName, variable: string) {
  return {
    definition: FIELD_DEFINITION[variable] || variable.replace(/_/g, ' '),
    dataType: NUMERIC_FIELDS.has(variable) ? 'number' : 'string',
    allowedValues: ALLOWED_VALUES[variable] || '',
    analysisUse: FILE_ANALYSIS_USE[file],
  };
}

function buildCodebookRows(): Row[] {
  const rows: Row[] = [];
  for (const file of ['sessions','utterances','expressions','personas'] as ResearchExportDatasetName[]) {
    for (const variable of RESEARCH_EXPORT_HEADERS[file]) {
      const meta = metaFor(file, variable);
      rows.push({
        file_name: `${file}.csv`, variable, definition: meta.definition, data_type: meta.dataType,
        allowed_values: meta.allowedValues, analysis_use: meta.analysisUse,
      });
    }
  }
  for (const variable of RESEARCH_EXPORT_HEADERS.codebook) {
    const meta = metaFor('codebook', variable);
    rows.push({
      file_name: 'codebook.csv', variable, definition: meta.definition, data_type: meta.dataType,
      allowed_values: meta.allowedValues, analysis_use: meta.analysisUse,
    });
  }
  return rows;
}

function eventCountMap(rows: Row[]): Map<string, Map<string, number>> {
  const out = new Map<string, Map<string, number>>();
  for (const row of rows) {
    const sessionId = String(row.session_id || '');
    if (!sessionId) continue;
    const map = out.get(sessionId) || new Map<string, number>();
    const type = String(row.event_type || '');
    map.set(type, (map.get(type) || 0) + 1);
    out.set(sessionId, map);
  }
  return out;
}

function personaRows(): Row[] {
  return RESEARCH_PERSONAS.map((persona) => ({
    persona_id: persona.id,
    name: persona.name,
    country: persona.country,
    gender: persona.gender,
    city: persona.city,
    major: persona.major,
    likes: persona.likes.join(' | '),
    heritage_landmark: persona.heritageLandmark || '',
    profile_text_ja: persona.japaneseBio,
  }));
}

function exportStudyMetadata(row: Row) {
  const classId = String(row.class_id || '');
  const explicitCondition = String(row.school_condition || '');
  const condition = explicitCondition === 'comparison' || explicitCondition === 'intervention'
    ? explicitCondition
    : (/^[56]-[123]$/.test(classId) ? 'intervention' : '');
  const siteId = String(row.site_id || '') || (condition === 'comparison' ? 'site_b' : condition === 'intervention' ? 'site_a' : '');
  return {
    site_id: siteId,
    school_condition: condition,
    formal_study_participant: row.formal_study_participant ?? '',
    study_start_date: row.study_start_date ?? '',
  };
}

export function projectResearchAnalysisSessionPage(sessions: Record<string, any>[]) {
  return sessions.filter(isResearchTargetSession).map(projectResearchAnalysisSession);
}

export function buildResearchAnalysisExportSessionRows(sessions: ReturnType<typeof projectResearchAnalysisSession>[]) {
  return buildProjectedResearchAnalysisSessions(sessions).map((row) => ({ ...row, ...exportStudyMetadata(row) }));
}

function buildResearchExportDataSetsFromTechnical(raw: ReturnType<typeof buildResearchDataSets>): ExportDataSets {
  const eventCounts = eventCountMap(raw.system_events);
  const turnCounts = new Map<string, { child: number; ai: number }>();
  for (const row of raw.turns) {
    const sessionId = String(row.session_id || '');
    const counts = turnCounts.get(sessionId) || { child: 0, ai: 0 };
    if (row.speaker === 'child') counts.child += 1;
    if (row.speaker === 'ai') counts.ai += 1;
    turnCounts.set(sessionId, counts);
  }

  const sessions = raw.sessions.map((row) => {
    const sessionId = String(row.session_id || '');
    const counts = turnCounts.get(sessionId) || { child: Number(row.child_turn_count || 0), ai: 0 };
    const events = eventCounts.get(sessionId) || new Map<string, number>();
    const copy: Row = {
      ...row,
      ...exportStudyMetadata(row),
      research_schema_version: RESEARCH_EXPORT_SCHEMA_VERSION,
      ai_turn_count: counts.ai,
      dialogue_utterance_count: counts.child + counts.ai,
      help_open_count: events.get('help_open') || 0,
      vocab_bank_open_count: events.get('vocab_bank_open') || 0,
      speech_rate_change_count: events.get('speech_rate_change') || 0,
    };
    return Object.fromEntries(RESEARCH_EXPORT_HEADERS.sessions.map((key) => [key, copy[key] ?? '']));
  });

  const sessionById = new Map(sessions.map((row) => [String(row.session_id || ''), row]));
  const utterances = raw.turns.map((row) => {
    const session = sessionById.get(String(row.session_id || '')) || {};
    const copy: Row = {
      ...row,
      site_id: session.site_id || row.site_id || '',
      school_condition: session.school_condition || row.school_condition || '',
      formal_study_participant: session.formal_study_participant ?? row.formal_study_participant ?? '',
      study_start_date: session.study_start_date || row.study_start_date || '',
      utterance_id: `u_${String(row.session_id || '')}_${String(row.turn_sequence || '')}`,
      persona_id: session.persona_id || '',
      topic: session.topic || '',
    };
    return Object.fromEntries(RESEARCH_EXPORT_HEADERS.utterances.map((key) => [key, copy[key] ?? '']));
  });

  const expressions = raw.expressions.map((row) => {
    const session = sessionById.get(String(row.session_id || '')) || {};
    const copy: Row = {
      ...row,
      site_id: session.site_id || row.site_id || '',
      school_condition: session.school_condition || row.school_condition || '',
      formal_study_participant: session.formal_study_participant ?? row.formal_study_participant ?? '',
      study_start_date: session.study_start_date || row.study_start_date || '',
      utterance_id: `u_${String(row.session_id || '')}_${String(row.turn_sequence || '')}`,
    };
    return Object.fromEntries(RESEARCH_EXPORT_HEADERS.expressions.map((key) => [key, copy[key] ?? '']));
  });

  return {
    sessions,
    utterances,
    expressions,
    personas: personaRows(),
    codebook: buildCodebookRows(),
  };
}

export function buildResearchExportDataSets(rawSessions: Record<string, any>[]): ExportDataSets {
  const researchSessions = rawSessions.filter(isResearchTargetSession);
  return buildResearchExportDataSetsFromTechnical(buildResearchDataSets(researchSessions));
}

function textQuery(value: unknown): string { return typeof value === 'string' ? value.trim() : ''; }
export type ResearchDataScope = 'main' | 'pilot_b' | 'test' | 'reserve';
export const MAIN_RESEARCH_START_DATE = '2026-09-17';
const PILOT_B_OFFICIAL_DATES = new Set(['2026-09-09']);
export function researchDataScopeForRow(row: Record<string, unknown>): ResearchDataScope {
  const storedClass = String(row.class_id || '');
  const localDate = String(row.local_date || '');
  const formal = Number(row.formal_study_participant || 0) === 1;
  const condition = String(row.school_condition || '');
  const studyStartDate = String(row.study_start_date || '');
  if (storedClass === 'テスト') return 'test';
  if (storedClass === '予備') return 'reserve';
  if (storedClass === '5-PB' || storedClass === '6-PB') return PILOT_B_OFFICIAL_DATES.has(localDate) ? 'pilot_b' : 'test';
  if (formal && condition === 'comparison') return (!studyStartDate || localDate >= studyStartDate) ? 'main' : 'test';
  if (formal && /^[56]-[123]$/.test(storedClass)) return localDate >= MAIN_RESEARCH_START_DATE ? 'main' : 'test';
  return 'test';
}
function dataScopeMatches(row: Row, scope: string): boolean {
  if (!scope || scope === 'all') return true;
  return researchDataScopeForRow(row) === scope;
}
function schoolConditionForRow(row: Row): 'intervention' | 'comparison' | '' {
  const explicit = String(row.school_condition || '');
  if (explicit === 'intervention' || explicit === 'comparison') return explicit;
  const classId = String(row.class_id || '');
  if (/^[56]-C[1-9]$/.test(classId)) return 'comparison';
  if (/^[56]-[123]$/.test(classId)) return 'intervention';
  return '';
}
export function normalizeFormalResearchExportQuery(query: ResearchFilterQuery): ResearchFilterQuery {
  const scope = textQuery(query.dataScope);
  const condition = textQuery(query.schoolCondition);
  return {
    ...query,
    dataScope: (!scope || scope === 'all') ? 'main' : scope,
    schoolCondition: condition || 'intervention',
  };
}
function gradeMatches(row: Row, grade: string): boolean {
  if (!grade || grade === 'all') return true;
  return (grade === '5' || grade === '6') && String(row.grade_level || '') === grade;
}
function classMatches(row: Row, classId: string): boolean {
  if (!classId || classId === 'all') return true;
  const storedClass = String(row.class_id || '');
  if (['1','2','3'].includes(classId)) return storedClass.endsWith(`-${classId}`);
  return storedClass === classId;
}
function filterSessions(rows: Row[], query: ResearchFilterQuery): Row[] {
  const start = textQuery(query.start);
  const end = textQuery(query.end);
  const classId = textQuery(query.classId);
  const grade = textQuery(query.grade);
  const dataScope = textQuery(query.dataScope);
  const schoolCondition = textQuery(query.schoolCondition) || ((!dataScope || dataScope === 'main') ? 'intervention' : 'all');
  const personaId = textQuery(query.personaId);
  const label = textQuery(query.labelCondition);
  const topic = textQuery(query.topic);
  const completeOnly = String(query.completeOnly || '') === '1';
  return rows.filter((row) => {
    const date = String(row.local_date || '');
    return (!start || date >= start) && (!end || date <= end)
      && dataScopeMatches(row, dataScope) && classMatches(row, classId) && gradeMatches(row, grade)
      && (researchDataScopeForRow(row) !== 'main' || !schoolCondition || schoolCondition === 'all' || schoolConditionForRow(row) === schoolCondition)
      && (!personaId || personaId === 'all' || String(row.persona_id || '') === personaId)
      && (!label || label === 'all' || String(row.persona_label_condition || '') === label)
      && (!topic || topic === 'all' || String(row.topic || '') === topic)
      && (!completeOnly || String(row.data_quality_flag || '') === 'complete');
  });
}

export function filterResearchSessionRows(rows: Row[], query: ResearchFilterQuery): Row[] {
  return filterSessions(rows, query);
}

export function filterResearchExportDataSets(data: ExportDataSets, query: ResearchFilterQuery): ExportDataSets {
  const sessions = filterSessions(data.sessions, query);
  const allowed = new Set(sessions.map((row) => String(row.session_id || '')));
  return {
    sessions,
    utterances: data.utterances.filter((row) => allowed.has(String(row.session_id || ''))),
    expressions: data.expressions.filter((row) => allowed.has(String(row.session_id || ''))),
    personas: data.personas,
    codebook: data.codebook,
  };
}

function csvCell(value: unknown): string {
  const numeric = typeof value === 'number' && Number.isFinite(value);
  const original = value === null || value === undefined ? '' : String(value);
  const safe = !numeric && /^\s*[=+\-@]/.test(original) ? `'${original}` : original;
  return `"${safe.replace(/"/g, '""')}"`;
}

export function serializeResearchCsv(rows: Row[], dataset: ResearchExportDatasetName): string {
  const headers = RESEARCH_EXPORT_HEADERS[dataset];
  return '\uFEFF' + [
    headers.map(csvCell).join(','),
    ...rows.map((row) => headers.map((key) => csvCell(row[key])).join(',')),
  ].join('\n');
}

function round(value: number, digits = 2): number {
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}
function average(values: number[]): number {
  return values.length ? values.reduce((sum, value) => sum + value, 0) / values.length : 0;
}
function topicLabel(id: string): string {
  return ({
    intro:'自己紹介・あいさつ', favorites:'好きなもの・すきなこと', shizuoka_culture:'静岡のじまん＆世界の文化',
    talents:'できること・得意なこと', daily_routine:'ふだんの生活・一日のようす', free:'自由トーク・おしゃべり',
  } as Record<string,string>)[id] || id;
}
function localDateTimeMs(value: unknown): number {
  const text = String(value || '').trim();
  if (!text) return 0;
  const normalized = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(text) ? `${text.replace(' ', 'T')}+09:00` : text;
  const parsed = Date.parse(normalized);
  return Number.isFinite(parsed) ? parsed : 0;
}
function normalizedCountry(value: unknown): string {
  const raw = String(value || '').trim().toLowerCase().replace(/[._-]/g, ' ').replace(/\s+/g, ' ');
  const aliases: Record<string, string> = {
    'usa':'united states','u s a':'united states','united states of america':'united states',
    'uk':'united kingdom','u k':'united kingdom','great britain':'united kingdom',
    'korea':'south korea','republic of korea':'south korea',
  };
  return aliases[raw] || raw;
}

function dashboardTimestampMs(value: unknown): number {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  const parsed = typeof value === 'string' && value.trim() ? Date.parse(value) : Number.NaN;
  return Number.isFinite(parsed) ? parsed : 0;
}

function dashboardTokyoParts(value: unknown): { date:string; time:string; valid:boolean } {
  const ms = dashboardTimestampMs(value);
  if (!ms) return { date:'', time:'', valid:false };
  const formatter = new Intl.DateTimeFormat('en-CA', {
    timeZone:'Asia/Tokyo', year:'numeric', month:'2-digit', day:'2-digit',
    hour:'2-digit', minute:'2-digit', second:'2-digit', hourCycle:'h23',
  });
  const parts = Object.fromEntries(formatter.formatToParts(new Date(ms)).map((part) => [part.type, part.value]));
  return { date:`${parts.year}-${parts.month}-${parts.day}`, time:`${parts.hour}:${parts.minute}:${parts.second}`, valid:true };
}

/** Dashboard-only session rows. Deliberately never reads history or systemEvents. */
export function buildResearchDashboardSessionRows(rawSessions: Record<string, any>[]): Row[] {
  const sessions = rawSessions.filter(isResearchTargetSession);
  const startsByClass = new Map<string, number[]>();
  for (const session of sessions) {
    const classId = String(session.classId || '');
    const started = dashboardTimestampMs(session.startedAt) || dashboardTimestampMs(session.endedAt);
    if (!classId || !started) continue;
    const starts = startsByClass.get(classId) || [];
    starts.push(started); startsByClass.set(classId, starts);
  }
  for (const starts of startsByClass.values()) starts.sort((a,b) => a-b);
  const countNear = (starts:number[], value:number, radius:number) => starts.filter((item) => Math.abs(item-value) <= radius).length;
  const lessonDecisions = buildResearchLessonContextDecisions(sessions);
  return sessions.map((session) => {
    const persona = RESEARCH_PERSONAS.find((item) => item.id === String(session.personaId || session.aiStudentId || ''));
    const startedMs = dashboardTimestampMs(session.startedAt) || dashboardTimestampMs(session.endedAt);
    const started = dashboardTokyoParts(startedMs);
    const ended = dashboardTokyoParts(session.endedAt || session.startedAt);
    const classId = String(session.classId || '');
    const classStarts = startsByClass.get(classId) || [];
    const same5 = startedMs ? countNear(classStarts, startedMs, 5*60_000) : 0;
    const same10 = startedMs ? countNear(classStarts, startedMs, 10*60_000) : 0;
    const usage = started.valid && classId ? (same5 >= 8 || same10 >= 12 ? 'group_like' : 'individual_like') : 'unknown';
    const lessonDecision = lessonDecisions.get(String(session.sessionId || ''));
    const lessonContext = lessonDecision?.lessonContext || 'unknown';
    const childTurns = Math.max(0, Number(session.totalTurns || 0));
    const optionalNonNegative = (value: unknown): number | null => {
      if (value === null || value === undefined || value === '') return null;
      const parsed = Number(value);
      return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
    };
    const aiTurns = optionalNonNegative(session.aiTurnCount);
    const storedDialogueTurns = optionalNonNegative(session.dialogueUtteranceCount);
    const dialogueTurns = storedDialogueTurns !== null
      ? storedDialogueTurns
      : aiTurns !== null && childTurns > 0
        ? childTurns + aiTurns
        : null;
    const childWords = Math.max(0, Number(session.totalChildWords || 0));
    const hasCore = Boolean(session.sessionId && session.researchId && childTurns > 0);
    const hasReflection = Boolean(session.reflection && typeof session.reflection === 'object');
    const explicitStatus = String(session.sessionStatus || '');
    const completed = hasCore && (explicitStatus === 'completed'
      || (!explicitStatus && Boolean(session.endedAt)));
    const quality = !hasCore ? 'missing_core' : !completed ? 'interrupted' : !hasReflection ? 'missing_reflection' : 'complete';
    const durationAssessment = assessResearchDuration(session);
    const grade = session.gradeLevel || (classId.startsWith('5-') ? 5 : classId.startsWith('6-') ? 6 : '');
    return {
      research_id:session.researchId || '', site_id:session.studySiteId || '', school_condition:session.schoolCondition || '',
      formal_study_participant:session.formalStudyParticipant === true ? 1 : 0, study_start_date:session.studyStartDate || '',
      class_id:classId, session_id:session.sessionId || '', grade_level:grade,
      local_date:session.localDate || started.date, local_start_time:started.time, local_end_time:ended.time,
      local_started_at:started.valid ? `${started.date} ${started.time}` : '', local_ended_at:ended.valid ? `${ended.date} ${ended.time}` : '',
      persona_id:session.personaId || session.aiStudentId || '', persona_country:session.personaCountry || persona?.country || '',
      persona_label_condition:session.personaLabelCondition || 'shown', assigned_partner_country:session.assignedPartnerCountry || '',
      assignment_announced_at:session.assignmentAnnouncedAt || '', topic:session.topic || '',
      child_total_words:childWords, child_turn_count:childTurns, ai_turn_count:aiTurns,
      dialogue_utterance_count:dialogueTurns, dialogue_turn_metric_source:session.dialogueTurnMetricSource || '',
      target_duration_minutes:session.targetDurationMinutes || 0,
      actual_duration_seconds:session.actualDurationSeconds || 0,
      wall_duration_seconds:session.wallDurationSeconds ?? '',
      active_dialogue_seconds:session.activeDialogueSeconds ?? '',
      duration_quality:durationAssessment.quality,
      duration_quality_reason:durationAssessment.reason,
      analysis_duration_seconds:durationAssessment.seconds ?? '',
      session_status_recorded: explicitStatus,
      reflection_scale_version:session.reflection?.scaleVersion || (session.reflection ? 'legacy-135' : ''),
      reflection_understood_partner:session.reflection?.understoodPartner ?? '', reflection_conveyed_ideas:session.reflection?.conveyedIdeas ?? '',
      reflection_noticed_language_culture:session.reflection?.noticedLanguageCulture ?? '',
      same_class_starts_5min:same5, same_class_starts_10min:same10,
      same_class_unique_participants_10min:lessonDecision?.sameClassUniqueParticipants10Min || 0,
      lesson_cluster_start_local:lessonDecision?.lessonClusterStartLocal || '',
      lesson_context_rule_version:lessonDecision?.lessonContextRuleVersion || RESEARCH_LESSON_CONTEXT_RULE_VERSION,
      usage_context_inferred:usage, lesson_context_inferred:lessonContext,
      data_quality_flag:quality, mic_error_count:Number(session.micErrorCount || 0),
      tts_fallback_count:Number(session.ttsFallbackCount || 0), ai_request_failure_count:Number(session.aiRequestFailureCount || 0),
    };
  });
}

export function buildResearchTopExpressions(rawSessions: Record<string, any>[], query: ResearchFilterQuery = {}) {
  const targetSessions = rawSessions.filter(isResearchTargetSession);
  const technical = buildResearchDataSets(targetSessions);
  const allowed = new Set(filterSessions(buildResearchDashboardSessionRows(targetSessions), query).map((row) => String(row.session_id || '')));
  const top = new Map<string, { count:number; source:string }>();
  for (const row of technical.expressions) {
    if (row.speaker !== 'child' || !allowed.has(String(row.session_id || ''))) continue;
    const expression = String(row.expression || '').trim();
    if (!expression) continue;
    const key = `${String(row.dictionary_source || '')}:${expression.toLowerCase()}`;
    const current = top.get(key) || { count:0, source:String(row.dictionary_source || '') };
    current.count += 1; top.set(key, current);
  }
  return [...top.entries()].map(([key,value]) => ({ expression:key.split(':').slice(1).join(':'), count:value.count, source:value.source }))
    .sort((a,b) => b.count-a.count).slice(0,10);
}

export function buildResearchRecentSessions(rawSessions: Record<string, any>[], query: ResearchFilterQuery = {}, limit?: number) {
  const rows = filterSessions(buildResearchDashboardSessionRows(rawSessions), query)
    .sort((a,b) => String(b.local_started_at || '').localeCompare(String(a.local_started_at || '')));
  const selectedRows = Number.isFinite(limit) && Number(limit) > 0
    ? rows.slice(0, Math.trunc(Number(limit)))
    : rows;
  const personaNames = new Map(personaRows().map((row) => [String(row.persona_id), String(row.name)]));
  return selectedRows.map((row) => ({
    session_id:row.session_id || '', local_started_at:row.local_started_at || '', research_id:row.research_id || '', persona_id:row.persona_id || '',
    persona_name:personaNames.get(String(row.persona_id || '')) || '', topic:topicLabel(String(row.topic || '')),
    target_duration_minutes:row.target_duration_minutes || '', data_quality_flag:row.data_quality_flag || '', child_total_words:row.child_total_words ?? null,
  }));
}

export function buildCumulativeLessonReflectionRows(
  sessions: Row[],
  lessonSessionIds: ReadonlySet<string>,
) {
  const dates = [...new Set(sessions
    .map((row) => String(row.local_date || ''))
    .filter((date) => /^\d{4}-\d{2}-\d{2}$/.test(date)))]
    .sort();
  const rowsByDate = new Map<string, Row[]>();
  for (const row of sessions) {
    const date = String(row.local_date || '');
    const sessionId = String(row.session_id || '');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !lessonSessionIds.has(sessionId)) continue;
    const rows = rowsByDate.get(date) || [];
    rows.push(row);
    rowsByDate.set(date, rows);
  }
  const sums = [0,0,0];
  const counts = [0,0,0];
  return dates.map((date) => {
    const observed = [false,false,false];
    for (const row of rowsByDate.get(date) || []) {
      if (String(row.data_quality_flag || '') !== 'complete' || String(row.reflection_scale_version || '') !== '4point-v1') continue;
      [row.reflection_understood_partner,row.reflection_conveyed_ideas,row.reflection_noticed_language_culture].forEach((value, index) => {
        const rating = Number(value);
        if (![1,2,3,4].includes(rating)) return;
        sums[index] += rating;
        counts[index] += 1;
        observed[index] = true;
      });
    }
    return {
      date,
      reflection_understood:counts[0] ? round(sums[0] / counts[0], 2) : null,
      reflection_understood_n:counts[0],
      reflection_understood_observed:observed[0],
      reflection_conveyed:counts[1] ? round(sums[1] / counts[1], 2) : null,
      reflection_conveyed_n:counts[1],
      reflection_conveyed_observed:observed[1],
      reflection_culture:counts[2] ? round(sums[2] / counts[2], 2) : null,
      reflection_culture_n:counts[2],
      reflection_culture_observed:observed[2],
    };
  });
}

export function buildResearchDashboardData(
  rawSessions: Record<string, any>[],
  query: ResearchFilterQuery = {},
  options: { includeInternal?: boolean } = {},
) {
  const allData: ExportDataSets = {
    sessions:buildResearchDashboardSessionRows(rawSessions), utterances:[], expressions:[], personas:personaRows(), codebook:buildCodebookRows(),
  };
  const data = filterResearchExportDataSets(allData, query);

  const participants = new Set(data.sessions.map((row) => String(row.research_id || '')).filter(Boolean));
  const complete = data.sessions.filter((row) => String(row.data_quality_flag || '') === 'complete').length;
  const latestAt = data.sessions.map((row) => String(row.local_ended_at || row.local_started_at || '')).sort().at(-1) || '';
  const sessionWordsPerMinute = (row: Row): number | null => {
    if (String(row.data_quality_flag || '') === 'missing_core') return null;
    const words = Number(row.child_total_words);
    const seconds = rateEligibleDurationSeconds(row);
    const childTurns = Number(row.child_turn_count);
    if (!Number.isFinite(words) || words < 0 || seconds === null || !Number.isFinite(childTurns) || childTurns <= 0) return null;
    return words * 60 / seconds;
  };
  const sessionWpmValues = data.sessions.map(sessionWordsPerMinute).filter((value): value is number => value !== null);
  const meanChildWordsPerMinute = sessionWpmValues.length ? round(average(sessionWpmValues), 1) : 0;

  type SeriesBucket = { sessions:number; words:number[]; childWords:number; durationSeconds:number; reflections:[number[],number[],number[]] };
  const daily = new Map<string, SeriesBucket>();
  const weekly = new Map<string, SeriesBucket>();
  const weekStart = (date: string): string => {
    const parsed = new Date(`${date}T00:00:00Z`);
    if (Number.isNaN(parsed.getTime())) return date;
    const offset = (parsed.getUTCDay() + 6) % 7;
    parsed.setUTCDate(parsed.getUTCDate() - offset);
    return parsed.toISOString().slice(0, 10);
  };
  const addSeries = (target: Map<string, SeriesBucket>, key: string, row: Row) => {
    const bucket = target.get(key) || { sessions:0, words:[], childWords:0, durationSeconds:0, reflections:[[],[],[]] as [number[],number[],number[]] };
    bucket.sessions += 1;
    const words = Number(row.child_total_words);
    const seconds = rateEligibleDurationSeconds(row);
    if (Number.isFinite(words)) bucket.words.push(words);
    if (Number.isFinite(words) && seconds !== null && seconds > 0) {
      bucket.childWords += words; bucket.durationSeconds += seconds;
    }
    if (String(row.reflection_scale_version || '') === '4point-v1') {
      [row.reflection_understood_partner,row.reflection_conveyed_ideas,row.reflection_noticed_language_culture].forEach((value, index) => {
        const rating = Number(value);
        if ([1,2,3,4].includes(rating)) bucket.reflections[index].push(rating);
      });
    }
    target.set(key, bucket);
  };
  for (const row of data.sessions) {
    const date = String(row.local_date || '');
    if (!date) continue;
    addSeries(daily, date, row);
    addSeries(weekly, weekStart(date), row);
  }

  const counts = (key: string) => {
    const map = new Map<string, number>();
    for (const row of data.sessions) {
      const value = String(row[key] || '未設定');
      map.set(value, (map.get(value) || 0) + 1);
    }
    return [...map.entries()].map(([label,value]) => ({ label,value })).sort((a,b) => b.value - a.value || a.label.localeCompare(b.label,'ja'));
  };
  const personaUsageCounts = new Map(counts('persona_id').map((item) => [item.label, item.value]));
  const personaUsage = RESEARCH_PERSONAS.map((persona) => ({ label: persona.name, value: personaUsageCounts.get(persona.id) || 0 }));

  const quality = counts('data_quality_flag');
  const durationAudit = { invalid: 0, needs_review: 0 };
  for (const row of data.sessions) {
    const assessment = assessResearchDuration(row);
    if (assessment.quality === 'invalid') durationAudit.invalid += 1;
    if (assessment.quality === 'needs_review') durationAudit.needs_review += 1;
  }
  if (durationAudit.invalid > 0) quality.push({ label: '時間異常（無効）', value: durationAudit.invalid });
  if (durationAudit.needs_review > 0) quality.push({ label: '時間異常（要確認）', value: durationAudit.needs_review });
  const aiFailures = data.sessions.reduce((sum,row) => sum + Number(row.ai_request_failure_count || 0), 0);
  const micErrors = data.sessions.reduce((sum,row) => sum + Number(row.mic_error_count || 0), 0);
  const ttsFallbacks = data.sessions.reduce((sum,row) => sum + Number(row.tts_fallback_count || 0), 0);
  const systemQuality = [
    { label:'AI応答失敗', value:aiFailures },
    { label:'マイクエラー', value:micErrors },
    { label:'TTSフォールバック', value:ttsFallbacks },
  ];

  let beforeAnnouncement = 0;
  let afterAnnouncement = 0;
  let afterCountryEligible = 0;
  let afterCountryMatched = 0;
  const configuredParticipants = new Set<string>();
  const individualSessions = data.sessions.filter((row) => row.usage_context_inferred === 'individual_like');
  const groupLikeSessions = data.sessions.filter((row) => row.usage_context_inferred === 'group_like');
  for (const row of data.sessions) {
    const announcedMs = localDateTimeMs(row.assignment_announced_at);
    const startedMs = localDateTimeMs(row.local_started_at);
    if (!announcedMs || !startedMs) continue;
    configuredParticipants.add(String(row.research_id || ''));
    if (startedMs < announcedMs) {
      beforeAnnouncement += 1;
      continue;
    }
    afterAnnouncement += 1;
    const assignedCountry = normalizedCountry(row.assigned_partner_country);
    const personaCountry = normalizedCountry(row.persona_country);
    if (assignedCountry && personaCountry) {
      afterCountryEligible += 1;
      if (assignedCountry === personaCountry) afterCountryMatched += 1;
    }
  }
  const individualDays = new Set(individualSessions.map((row) => `${String(row.research_id || '')}|${String(row.local_date || '')}`).filter((value) => !value.endsWith('|')));
  const individualTotalSeconds = individualSessions.reduce((sum,row) => sum + (rateEligibleDurationSeconds(row) || 0), 0);

  const seriesRows = (source: Map<string, SeriesBucket>) => [...source.entries()]
    .sort(([a],[b]) => a.localeCompare(b))
    .map(([date,value]) => ({
      date,
      sessions:value.sessions,
      mean_child_words:round(average(value.words),1),
      mean_child_words_per_minute:value.durationSeconds > 0 ? round(value.childWords * 60 / value.durationSeconds,1) : null,
      reflection_understood:value.reflections[0].length ? round(average(value.reflections[0]),2) : null,
      reflection_understood_n:value.reflections[0].length,
      reflection_conveyed:value.reflections[1].length ? round(average(value.reflections[1]),2) : null,
      reflection_conveyed_n:value.reflections[1].length,
      reflection_culture:value.reflections[2].length ? round(average(value.reflections[2]),2) : null,
      reflection_culture_n:value.reflections[2].length,
    }));
  const dailyRows = seriesRows(daily);
  const weeklyRows = seriesRows(weekly);
  const aggregation = dailyRows.length > 21 ? 'weekly' : 'daily';
  const chartRows = aggregation === 'weekly' ? weeklyRows : dailyRows;

  const cumulativeDailyRows = (() => {
    const rowsByDate = new Map<string, Row[]>();
    for (const row of data.sessions) {
      const date = String(row.local_date || '');
      if (!date) continue;
      const rows = rowsByDate.get(date) || [];
      rows.push(row);
      rowsByDate.set(date, rows);
    }
    let cumulativeSessions = 0;
    let wpmSum = 0;
    let wpmN = 0;
    const reflectionSums = [0,0,0];
    const reflectionNs = [0,0,0];
    return [...rowsByDate.entries()]
      .sort(([a],[b]) => a.localeCompare(b))
      .map(([date, rows]) => {
        for (const row of rows) {
          cumulativeSessions += 1;
          const wpm = sessionWordsPerMinute(row);
          if (wpm !== null) {
            wpmSum += wpm;
            wpmN += 1;
          }
          if (String(row.data_quality_flag || '') !== 'missing_core' && String(row.reflection_scale_version || '') === '4point-v1') {
            [row.reflection_understood_partner,row.reflection_conveyed_ideas,row.reflection_noticed_language_culture].forEach((value, index) => {
              const rating = Number(value);
              if ([1,2,3,4].includes(rating)) {
                reflectionSums[index] += rating;
                reflectionNs[index] += 1;
              }
            });
          }
        }
        return {
          date,
          sessions:cumulativeSessions,
          mean_child_words_per_minute:wpmN ? round(wpmSum / wpmN, 1) : null,
          mean_child_words_per_minute_n:wpmN,
          reflection_understood:reflectionNs[0] ? round(reflectionSums[0] / reflectionNs[0], 2) : null,
          reflection_understood_n:reflectionNs[0],
          reflection_conveyed:reflectionNs[1] ? round(reflectionSums[1] / reflectionNs[1], 2) : null,
          reflection_conveyed_n:reflectionNs[1],
          reflection_culture:reflectionNs[2] ? round(reflectionSums[2] / reflectionNs[2], 2) : null,
          reflection_culture_n:reflectionNs[2],
        };
      });
  })();

  const payload = {
    success:true,
    metrics:{
      participantCount:participants.size,
      totalSessions:data.sessions.length,
      childUtteranceCount:data.sessions.reduce((sum,row) => sum + Number(row.child_turn_count || 0), 0),
      meanChildWordsPerMinute,
      completeRate:data.sessions.length ? round((complete / data.sessions.length) * 100,1) : 0,
      latestAt,
    },
    researchIndicators:{
      announcementConfiguredParticipants:configuredParticipants.size,
      beforeAnnouncementSessions:beforeAnnouncement,
      afterAnnouncementSessions:afterAnnouncement,
      assignedCountryPersonaEligibleSessions:afterCountryEligible,
      assignedCountryPersonaMatchedSessions:afterCountryMatched,
      assignedCountryPersonaSharePercent:afterCountryEligible ? round(afterCountryMatched * 100 / afterCountryEligible,1) : null,
      individualUseCount:individualSessions.length,
      individualUseDays:individualDays.size,
      individualUseTotalSeconds:individualTotalSeconds,
      groupLikeUseCount:groupLikeSessions.length,
    },
    filters:{
      dataScopes:['main','pilot_b','test','reserve'],
      schoolConditions:['intervention','comparison'],
      classes:[...new Set(data.sessions.map((row) => String(row.class_id || '')).filter(Boolean))].sort((a,b) => a.localeCompare(b,'ja')),
      grades:['5','6'],
      personas:RESEARCH_PERSONAS.map((persona) => persona.id),
      labelConditions:['shown','hidden'],
      topics:['intro','favorites','shizuoka_culture','talents','daily_routine','free'],
    },
    charts:{ daily:chartRows, cumulativeDaily:cumulativeDailyRows, aggregation, personas:personaUsage },
    dataQuality:quality,
    systemQuality,
    topExpressions:[],
    recentSessions:[],
    exportFiles:([
      ['sessions','sessions.csv','匿名ID・日時・Persona・担当留学生・発話量・振り返り・利用文脈・再現性','縦断・告知前後・担当国選択・専有関連分析'],
      ['utterances','utterances.csv','児童・AIの匿名化された全発話と相互行為フラグ','発話内容・repair・応答性・専有の再判定'],
      ['expressions','expressions.csv','教科書辞書＋Persona辞書への一致表現','内容層・相手志向性の補助分析'],
      ['personas','personas.csv','研究対象20名の固定Personaプロフィール','刺激条件・Persona属性の確認'],
      ['codebook','codebook.csv','全CSV列の定義・型・値域・分析用途','変数理解・共同研究・再現可能性'],
    ] as const).map(([dataset,fileName,contains,analysisUse]) => ({
      dataset,fileName,contains,analysisUse,
      rowCount:dataset === 'utterances' || dataset === 'expressions'
        ? '初期表示では未集計（CSV出力時に全件取得）'
        : data[dataset as ResearchExportDatasetName].length,
    })),
  };
  return options.includeInternal
    ? { ...payload, __internal: { exportSessions: allData.sessions } }
    : payload;
}
