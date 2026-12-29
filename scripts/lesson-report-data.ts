/// <reference types="node" />
// Usage: DATABASE_PATH=<db copy> pnpm -s tsx scripts/lesson-report-data.ts [sessionId]
// Without DATABASE_PATH it reads the repo dev DB (./db/eduagent.db). Lessons played in the desktop App live in
// ~/Library/Application Support/EduAgent/eduagent.db: pass a COPY of that file (with its -wal/-shm) via DATABASE_PATH,
// never the live file.
import path from 'path';
import { summarizeRealtimeUsage } from '../src/lib/realtime/usage';
import { INTERRUPTION_KIND, INTERRUPTION_LOG_KIND, LATE_REPLY_KIND, type ChildAnswered, type InterruptionRecord, type InterruptionTrigger, type TeacherStopped } from '../src/lib/realtime/interruption-record';
import fs from 'fs';
import type { Database } from '../src/lib/db/sqlite';
import { getCourseById } from '../src/data/courses';
import type { WordCard } from '../src/types/course';

export interface ReportData {
  session: {
    id: string;
    mode: 'legacy' | 'realtime';
    courseId: string;
    learnerId: string | null;
    courseTitle: string;
    targetWords: string[];
    startTime: string;
    endTime: string | null;
    durationSec: number | null;
    interactionCount: number;
    ended: boolean;
  };
  tokens: {
    realtime?: ReturnType<typeof summarizeRealtimeUsage>;
    llm: {
      requests: number;
      input: number;
      output: number;
      avgInputPerRound: number;
      maxInput: number;
      promptInputBreakdown: PromptInputBreakdownSummary;
    };
    asr: { requests: number; tracked: boolean };
    tts: { requests: number; tracked: boolean };
  };
  anomalies: {
    highAvgInput: boolean;
    asrUsageNotTracked: boolean;
    ttsUsageNotTracked: boolean;
    tokensCorrupted: boolean;
  };
  interactions: Array<{
    n: number;
    ts: string;
    user: string;
    ai: string;
    actions: unknown[];
  }>;
  responses: ResponseRow[];
  responseStats: ResponseStats;
  turnQuality: TurnQuality | null;
  /** Realtime only, null for the push-to-talk classroom. */
  interruptions: InterruptionReport | null;
  /** Realtime only: usable assessor reports; failed responses retried by the assessor do not add a second utterance. */
  childUtterances?: number;
  notAttempts?: Array<{ n: number; ts: string; targetId: string | null; heard: string }>;
  targetRuns?: TargetRun[];
  eval: EvalScorecard;
}

export interface TurnQuality {
  englishLeading: number;
  englishOnly: number;
  repeatedShowCard: number | null;
  praiseMismatch: number;
  praiseMismatchTurns: number[];
  correctionMismatch: number;
  correctionMismatchTurns: number[];
  selfNarration: number;
  stoppingTalk: number;
  firstCues: Array<{ cardId: string; modelled: boolean }>;
}

export interface InterruptionReport {
  /** false: the lesson predates interruption records, which is not the same as having had none. */
  recorded: boolean;
  events: Array<Omit<InterruptionRecord, 'at' | 'responses'> & { ts: string;
    /** `n` points into the report's `responses`; null when that response has no saved row. */
    responses: Array<{ n: number | null; kind: string; status: string; text: string }> }>;
  /** Every group adds up to `total`. */
  summary: { total: number; trigger: Record<InterruptionTrigger, number>; teacherStopped: Record<TeacherStopped, number>; answered: Record<ChildAnswered, number> } | null;
  /** Cross-check: cancelled teacher responses (`responses[].n`) no event accounts for, and event numbers with no readable row. Both should be empty. */
  unlinkedCancelled: number[] | null;
  missing: number[];
  /** The section to paste into the report as is. */
  markdown: string;
}

interface TargetRun { targetId: string; startTurn: number; endTurn: number; length: number; correct: number; cleared: boolean }

export interface ResponseRow { n: number; ts: string; kind: string; status: string; text: string; tools: string; replyMs: number | null }
export interface ResponseStats {
  /** `total`, `completed`, `cancelled` and `emptyCancelled` count teacher/app responses only: the silent assessor rows (kind `assess`) and replies the app cancelled as too late (`late-reply`) are excluded, so they stay comparable with earlier lessons. */
  total: number; completed: number; cancelled: number;
  /** Cancelled with no text and no tools: the child interrupted before the teacher said anything. */
  emptyCancelled: number;
  /** The silent assessor rows (kind `assess`, one or two per child utterance). `failed` = not completed, or the stored report does not parse to a known `result`; `results` counts the parsed ones. All zeros for lessons recorded before the assessor existed. */
  assessments: { total: number; failed: number; results: { correct: number; close: number; wrong: number; not_attempt: number } };
  /** Silence nudges the app made (rows of kind `nudge`). */
  nudges: number;
  replyMs: { count: number; median: number | null; p90: number | null; max: number | null };
}

export interface CourseWord {
  id: string;
  english: string;
  chinese: string;
}

export interface CourseDefinition {
  title: string;
  words: string[];
  wordCards?: CourseWord[];
  quizIds?: string[];
}

export type CourseLoader = (courseId: string) => Promise<CourseDefinition | null>;

interface EvalScorecard {
  sessionHealth: {
    status: 'ok' | 'warn' | 'fail';
    ended: boolean;
    // R1 (2026-07-04, session 6f6e7bec): `ended` only means end_time is non-NULL, which
    // touchLessonLog now sets on every turn — it no longer implies a graceful action:'end'.
    // endedGracefully reads the dedicated DB flag (lesson_logs.ended_gracefully) so the report
    // can tell "client closed the tab mid-lesson" apart from a real graceful end.
    endedGracefully: boolean;
    durationSec: number | null;
    interactionCount: number;
    recordedInteractionCount: number;
    interactionCountMatchesLog: boolean;
    llmRequestsPerInteraction: number;
    providerUsageTracked: {
      realtimeApplicable?: boolean;
      realtime?: boolean;
      asr: boolean;
      tts: boolean;
    };
    tokensCorrupted: boolean;
    issues: string[];
  };
  costContext: {
    llmRequests: number;
    llmInputTokens: number;
    llmOutputTokens: number;
    avgInputPerRound: number;
    maxInput: number;
    highAvgInput: boolean;
    promptBreakdownTrackedTurns: number;
    promptBreakdownCoverageRate: number;
    largestPromptBucket: null | {
      key: string;
      label: string;
      shareOfEstimatedTokens: number;
      avgEstimatedTokens: number;
    };
  };
  teachingLoop: {
    targetWordCount: number;
    attemptedWordCount: number;
    clearedWordCount: number;
    needsReviewWordCount: number;
    coverageRate: number;
    clearRate: number;
    attemptsPerClearedWord: number;
    totalAttempts: number;
    totalCorrect: number;
    clearRateSource: 'rc' | 'legacy_llm_correct' | 'realtime_model' | 'mixed' | 'none';
    words: Array<{
      word: string;
      attempts: number;
      correct: number;
      needsReview: boolean;
      attempted: boolean;
      cleared: boolean;
      rcCorrect: number | null;
      rcTracked: boolean;
    }>;
    stuckCardRuns: Array<{
      cardId: string;
      startTurn: number;
      endTurn: number;
      length: number;
    }> | null;
    maxStuckRunLength: number | null;
  };
  agentBehavior: {
    speechCardMismatchCount: number | null;
    speechCardMismatches: Array<{
      turn: number;
      showCardId: string;
      mentionedOtherCardId: string;
    }> | null;
    prematureClosingCount: number;
    prematureClosingTurns: number[];
    emptyAiResponseTurns: number[];
    emptyActionTurns: number[] | null;
    guardActivity: {
      rcRejectedCount: number;
      rcSuppressedCount: number;
      speechRewriteCount: number;
      speechRewriteByType: Record<string, number>;
    };
    repeatedSpeechRuns: Array<{
      startTurn: number;
      endTurn: number;
      length: number;
      sample: string;
    }>;
    maxRepeatedSpeechRunLength: number;
  };
  nextIterationSignals: Array<{
    key: string;
    severity: 'info' | 'warn' | 'critical';
    reason: string;
    metric: string;
    value: string | number | boolean;
  }>;
}

interface PromptInputBreakdownSummary {
  trackedTurns: number;
  avgTotalChars: number;
  avgSystemChars: number;
  avgMessageChars: number;
  avgMessageCount: number;
  largestBucket: null | {
    key: string;
    label: string;
    by: 'estimatedTokens' | 'chars';
    value: number;
  };
  buckets: Array<{
    key: string;
    label: string;
    totalChars: number;
    avgChars: number;
    totalEstimatedTokens: number;
    avgEstimatedTokens: number;
    shareOfEstimatedTokens: number;
  }>;
}

interface LessonRow {
  lesson_mode?: 'legacy' | 'realtime';
  id: string;
  course_id: string;
  learner_id?: string | null;
  start_time: string;
  end_time: string | null;
  interaction_count: number;
  token_usage: string;
  // R1 (2026-07-04): undefined on pre-v3 DBs (older row shape) — treated as not-graceful.
  ended_gracefully?: number | null;
}

interface InteractionRow {
  timestamp: string;
  user_input: string;
  ai_response: string;
  actions: string;
  model_calls: string;
}

interface WordPerformanceRow {
  word: string;
  attempts: number;
  correct: number;
  needs_review: number;
  // R-C 权威账本(schema v2,2026-07-03)。undefined = 老库无此列;null = 新库旧数据未追踪。
  rc_correct?: number | null;
  rc_cleared?: number | null;
}

export async function buildReport(
  db: Database,
  sessionId: string | null,
  courseLoader: CourseLoader
): Promise<ReportData> {
  const lesson = sessionId
    ? (db.prepare('SELECT * FROM lesson_logs WHERE id = ?').get(sessionId) as LessonRow | undefined)
    : (db.prepare('SELECT * FROM lesson_logs ORDER BY start_time DESC LIMIT 1').get() as LessonRow | undefined);

  if (!lesson) {
    throw new Error(`session not found: ${sessionId ?? '(latest)'}`);
  }

  const course = await courseLoader(lesson.course_id);
  const courseTitle = course?.title ?? lesson.course_id;
  const targetWords = (course?.words ?? []).map((w) => w.toLowerCase());
  const wordCards = buildCourseWordCards(course, targetWords);

  const rows = db.prepare(
    'SELECT timestamp, user_input, ai_response, actions, model_calls FROM interaction_logs WHERE lesson_id = ? ORDER BY id ASC'
  ).all(lesson.id) as InteractionRow[];

  const interactions = rows.map((r, i) => ({
    n: i + 1,
    ts: r.timestamp,
    user: r.user_input,
    ai: r.ai_response,
    actions: safeJsonParse(r.actions, []) as unknown[],
  }));

  const rawResponses = readResponses(db, lesson.id);
  const responses = rawResponses.filter((row) => !isInterruptionRow(row)).map((row, i) => ({ n: i + 1, ts: row.ts, kind: row.kind, status: row.status, text: row.text, tools: row.tools, replyMs: row.replyMs }));
  const usage = parseTokenUsage(lesson.token_usage);
  const mode = lesson.lesson_mode === 'realtime' ? 'realtime' : 'legacy';
  const diagnostics = mode === 'realtime' ? buildRealtimeDiagnostics(responses, rows, course?.quizIds ?? []) : undefined;
  const realtime = mode === 'realtime' ? summarizeRealtimeUsage((safeJsonParse(lesson.token_usage, {}) as { realtime?: unknown }).realtime) : undefined;
  const modelCalls = rows.map((r) => safeJsonParse(r.model_calls, {}) as ModelCallsRow);
  const turnQuality = mode === 'realtime' ? buildTurnQuality(responses, interactions, modelCalls, wordCards) : null;
  const inputs = modelCalls.map((mc) => {
    return mc.llm?.inputTokens ?? 0;
  });
  const sumInput = inputs.reduce((a, b) => a + b, 0);
  const avgInputPerRound = inputs.length > 0 ? Math.round(sumInput / inputs.length) : 0;
  const maxInput = inputs.length > 0 ? Math.max(...inputs) : 0;
  const promptInputBreakdown = summarizePromptInputBreakdown(modelCalls);
  const wordPerformanceRows = readWordPerformance(db, lesson.id);

  const startMs = Date.parse(lesson.start_time);
  const endMs = lesson.end_time ? Date.parse(lesson.end_time) : null;
  const durationSec = endMs !== null ? Math.round((endMs - startMs) / 1000) : null;
  const session: ReportData['session'] = {
    id: lesson.id,
    mode,
    courseId: lesson.course_id,
    learnerId: lesson.learner_id ?? null,
    courseTitle,
    targetWords,
    startTime: lesson.start_time,
    endTime: lesson.end_time,
    durationSec,
    interactionCount: interactions.length,
    ended: lesson.end_time !== null,
  };
  const tokens = {
    ...(realtime ? { realtime } : {}),
    llm: {
      requests: usage.llm.requests,
      input: usage.llm.inputTokens,
      output: usage.llm.outputTokens,
      avgInputPerRound,
      maxInput,
      promptInputBreakdown,
    },
    asr: { requests: usage.asr.requests, tracked: usage.asr.requests > 0 },
    tts: { requests: usage.tts.requests, tracked: usage.tts.requests > 0 },
  };
  const anomalies = {
    highAvgInput: avgInputPerRound > 1000,
    asrUsageNotTracked: mode === 'legacy' && usage.asr.requests === 0,
    ttsUsageNotTracked: mode === 'legacy' && usage.tts.requests === 0,
    tokensCorrupted: usage.corrupted,
  };
  return {
    session: {
      ...session,
    },
    tokens: {
      ...tokens,
    },
    anomalies: {
      ...anomalies,
    },
    interactions,
    responses,
    responseStats: buildResponseStats(responses),
    turnQuality,
    interruptions: mode === 'realtime' ? buildInterruptions(rawResponses) : null,
    ...diagnostics,
    eval: buildEvalScorecard({
      lesson,
      session,
      tokens,
      anomalies,
      interactions,
      modelCalls,
      targetWords,
      wordCards,
      wordPerformanceRows,
      diagnostics,
      turnQuality,
    }),
  };
}

type RawResponse = Omit<ResponseRow, 'n'> & { id: number };
function readResponses(db: Database, lessonId: string): RawResponse[] {
  try {
    const rows = db.prepare('SELECT id, timestamp, kind, status, text, tools, reply_ms FROM realtime_responses WHERE lesson_id = ? ORDER BY id ASC').all(lessonId) as
      Array<{ id: number; timestamp: string; kind: string; status: string; text: string; tools: string; reply_ms: number | null }>;
    return rows.map((r) => ({ id: r.id, ts: r.timestamp, kind: r.kind, status: r.status, text: r.text, tools: r.tools, replyMs: r.reply_ms }));
  } catch {
    return []; // DB from before schema v7
  }
}

function isInterruptionRow(row: { kind: string }): boolean { return row.kind === INTERRUPTION_KIND || row.kind === INTERRUPTION_LOG_KIND; }

const TRIGGER_LABEL: Record<InterruptionTrigger, string> = { speech_detected: '检测到说话声', pause: '暂停', unknown: '未知' };
const DECISION_LABEL: Record<NonNullable<InterruptionRecord['decision']>, string> = { interrupt: '达到打断时长', below_threshold: '未达到打断时长', teacher_finished: '老师已先说完', turn_dropped: '这段话被丢弃' };
const STOPPED_LABEL: Record<TeacherStopped, string> = { yes: '停下', no: '没停', unknown: '未知' };
const ANSWERED_LABEL: Record<ChildAnswered, string> = { yes: '有回应', partial: '回应没说完', no: '没有回应', not_applicable: '不适用', unknown: '未知' };
const NOTE_LABEL: Record<NonNullable<InterruptionRecord['answerNote']>, string> = { child_spoke_again: '孩子又说了话', not_committed: '这段话没有提交', turn_dropped: '这段话被丢弃', audio_not_confirmed: '没确认播出' };

function buildInterruptions(rows: RawResponse[]): InterruptionReport {
  const responses = rows.filter((row) => !isInterruptionRow(row));
  const order = new Map(responses.map((row, i) => [row.id, i + 1]));
  const recorded = rows.some(isInterruptionRow);
  if (!recorded) return { recorded, events: [], summary: null, unlinkedCancelled: null, missing: [], markdown: '这节课没有打断记录，可能是旧课次或记录未写入，不能当作没有打断。' };
  const known = <K extends string>(labels: Record<K, string>, value: unknown): K => (typeof value === 'string' && Object.hasOwn(labels, value) ? value : 'unknown') as K;
  const linked = new Set<number>();
  const events = rows.filter((row) => row.kind === INTERRUPTION_KIND).flatMap((row) => {
    const record = safeJsonParse(row.text, null) as InterruptionRecord | null;
    if (!record || typeof record.n !== 'number') return [];
    const { at, responses: ids, ...rest } = record;
    return [{ ...rest, ts: at ?? row.ts, target: record.target ?? null, trigger: known(TRIGGER_LABEL, record.trigger), teacherStopped: known(STOPPED_LABEL, record.teacherStopped), answered: known(ANSWERED_LABEL, record.answered),
      responses: (Array.isArray(ids) ? ids : []).map((id) => {
        const n = id === null ? undefined : order.get(id);
        if (n === undefined) return { n: null, kind: 'unknown', status: 'unknown', text: '' };
        linked.add(n);
        const { kind, status, text } = responses[n - 1];
        return { n, kind, status, text };
      }) }];
  });
  const count = <K extends string>(labels: Record<K, string>, pick: (event: (typeof events)[number]) => K) => Object.fromEntries(Object.keys(labels).map((key) => [key, events.filter((event) => pick(event) === key).length])) as Record<K, number>;
  const summary = { total: events.length, trigger: count(TRIGGER_LABEL, (e) => e.trigger), teacherStopped: count(STOPPED_LABEL, (e) => e.teacherStopped), answered: count(ANSWERED_LABEL, (e) => e.answered) };
  const unlinkedCancelled = responses.flatMap((row, i) => row.kind !== 'assess' && row.kind !== LATE_REPLY_KIND && row.status === 'cancelled' && !linked.has(i + 1) ? [i + 1] : []);
  const seen = new Set(events.map((event) => event.n));
  const last = Math.max(rows.filter((row) => row.kind === INTERRUPTION_KIND).length, ...events.map((event) => event.n));
  const missing = Array.from({ length: last }, (_, i) => i + 1).filter((n) => !seen.has(n));
  const cell = (text: string) => text.replace(/\s+/g, ' ').replace(/\|/g, '\\|');
  const totals = <K extends string>(labels: Record<K, string>, counts: Record<K, number>) => (Object.keys(labels) as K[]).map((key) => `${labels[key]} ${counts[key]}`).join('、');
  const markdown = [
    ...(events.length ? [
      '| # | 时间 | 模式 | 屏幕 | 当时的回应 | 触发原因 | 说话时长 | 老师 | 孩子的话 |', '|---|---|---|---|---|---|---|---|---|',
      ...events.map((e) => `| ${[e.n, e.ts, e.mode === 'manual' ? '手动' : '自动', e.target ? cell(e.target.id) : '未知',
        `${e.teacher === 'speaking' ? '在说' : '准备中'}：${e.responses.map((r) => r.n === null ? '未知' : cell(`#${r.n} ${r.kind} ${r.text.length > 40 ? `${r.text.slice(0, 40)}…` : r.text}`.trim())).join('；') || '未知'}`,
        TRIGGER_LABEL[e.trigger] + (e.decision ? `（${DECISION_LABEL[e.decision] ?? '未知'}）` : ''), typeof e.speechMs === 'number' ? `${e.speechMs} ms` : e.trigger === 'pause' ? '不适用' : '未知',
        STOPPED_LABEL[e.teacherStopped], ANSWERED_LABEL[e.answered] + (e.answerNote ? `（${NOTE_LABEL[e.answerNote] ?? '未知'}）` : '')].join(' | ')} |`),
      '', `共 ${summary.total} 次。触发：${totals(TRIGGER_LABEL, summary.trigger)}。老师：${totals(STOPPED_LABEL, summary.teacherStopped)}。孩子的话：${totals(ANSWERED_LABEL, summary.answered)}。`,
    ] : ['记录已开启，这节课没有打断。']),
    ...(unlinkedCancelled.length ? [`⚠️ 被取消但没有对应打断记录的回应：${unlinkedCancelled.map((n) => `#${n}`).join('、')}。`] : []),
    ...(missing.length ? [`⚠️ 缺失或读不出的打断记录：${missing.join('、')}。`] : []),
    ...(events.length ? ['', '口径：手动模式的总数含没有让老师停下的短重叠；「有回应」不判断答得对不对题；检测到的说话声可能是回声。'] : []),
  ].join('\n');
  return { recorded, events, summary, unlinkedCancelled, missing, markdown };
}

function buildResponseStats(responses: ResponseRow[]): ResponseStats {
  const waits = responses.flatMap((r) => (r.replyMs === null ? [] : [r.replyMs])).sort((a, b) => a - b);
  const at = (q: number) => waits[Math.min(waits.length - 1, Math.ceil(q * waits.length) - 1)];
  const median = waits.length ? (waits.length % 2 ? waits[(waits.length - 1) / 2] : Math.round((waits[waits.length / 2 - 1] + waits[waits.length / 2]) / 2)) : null;
  const assessor = responses.filter((r) => r.kind === 'assess');
  const teacher = responses.filter((r) => r.kind !== 'assess' && r.kind !== LATE_REPLY_KIND);
  const results = { correct: 0, close: 0, wrong: 0, not_attempt: 0 };
  let failed = 0;
  for (const r of assessor) {
    const report = readAssessment(r);
    if (report) results[report.result]++;
    else failed++;
  }
  return {
    total: teacher.length,
    completed: teacher.filter((r) => r.status === 'completed').length,
    cancelled: teacher.filter((r) => r.status === 'cancelled').length,
    emptyCancelled: teacher.filter((r) => r.status === 'cancelled' && !r.text && !r.tools).length,
    assessments: { total: assessor.length, failed, results },
    nudges: responses.filter((r) => r.kind === 'nudge').length,
    replyMs: { count: waits.length, median, p90: waits.length ? at(0.9) : null, max: waits.length ? waits[waits.length - 1] : null },
  };
}

function readAssessment(row: ResponseRow): { result: 'correct' | 'close' | 'wrong' | 'not_attempt'; heard?: string } | null {
  const report = row.status === 'completed' ? safeJsonParse(row.text, null) : null;
  if (!report || typeof report !== 'object' || !('result' in report) || typeof report.result !== 'string' || !['correct', 'close', 'wrong', 'not_attempt'].includes(report.result)) return null;
  return report as { result: 'correct' | 'close' | 'wrong' | 'not_attempt'; heard?: string };
}

function buildRealtimeDiagnostics(responses: ResponseRow[], rows: InteractionRow[], quizIds: string[]) {
  const utterances = responses.filter((row) => row.kind === 'assess').flatMap((row) => {
    const report = readAssessment(row);
    return report ? [{ row, report }] : [];
  });
  const notAttempts = utterances.flatMap(({ row, report }, i) => report.result === 'not_attempt' ? [{
    n: i + 1,
    ts: row.ts,
    // Old rows have only the tool name: do not infer the screen target from nearby teacher tools.
    targetId: row.tools.match(/(?:^|,)record_assessment\(([^)]+)\)(?:,|$)/)?.[1] ?? null,
    heard: typeof report.heard === 'string' ? report.heard : '',
  }] : []);
  const targetRuns: TargetRun[] = [];
  let run: TargetRun | undefined;
  rows.forEach((row, i) => {
    const assessment = (safeJsonParse(row.model_calls, {}) as ModelCallsRow).assessment;
    const targetId = assessment?.target_id;
    if (!targetId) { run = undefined; return; }
    if (!run || run.targetId !== targetId) {
      run = { targetId, startTurn: i + 1, endTurn: i + 1, length: 0, correct: 0, cleared: false };
      targetRuns.push(run);
    }
    run.endTurn = i + 1;
    run.length++;
    if (assessment.result === 'correct') run.correct++;
    if (assessment.mastered || (quizIds.includes(targetId) && assessment.result === 'correct')) run.cleared = true;
  });
  return { childUtterances: utterances.length, notAttempts, targetRuns };
}

/** A leading English sentence needs at least four words before the first Chinese character. */
function englishLeadEnd(text: string): number | null {
  const chinese = text.search(/[\u3400-\u9fff]/);
  const end = chinese < 0 ? text.length : chinese;
  return (text.slice(0, end).match(/[a-z]+(?:['’][a-z]+)*/gi)?.length ?? 0) >= 4 ? end : null;
}
function stripEnglishLead(text: string): string {
  const end = englishLeadEnd(text);
  return end === null || end === text.length ? text : text.slice(end);
}
function shownCards(tools: string): string[] {
  return tools.split(',').flatMap((tool) => {
    const id = tool.match(/^show_card\(([^)]+)\)$/)?.[1];
    return id && id !== '?' ? [id] : [];
  });
}
const SELF_NARRATION = /我听到了|我(?:先|来)?听一下|我(?:先|来)?想一?想|我来切换|我(?:先|来帮你|帮你)[^。！？]*然后|我给你[^。！？]*帮助/;

function promptedFragment(cue: string, heard: string, word: string): boolean {
  const fragment = heard.trim().toLowerCase().replace(/[.。!?！？，,]+$/, '');
  if (!/^[a-z]+$/.test(fragment) || !word.startsWith(fragment) || word === fragment) return false;
  // Require the cue to ask for this exact part. A short answer alone can still be a mistake.
  const requested = cue.match(/(?:开头|前半(?:个词|部分)?|第一个音(?:节)?|只(?:要|需要)?(?:说|读|跟读)|听我说|(?:跟我|先)(?:说|读))[^a-z。！？]*([a-z]+)[。！？.!?\s]*$/i);
  return requested?.[1].toLowerCase() === fragment;
}

function buildTurnQuality(responses: ResponseRow[], interactions: ReportData['interactions'], modelCalls: ModelCallsRow[], wordCards: CourseWord[]): TurnQuality {
  const teacher = responses.filter((row) => row.kind !== 'assess' && row.kind !== 'goodbye');
  const spoken = teacher.filter((row) => row.text.trim());
  // A tool follow-up can contain the cue even when the previous saved answer was on another card.
  const cues = spoken.filter(row => row.status === 'completed');
  let cueIndex = 0;
  const praiseMismatchTurns: number[] = [];
  const correctionMismatchTurns: number[] = [];
  interactions.forEach((row, i) => {
    const result = modelCalls[i].assessment?.result;
    if (!result || !['correct', 'close', 'wrong'].includes(result)) return;
    const reply = stripEnglishLead(row.ai).trim();
    const target = modelCalls[i].assessment?.target_id;
    while (cueIndex < cues.length && cues[cueIndex].ts < row.ts) cueIndex++;
    const previous = interactions[i - 1];
    // The reply may finish before the out-of-band assessment saves the interaction.
    const cue = cues[cueIndex - (cues[cueIndex - 1]?.text === row.ai ? 2 : 1)];
    const sameCard = target && target === modelCalls[i - 1]?.assessment?.target_id;
    const prompt = cue && (!previous || cue.ts > previous.ts) ? cue.text : (sameCard ? previous.ai : '');
    const word = wordCards.find(card => card.id === target)?.english ?? target ?? '';
    const fragment = result === 'close' && promptedFragment(prompt, row.user, word);
    if (result !== 'correct' && !fragment && /^(对|很好|太棒)/.test(reply) && !/^对[，,。\s]*你是在(?:试着)?说/.test(reply)) {
      praiseMismatchTurns.push(row.n);
    }
    const correction = reply.replace(/^(?:好|嗯)[，,。\s]*/, '');
    if (result === 'correct' && (/^(差一点|不是|很接近)/.test(correction)
      || (SELF_NARRATION.test(correction) && /[。！？]\s*(差一点|很接近)/.test(correction)))) {
      correctionMismatchTurns.push(row.n);
    }
  });
  let repeatedShowCard = 0;
  let previousCards: string[] = [];
  let hasCardIds = false;
  let missingCardIds = false;
  const firstCues: TurnQuality['firstCues'] = [];
  const seen = new Set<string>();
  let pending: TurnQuality['firstCues'] = [];
  for (const row of teacher) {
    const cards = shownCards(row.tools);
    if (cards.length) hasCardIds = true;
    if (row.tools.split(',').some((tool) => tool === 'show_card' || tool === 'show_card(?)')) missingCardIds = true;
    // Text in a show_card response precedes its tool result, so only earlier cards can use it as their first cue.
    if (row.text.trim()) {
      for (const cue of pending) {
        const word = wordCards.find((card) => card.id === cue.cardId)!;
        cue.modelled = new RegExp(`\\b${escapeRegExp(word.english)}\\b`, 'i').test(row.text);
      }
      pending = [];
    }
    if (cards.length) {
      if (cards.some((id) => previousCards.includes(id))) repeatedShowCard++;
      previousCards = cards;
      for (const cardId of cards) {
        if (seen.has(cardId) || !wordCards.some((word) => word.id === cardId)) continue;
        seen.add(cardId);
        const cue = { cardId, modelled: false };
        firstCues.push(cue); pending.push(cue);
      }
    } else if (row.text.trim() || row.tools) previousCards = [];
  }
  return {
    englishLeading: spoken.filter((row) => englishLeadEnd(row.text) !== null).length,
    englishOnly: spoken.filter((row) => !/[\u3400-\u9fff]/.test(row.text)).length,
    repeatedShowCard: !hasCardIds || missingCardIds ? null : repeatedShowCard,
    praiseMismatch: praiseMismatchTurns.length, praiseMismatchTurns,
    correctionMismatch: correctionMismatchTurns.length, correctionMismatchTurns,
    selfNarration: spoken.filter(row => SELF_NARRATION.test(row.text)).length,
    stoppingTalk: spoken.filter((row) => /先停|待会儿|等会儿|下次我们/.test(row.text) && !row.tools.split(',').some((tool) => /^show_card(?:\(|$)/.test(tool))).length,
    firstCues,
  };
}

function safeJsonParse(s: string, fallback: unknown): unknown {
  try { return JSON.parse(s); } catch { return fallback; }
}

function buildCourseWordCards(course: CourseDefinition | null, targetWords: string[]): CourseWord[] {
  if (course?.wordCards?.length) {
    return course.wordCards.map((card) => ({
      id: card.id,
      english: card.english.toLowerCase(),
      chinese: card.chinese,
    }));
  }
  return targetWords.map((word) => ({ id: word, english: word, chinese: '' }));
}

interface ModelCallsRow {
  assessment?: { source?: string; target_id?: string; result?: string; mastered?: boolean };
  // R6 埋点(2026-07-03):session.ts commitTurn 写入的守卫活动。
  guards?: { rcRejected?: string[]; rcSuppressed?: string[]; speechRewrite?: string };
  llm?: {
    inputTokens?: number;
    outputTokens?: number;
    inputBreakdown?: {
      totalChars?: number;
      systemChars?: number;
      messageChars?: number;
      messageCount?: number;
      buckets?: Array<{
        key?: string;
        label?: string;
        chars?: number;
        estimatedTokens?: number;
      }>;
    };
  };
}

type PromptInputBreakdownRow = NonNullable<NonNullable<ModelCallsRow['llm']>['inputBreakdown']>;

function isPromptInputBreakdownRow(value: unknown): value is PromptInputBreakdownRow {
  return !!value && typeof value === 'object' && Array.isArray((value as PromptInputBreakdownRow).buckets);
}

function summarizePromptInputBreakdown(modelCalls: ModelCallsRow[]): PromptInputBreakdownSummary {
  const breakdowns = modelCalls
    .map((mc) => mc.llm?.inputBreakdown)
    .filter(isPromptInputBreakdownRow);

  if (breakdowns.length === 0) {
    return {
      trackedTurns: 0,
      avgTotalChars: 0,
      avgSystemChars: 0,
      avgMessageChars: 0,
      avgMessageCount: 0,
      largestBucket: null,
      buckets: [],
    };
  }

  const bucketMap = new Map<string, {
    key: string;
    label: string;
    totalChars: number;
    totalEstimatedTokens: number;
  }>();
  let totalChars = 0;
  let systemChars = 0;
  let messageChars = 0;
  let messageCount = 0;

  for (const breakdown of breakdowns) {
    totalChars += Number(breakdown.totalChars ?? 0);
    systemChars += Number(breakdown.systemChars ?? 0);
    messageChars += Number(breakdown.messageChars ?? 0);
    messageCount += Number(breakdown.messageCount ?? 0);

    for (const bucket of breakdown.buckets || []) {
      if (!bucket.key) continue;
      const existing = bucketMap.get(bucket.key) || {
        key: bucket.key,
        label: bucket.label || bucket.key,
        totalChars: 0,
        totalEstimatedTokens: 0,
      };
      existing.totalChars += Number(bucket.chars ?? 0);
      existing.totalEstimatedTokens += Number(bucket.estimatedTokens ?? 0);
      bucketMap.set(bucket.key, existing);
    }
  }

  const totalEstimatedTokens = Array.from(bucketMap.values())
    .reduce((sum, bucket) => sum + bucket.totalEstimatedTokens, 0);
  const buckets = Array.from(bucketMap.values())
    .map((bucket) => ({
      ...bucket,
      avgChars: Math.round(bucket.totalChars / breakdowns.length),
      avgEstimatedTokens: Math.round(bucket.totalEstimatedTokens / breakdowns.length),
      shareOfEstimatedTokens: totalEstimatedTokens > 0
        ? Number((bucket.totalEstimatedTokens / totalEstimatedTokens).toFixed(4))
        : 0,
    }))
    .sort((a, b) => (
      totalEstimatedTokens > 0
        ? b.totalEstimatedTokens - a.totalEstimatedTokens
        : b.totalChars - a.totalChars
    ));

  const top = buckets[0];
  return {
    trackedTurns: breakdowns.length,
    avgTotalChars: Math.round(totalChars / breakdowns.length),
    avgSystemChars: Math.round(systemChars / breakdowns.length),
    avgMessageChars: Math.round(messageChars / breakdowns.length),
    avgMessageCount: Math.round(messageCount / breakdowns.length),
    largestBucket: top ? {
      key: top.key,
      label: top.label,
      by: totalEstimatedTokens > 0 ? 'estimatedTokens' : 'chars',
      value: totalEstimatedTokens > 0 ? top.totalEstimatedTokens : top.totalChars,
    } : null,
    buckets,
  };
}

function readWordPerformance(db: Database, lessonId: string): WordPerformanceRow[] {
  try {
    return db.prepare(
      'SELECT * FROM word_performance WHERE lesson_id = ? ORDER BY id ASC'
    ).all(lessonId) as WordPerformanceRow[];
  } catch (err) {
    if (String(err).includes('no such table: word_performance')) return [];
    throw err;
  }
}

function buildEvalScorecard(args: {
  lesson: LessonRow;
  session: ReportData['session'];
  tokens: ReportData['tokens'];
  anomalies: ReportData['anomalies'];
  interactions: ReportData['interactions'];
  modelCalls: ModelCallsRow[];
  targetWords: string[];
  wordCards: CourseWord[];
  wordPerformanceRows: WordPerformanceRow[];
  diagnostics?: ReturnType<typeof buildRealtimeDiagnostics>;
  turnQuality?: TurnQuality | null;
}): EvalScorecard {
  const sessionHealth = buildSessionHealth(args.lesson, args.session, args.tokens, args.anomalies);
  const costContext = buildCostContext(args.tokens, args.modelCalls, args.anomalies);
  const modelMastered = args.session.mode === 'realtime' ? new Set(args.modelCalls.filter((call) => call.assessment?.source === 'model' && call.assessment.mastered).map((call) => normalizeWord(args.wordCards.find((card) => card.id === call.assessment?.target_id)?.english ?? ''))) : undefined;
  const teachingLoop = buildTeachingLoop(args.targetWords, args.wordCards, args.wordPerformanceRows, args.interactions, modelMastered);
  const agentBehavior = buildAgentBehavior(args.interactions, args.wordCards, teachingLoop.clearRate, args.modelCalls, args.session.mode === 'realtime');
  const nextIterationSignals = buildNextIterationSignals({
    sessionHealth,
    costContext,
    teachingLoop,
    agentBehavior,
    diagnostics: args.diagnostics,
    turnQuality: args.turnQuality,
  });
  return {
    sessionHealth,
    costContext,
    teachingLoop,
    agentBehavior,
    nextIterationSignals,
  };
}

function buildSessionHealth(
  lesson: LessonRow,
  session: ReportData['session'],
  tokens: ReportData['tokens'],
  anomalies: ReportData['anomalies'],
): EvalScorecard['sessionHealth'] {
  const issues: string[] = [];
  const interactionCountMatchesLog = Number(lesson.interaction_count ?? 0) === session.interactionCount;
  if (!session.ended) issues.push('session_not_ended');
  if (!interactionCountMatchesLog) issues.push('interaction_count_mismatch');
  if (anomalies.asrUsageNotTracked) issues.push('asr_usage_not_tracked');
  if (anomalies.ttsUsageNotTracked) issues.push('tts_usage_not_tracked');
  if (anomalies.tokensCorrupted) issues.push('tokens_corrupted');
  const status = anomalies.tokensCorrupted
    ? 'fail'
    : issues.length > 0
      ? 'warn'
      : 'ok';
  return {
    status,
    ended: session.ended,
    // R1: informational only — does not feed `issues`/`status` (asr/tts-not-tracked anomalies
    // already self-correct now that touchLessonLog persists token_usage on every turn; the
    // report author calls this out in prose when a lesson ended via tab-close/crash).
    endedGracefully: Boolean(lesson.ended_gracefully),
    durationSec: session.durationSec,
    interactionCount: session.interactionCount,
    recordedInteractionCount: Number(lesson.interaction_count ?? 0),
    interactionCountMatchesLog,
    llmRequestsPerInteraction: roundRatio(tokens.llm.requests, session.interactionCount),
    providerUsageTracked: {
      realtimeApplicable: session.mode === 'realtime',
      realtime: tokens.realtime?.complete,
      asr: tokens.asr.tracked,
      tts: tokens.tts.tracked,
    },
    tokensCorrupted: anomalies.tokensCorrupted,
    issues,
  };
}

function buildCostContext(
  tokens: ReportData['tokens'],
  modelCalls: ModelCallsRow[],
  anomalies: ReportData['anomalies'],
): EvalScorecard['costContext'] {
  const llmRowsWithUsage = modelCalls.filter((mc) => {
    const llm = mc.llm;
    return !!llm && (Number(llm.inputTokens ?? 0) > 0 || Number(llm.outputTokens ?? 0) > 0);
  }).length;
  const denominator = tokens.llm.requests || llmRowsWithUsage;
  const topBucket = tokens.llm.promptInputBreakdown.buckets[0] ?? null;
  return {
    llmRequests: tokens.llm.requests,
    llmInputTokens: tokens.llm.input,
    llmOutputTokens: tokens.llm.output,
    avgInputPerRound: tokens.llm.avgInputPerRound,
    maxInput: tokens.llm.maxInput,
    highAvgInput: anomalies.highAvgInput,
    promptBreakdownTrackedTurns: tokens.llm.promptInputBreakdown.trackedTurns,
    promptBreakdownCoverageRate: roundRatio(tokens.llm.promptInputBreakdown.trackedTurns, denominator),
    largestPromptBucket: topBucket ? {
      key: topBucket.key,
      label: topBucket.label,
      shareOfEstimatedTokens: topBucket.shareOfEstimatedTokens,
      avgEstimatedTokens: topBucket.avgEstimatedTokens,
    } : null,
  };
}

// cleared 判定:R-C 权威账本优先(rc_cleared 非 NULL 即已追踪);老库/旧数据回退
// LLM 判定账本的 correct>=2 旧语义(2026-07-03 之前唯一的账本,已知会假报 0 过关)。
function scoreWordRow(word: string, row: WordPerformanceRow | undefined) {
  const attempts = Number(row?.attempts ?? 0);
  const correct = Number(row?.correct ?? 0);
  const needsReview = Number(row?.needs_review ?? 0) > 0;
  const rcTracked = row != null && row.rc_cleared !== null && row.rc_cleared !== undefined;
  return {
    word,
    attempts,
    correct,
    needsReview,
    attempted: attempts > 0 || rcTracked,
    cleared: rcTracked ? Number(row?.rc_cleared) === 1 : correct >= 2,
    rcCorrect: rcTracked ? Number(row?.rc_correct ?? 0) : null,
    rcTracked,
  };
}

function buildTeachingLoop(
  targetWords: string[],
  wordCards: CourseWord[],
  wordPerformanceRows: WordPerformanceRow[],
  interactions: ReportData['interactions'],
  modelMastered?: Set<string>,
): EvalScorecard['teachingLoop'] {
  const performanceByWord = new Map(wordPerformanceRows.map((row) => [normalizeWord(row.word), row]));
  const targetSet = new Set(targetWords.map(normalizeWord));
  const words = targetWords.map((word) => ({ ...scoreWordRow(word, performanceByWord.get(normalizeWord(word))), ...(modelMastered ? { cleared: modelMastered.has(normalizeWord(word)) } : {}) }));

  const nonTargetRows = wordPerformanceRows
    .filter((row) => !targetSet.has(normalizeWord(row.word)))
    .map((row) => scoreWordRow(normalizeWord(row.word), row));
  const allWords = [...words, ...nonTargetRows];
  const scoredWords = targetWords.length > 0 ? words : allWords;
  const clearedWords = scoredWords.filter((word) => word.cleared);
  const clearedAttempts = clearedWords.reduce((sum, word) => sum + word.attempts, 0);
  const totalAttempts = allWords.reduce((sum, word) => sum + word.attempts, 0);
  const totalCorrect = allWords.reduce((sum, word) => sum + word.correct, 0);
  const targetDenominator = scoredWords.length;
  const stuckCardRuns = modelMastered ? null : findStuckCardRuns(interactions, wordCards);
  // 数据源只看尝试过的词:未尝试的词两本账都不会有行,不应把 source 拉成 mixed。
  const attemptedForSource = scoredWords.filter((word) => word.attempted);
  const trackedCount = attemptedForSource.filter((word) => word.rcTracked).length;
  const clearRateSource = modelMastered ? 'realtime_model' : attemptedForSource.length === 0 ? 'none'
    : trackedCount === attemptedForSource.length ? 'rc'
      : trackedCount === 0 ? 'legacy_llm_correct' : 'mixed';
  return {
    targetWordCount: targetWords.length,
    attemptedWordCount: scoredWords.filter((word) => word.attempted).length,
    clearedWordCount: clearedWords.length,
    needsReviewWordCount: scoredWords.filter((word) => word.needsReview).length,
    coverageRate: roundRatio(scoredWords.filter((word) => word.attempted).length, targetDenominator),
    clearRate: roundRatio(clearedWords.length, targetDenominator),
    clearRateSource,
    attemptsPerClearedWord: roundRatio(clearedAttempts, clearedWords.length),
    totalAttempts,
    totalCorrect,
    words: allWords,
    stuckCardRuns,
    maxStuckRunLength: stuckCardRuns?.reduce((max, run) => Math.max(max, run.length), 0) ?? null,
  };
}

function buildAgentBehavior(
  interactions: ReportData['interactions'],
  wordCards: CourseWord[],
  clearRate: number,
  modelCalls: ModelCallsRow[],
  realtime = false,
): EvalScorecard['agentBehavior'] {
  // R6:守卫活动聚合(session.ts commitTurn 落的 model_calls.guards)。改写发生在
  // 落库前,存量 ai_response 已是改写后文本,只有这里能看到守卫真实拦了多少次。
  const guardActivity = {
    rcRejectedCount: 0,
    rcSuppressedCount: 0,
    speechRewriteCount: 0,
    speechRewriteByType: {} as Record<string, number>,
  };
  for (const mc of modelCalls) {
    const guards = mc.guards;
    if (!guards) continue;
    guardActivity.rcRejectedCount += Array.isArray(guards.rcRejected) ? guards.rcRejected.length : 0;
    guardActivity.rcSuppressedCount += Array.isArray(guards.rcSuppressed) ? guards.rcSuppressed.length : 0;
    if (guards.speechRewrite) {
      guardActivity.speechRewriteCount += 1;
      guardActivity.speechRewriteByType[guards.speechRewrite] = (guardActivity.speechRewriteByType[guards.speechRewrite] || 0) + 1;
    }
  }
  const wordCardsById = new Map(wordCards.map((card) => [card.id, card]));
  const speechCardMismatches: NonNullable<EvalScorecard['agentBehavior']['speechCardMismatches']> = [];
  const prematureClosingTurns: number[] = [];
  const emptyAiResponseTurns: number[] = [];
  const emptyActionTurns: number[] = [];

  for (const interaction of interactions) {
    const ai = interaction.ai.trim();
    const actions = asActionArray(interaction.actions);
    if (!ai) emptyAiResponseTurns.push(interaction.n);
    if (actions.length === 0) emptyActionTurns.push(interaction.n);
    if (clearRate < 1 && containsClosingPhrase(ai)) prematureClosingTurns.push(interaction.n);

    const shown = getLastWordShowCardId(actions, wordCardsById);
    if (!shown || !ai) continue;
    const shownCard = wordCardsById.get(shown);
    if (!shownCard) continue;
    const mentionsShown = speechMentionsCard(ai, shownCard);
    const mentionedOther = wordCards.find((card) => card.id !== shown && speechMentionsCard(ai, card));
    if (!mentionsShown && mentionedOther) {
      speechCardMismatches.push({
        turn: interaction.n,
        showCardId: shown,
        mentionedOtherCardId: mentionedOther.id,
      });
    }
  }

  const repeatedSpeechRuns = findRepeatedSpeechRuns(interactions);
  return {
    speechCardMismatchCount: realtime ? null : speechCardMismatches.length,
    speechCardMismatches: realtime ? null : speechCardMismatches,
    prematureClosingCount: prematureClosingTurns.length,
    prematureClosingTurns,
    emptyAiResponseTurns,
    emptyActionTurns: realtime ? null : emptyActionTurns,
    guardActivity,
    repeatedSpeechRuns,
    maxRepeatedSpeechRunLength: repeatedSpeechRuns.reduce((max, run) => Math.max(max, run.length), 0),
  };
}

function buildNextIterationSignals(evalParts: {
  sessionHealth: EvalScorecard['sessionHealth'];
  costContext: EvalScorecard['costContext'];
  teachingLoop: EvalScorecard['teachingLoop'];
  agentBehavior: EvalScorecard['agentBehavior'];
  diagnostics?: ReturnType<typeof buildRealtimeDiagnostics>;
  turnQuality?: TurnQuality | null;
}): EvalScorecard['nextIterationSignals'] {
  const { sessionHealth, costContext, teachingLoop, agentBehavior, diagnostics, turnQuality } = evalParts;
  const signals: EvalScorecard['nextIterationSignals'] = [];
  if (sessionHealth.tokensCorrupted) {
    signals.push(signal('token_data_integrity', 'critical', 'token_usage JSON is corrupted', 'tokensCorrupted', true));
  }
  if (sessionHealth.providerUsageTracked.realtimeApplicable ? !sessionHealth.providerUsageTracked.realtime : !sessionHealth.providerUsageTracked.asr || !sessionHealth.providerUsageTracked.tts) {
    signals.push(signal('provider_tracking', 'warn', sessionHealth.providerUsageTracked.realtimeApplicable ? 'Realtime usage is incomplete for this session' : 'ASR or TTS usage is not tracked for this session', 'providerUsageTracked', `${sessionHealth.providerUsageTracked.asr}/${sessionHealth.providerUsageTracked.tts}`));
  }
  if (costContext.highAvgInput) {
    signals.push(signal('prompt_input_slimming', 'warn', 'Average LLM input per round is above the current 1000-token threshold', 'avgInputPerRound', costContext.avgInputPerRound));
  }
  if (costContext.llmRequests > 0 && costContext.promptBreakdownCoverageRate < 1) {
    signals.push(signal('prompt_breakdown_missing', 'info', 'Some LLM turns do not have prompt input breakdown data', 'promptBreakdownCoverageRate', costContext.promptBreakdownCoverageRate));
  }
  if (!diagnostics && teachingLoop.targetWordCount > 0 && teachingLoop.coverageRate < 1) {
    signals.push(signal('coverage_gap', 'warn', 'Not all target words were attempted in this session', 'coverageRate', teachingLoop.coverageRate));
  }
  if (!diagnostics && teachingLoop.targetWordCount > 0 && teachingLoop.clearRate < 0.8) {
    signals.push(signal('clear_rate_low', 'warn', 'Fewer than 80% of target words reached the two-hit cleared threshold', 'clearRate', teachingLoop.clearRate));
  }
  if (teachingLoop.maxStuckRunLength !== null && teachingLoop.maxStuckRunLength >= 3) {
    signals.push(signal('teaching_loop_stuck', 'warn', 'A word card stayed active for at least 3 consecutive turns', 'maxStuckRunLength', teachingLoop.maxStuckRunLength));
  }
  if (!diagnostics && teachingLoop.needsReviewWordCount > 0) {
    signals.push(signal('needs_review', 'info', 'At least one word ended with needs_review data', 'needsReviewWordCount', teachingLoop.needsReviewWordCount));
  }
  if (!diagnostics && teachingLoop.targetWordCount > 0 && teachingLoop.clearRateSource !== 'rc') {
    signals.push(signal('clear_rate_source_legacy', 'info', 'clearRate computed (fully or partly) from the legacy LLM-correct ledger; R-C authoritative state absent for some words', 'clearRateSource', teachingLoop.clearRateSource));
  }
  const guardTotal = agentBehavior.guardActivity.rcRejectedCount + agentBehavior.guardActivity.rcSuppressedCount + agentBehavior.guardActivity.speechRewriteCount;
  if (guardTotal > 0) {
    signals.push(signal('guard_activity', 'info', 'Server guards intervened this session (R-C rejects/suppressions or speech rewrites)', 'guardActivityTotal', guardTotal));
  }
  if (agentBehavior.speechCardMismatchCount !== null && agentBehavior.speechCardMismatchCount > 0) {
    signals.push(signal('speech_card_alignment', 'critical', 'Teacher speech mentioned a different target word than the final show_card', 'speechCardMismatchCount', agentBehavior.speechCardMismatchCount));
  }
  if (agentBehavior.prematureClosingCount > 0) {
    signals.push(signal('premature_closing', 'warn', 'Closing phrases appeared before all target words were cleared', 'prematureClosingCount', agentBehavior.prematureClosingCount));
  }
  if (agentBehavior.emptyAiResponseTurns.length > 0) {
    signals.push(signal('empty_ai_response', 'info', 'Some logged turns have no assistant speech', 'emptyAiResponseTurns', agentBehavior.emptyAiResponseTurns.length));
  }
  if (agentBehavior.maxRepeatedSpeechRunLength >= 3) {
    signals.push(signal('repeated_speech', 'warn', 'Assistant speech repeated exactly for at least 3 consecutive turns', 'maxRepeatedSpeechRunLength', agentBehavior.maxRepeatedSpeechRunLength));
  }
  if (diagnostics) {
    const longest = diagnostics.targetRuns.reduce((max, run) => Math.max(max, run.length), 0);
    if (longest >= 6) signals.push(signal('long_target_run', 'warn', 'At least 6 consecutive saved attempts were assessed against the same target', 'maxTargetRunLength', longest));
    if (diagnostics.notAttempts.length) signals.push(signal('not_attempts', 'info', 'Some assessed child utterances were not attempts at the screen target', 'notAttempts', diagnostics.notAttempts.length));
  }
  if (turnQuality) {
    if (turnQuality.englishLeading > 0) signals.push(signal('english_leading', 'warn', 'Teacher replies have an English lead-in of at least four words', 'englishLeading', turnQuality.englishLeading));
    if (turnQuality.repeatedShowCard !== null && turnQuality.repeatedShowCard > 0) signals.push(signal('repeated_show_card', 'info', 'Consecutive teacher tool responses show the same card', 'repeatedShowCard', turnQuality.repeatedShowCard));
    if (turnQuality.praiseMismatch >= 2) signals.push(signal('praise_mismatch', 'warn', 'Teacher praise disagreed with at least two saved non-correct assessments', 'praiseMismatch', turnQuality.praiseMismatch));
  }
  return signals;
}

function signal(
  key: string,
  severity: 'info' | 'warn' | 'critical',
  reason: string,
  metric: string,
  value: string | number | boolean,
): EvalScorecard['nextIterationSignals'][number] {
  return { key, severity, reason, metric, value };
}

function findStuckCardRuns(
  interactions: ReportData['interactions'],
  wordCards: CourseWord[],
): NonNullable<EvalScorecard['teachingLoop']['stuckCardRuns']> {
  const wordCardsById = new Map(wordCards.map((card) => [card.id, card]));
  const runs: NonNullable<EvalScorecard['teachingLoop']['stuckCardRuns']> = [];
  let currentCardId = '';
  let startTurn = 0;
  let length = 0;

  const flush = (endTurn: number) => {
    if (currentCardId && length >= 3) {
      runs.push({ cardId: currentCardId, startTurn, endTurn, length });
    }
  };

  for (const interaction of interactions) {
    const cardId = getLastWordShowCardId(asActionArray(interaction.actions), wordCardsById);
    if (!cardId) {
      flush(interaction.n - 1);
      currentCardId = '';
      startTurn = 0;
      length = 0;
      continue;
    }
    if (cardId === currentCardId) {
      length += 1;
      continue;
    }
    flush(interaction.n - 1);
    currentCardId = cardId;
    startTurn = interaction.n;
    length = 1;
  }
  flush(interactions[interactions.length - 1]?.n ?? 0);
  return runs;
}

function findRepeatedSpeechRuns(
  interactions: ReportData['interactions'],
): EvalScorecard['agentBehavior']['repeatedSpeechRuns'] {
  const runs: EvalScorecard['agentBehavior']['repeatedSpeechRuns'] = [];
  let current = '';
  let sample = '';
  let startTurn = 0;
  let length = 0;

  const flush = (endTurn: number) => {
    if (current && length >= 2) {
      runs.push({ startTurn, endTurn, length, sample });
    }
  };

  for (const interaction of interactions) {
    const normalized = normalizeSpeech(stripEnglishLead(interaction.ai));
    if (!normalized) {
      flush(interaction.n - 1);
      current = '';
      sample = '';
      startTurn = 0;
      length = 0;
      continue;
    }
    if (normalized === current) {
      length += 1;
      continue;
    }
    flush(interaction.n - 1);
    current = normalized;
    sample = interaction.ai.trim().slice(0, 160);
    startTurn = interaction.n;
    length = 1;
  }
  flush(interactions[interactions.length - 1]?.n ?? 0);
  return runs;
}

function asActionArray(actions: unknown[]): Array<{ tool?: string; params?: { card_id?: string } }> {
  return actions.filter((action): action is { tool?: string; params?: { card_id?: string } } => {
    return !!action && typeof action === 'object';
  });
}

function getLastWordShowCardId(
  actions: Array<{ tool?: string; params?: { card_id?: string } }>,
  wordCardsById: Map<string, CourseWord>,
): string {
  for (let i = actions.length - 1; i >= 0; i--) {
    const action = actions[i];
    const cardId = action.tool === 'show_card' ? action.params?.card_id ?? '' : '';
    if (wordCardsById.has(cardId)) return cardId;
  }
  return '';
}

function containsClosingPhrase(speech: string): boolean {
  return [
    /下次再来|下次可以继续/,
    /先停在这里(?:[。！？.!?]|$)/,
    /下次我们/,
    /今天我们一起/,
    /今天.*学了/,
    /\bsee you next time\b/i,
    /\bthat'?s all\b/i,
  ].some((pattern) => pattern.test(speech));
}

function speechMentionsCard(speech: string, card: CourseWord): boolean {
  const english = card.english.trim();
  const chinese = card.chinese.trim();
  const lower = speech.toLowerCase();
  return Boolean(
    (english && new RegExp(`\\b${escapeRegExp(english)}\\b`, 'i').test(speech))
    || (english && lower.includes(english.toLowerCase()))
    || (chinese && speech.includes(chinese))
  );
}

function normalizeWord(word: string): string {
  return word.trim().toLowerCase();
}

function normalizeSpeech(speech: string): string {
  return speech.trim().replace(/\s+/g, ' ').toLowerCase();
}

function roundRatio(numerator: number, denominator: number): number {
  if (denominator <= 0) return 0;
  return Number((numerator / denominator).toFixed(4));
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

interface ParsedUsage {
  llm: { requests: number; inputTokens: number; outputTokens: number };
  asr: { requests: number };
  tts: { requests: number };
  corrupted: boolean;
}

function parseTokenUsage(raw: string): ParsedUsage {
  const empty: ParsedUsage = {
    llm: { requests: 0, inputTokens: 0, outputTokens: 0 },
    asr: { requests: 0 },
    tts: { requests: 0 },
    corrupted: false,
  };
  try {
    const parsed = JSON.parse(raw) as Record<string, Record<string, number>>;
    return {
      llm: {
        requests: parsed.llm?.requests ?? 0,
        inputTokens: parsed.llm?.inputTokens ?? 0,
        outputTokens: parsed.llm?.outputTokens ?? 0,
      },
      asr: { requests: parsed.asr?.requests ?? 0 },
      tts: { requests: parsed.tts?.requests ?? 0 },
      corrupted: false,
    };
  } catch {
    return { ...empty, corrupted: true };
  }
}

export const defaultCourseLoader: CourseLoader = async (courseId) => {
  const course = getCourseById(courseId);
  if (!course) return null;
  const wordCards = course.cards.filter((card: WordCard) => card.kind === 'word');
  return {
    title: course.title,
    words: wordCards.map((card: WordCard) => card.english),
    wordCards: wordCards.map((card: WordCard) => ({
      id: card.id,
      english: card.english,
      chinese: card.chinese,
    })),
    quizIds: course.phases.reinforcement.quizzes.map((quiz) => quiz.id),
  };
};

async function main(): Promise<void> {
  const sessionId = process.argv[2] ?? null;
  const dbPath = path.resolve(process.cwd(), process.env.DATABASE_PATH || './db/eduagent.db');

  if (!fs.existsSync(dbPath)) {
    process.stderr.write(`DB 不存在:${dbPath}。先跑过 dev server 让其初始化数据库。\n`);
    process.exit(1);
  }

  const Database = (await import('../src/lib/db/sqlite')).default;
  const db = new Database(dbPath, { readonly: true });
  try {
    const data = await buildReport(db, sessionId, defaultCourseLoader);
    process.stdout.write(JSON.stringify(data, null, 2));
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('session not found')) {
      process.stderr.write(`${err.message}\n\n最近 5 节课:\n`);
      const recent = db.prepare(
        'SELECT id, course_id, start_time FROM lesson_logs ORDER BY start_time DESC LIMIT 5'
      ).all() as Array<{ id: string; course_id: string; start_time: string }>;
      recent.forEach((r) => process.stderr.write(`  ${r.id}  ${r.course_id}  ${r.start_time}\n`));
      process.exit(1);
    }
    process.stderr.write(`${err instanceof Error ? err.message : String(err)}\n`);
    process.exit(1);
  } finally {
    db.close();
  }
}

const isMain = process.argv[1]?.endsWith('lesson-report-data.ts');
if (isMain) {
  void main();
}
