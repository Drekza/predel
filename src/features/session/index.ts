/**
 * Публичная поверхность фичи «Сессия».
 * Роутер подключает страницы отсюда и больше ничего о фиче не знает.
 */

export { HomePage } from './HomePage'
export { SessionPage } from './SessionPage'
export { SessionSummaryPage } from './SessionSummaryPage'
export { HistoryPage } from './HistoryPage'

// Составные части экрана — на случай, если понадобятся соседним фичам.
export { ExerciseBlock } from './ExerciseBlock'
export { SessionExportSheet } from './SessionExportSheet'
export { SetRow } from './SetRow'
export { SetInputBar } from './SetInputBar'
export { RestTimer } from './RestTimer'

export {
  useActiveProgram,
  useActiveSession,
  useStartSession,
  useSession,
  useSessionSets,
  useSessionBoard,
  useExerciseHistory,
  usePreviousExerciseSets,
  useStagnationInsights,
  useLogSet,
  useUpdateSet,
  useDeleteSet,
  useFinishSession,
  useAbandonSession,
  useSessionsHistory,
} from './api'

export type {
  ActiveProgramView,
  ProgramDayCard,
  SessionBoard,
  SessionPlan,
  HistoryRow,
  HistoryPage as HistoryPageData,
  LogSetVars,
  UpdateSetVars,
  DeleteSetVars,
  FinishSessionVars,
  StagnationCard,
} from './api'

// Движок прогрессии и детектор застоя (фаза 2, спека 4.1 и 4.3).
export { progressionVerdict, progressionLine } from './progression'
export type { ProgressionGoal, ProgressionVerdict } from './progression'
export {
  detectStagnation,
  stagnationLine,
  TREND_STALL_SESSIONS,
  RANGE_FAIL_SESSIONS,
} from './stagnation'
export type { StagnationInsight, StagnationPoint, StagnationSet } from './stagnation'

export {
  nextStrengthDraft,
  nextCardioDraft,
  nextSetDraft,
  draftForExercise,
  isSubmittable,
  normalize,
  targetLine,
  mergeQueuedSets,
  computeSessionTotals,
  computeProgress,
  computeBreakdown,
  DEFAULT_REPS,
  DEFAULT_RIR,
  DEFAULT_CARDIO_SEC,
} from './prefill'

export type { PrefillInput, SessionProgress, ExerciseBreakdown, SetLike } from './prefill'

export {
  addExtraExercise,
  removeExtraExercise,
  clearSessionExtras,
  getExtraExerciseIds,
  useSessionExtras,
} from './extras'

export { buildSessionText, sessionExportFilename } from './exportText'
export type { SessionExportInput } from './exportText'

export { HistoryExportSheet } from './HistoryExportSheet'
export {
  buildHistoryTableText,
  buildHistoryCsv,
  buildHistorySetsTableText,
  buildHistorySetsCsv,
  historyExportFilename,
  formatPeriod,
} from './historyExport'
export type { HistoryExportInput, HistoryFullExportInput } from './historyExport'
export { useHistoryExport } from './api'
export type { HistoryExportRange, HistoryExportRow, HistoryExportSet } from './api'
