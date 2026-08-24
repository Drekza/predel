/**
 * Детектор застоя (спека 4.3). Чистая логика без React и Supabase.
 *
 * Два независимых триггера, любого достаточно:
 *   - тренд e1RM по упражнению не растёт TREND_STALL_SESSIONS сессий подряд;
 *   - дважды подряд не выполнен целевой диапазон повторов на одном весе.
 *
 * Система только предупреждает, решение за пользователем: результат — данные
 * для карточки-инсайта в дневнике, не модальное окно посреди тренировки.
 *
 * e1rm берётся из строк sets (его пишет триггер БД при вставке подхода),
 * здесь он не пересчитывается — источник правды один.
 */

import type { SetLike } from './prefill'

/** Сколько сессий подряд без нового максимума e1RM считаются застоем. */
export const TREND_STALL_SESSIONS = 3
/** Сколько сессий подряд с проваленным диапазоном считаются застоем. */
export const RANGE_FAIL_SESSIONS = 2

/** Силовой подход с посчитанным триггером e1rm. */
export type StagnationSet = SetLike & { e1rm: number | null }

/** Все силовые подходы одного упражнения в одной сессии. */
export type StagnationPoint = {
  sessionId: string
  startedAt: string
  sets: StagnationSet[]
}

export type StagnationInsight =
  | { reason: 'e1rm_trend'; sessions: number }
  | { reason: 'rep_range'; sessions: number; weightKg: number }

/** Максимальный e1rm силовых подходов точки; null, если считать не от чего. */
function maxE1rm(point: StagnationPoint): number | null {
  let best: number | null = null
  for (const set of point.sets) {
    if (set.kind !== 'strength') continue
    if (typeof set.e1rm !== 'number' || !Number.isFinite(set.e1rm) || set.e1rm <= 0) continue
    if (best === null || set.e1rm > best) best = set.e1rm
  }
  return best
}

/** Рабочий (максимальный) вес точки и худшие повторы на нём. */
function topWeight(point: StagnationPoint): { weightKg: number; minReps: number } | null {
  let weightKg: number | null = null
  let minReps: number | null = null
  for (const set of point.sets) {
    if (set.kind !== 'strength') continue
    if (typeof set.weight_kg !== 'number' || typeof set.reps !== 'number') continue
    if (weightKg === null || set.weight_kg > weightKg) {
      weightKg = set.weight_kg
      minReps = set.reps
    } else if (set.weight_kg === weightKg && minReps !== null && set.reps < minReps) {
      minReps = set.reps
    }
  }
  return weightKg === null || minReps === null ? null : { weightKg, minReps }
}

/**
 * Застой по одному упражнению. points — сессии, где оно выполнялось;
 * порядок любой, сортировка по startedAt делается внутри.
 *
 * repMin — низ целевого диапазона из пункта программы; без него второй
 * критерий не проверяется (нечего проваливать).
 */
export function detectStagnation(
  points: readonly StagnationPoint[],
  repMin: number | null = null,
): StagnationInsight | null {
  const ordered = [...points].sort(
    (a, b) => Date.parse(a.startedAt) - Date.parse(b.startedAt),
  )

  // --- Тренд e1RM: последние N сессий не дали нового максимума. ---
  // Нужна хотя бы одна сессия ДО окна: «не растёт» — это «не побил прежний
  // рекорд», а у первых тренировок рекорда ещё нет, там любой результат новый.
  const trend = ordered
    .map((point) => maxE1rm(point))
    .filter((value): value is number => value !== null)
  if (trend.length >= TREND_STALL_SESSIONS + 1) {
    const window = trend.slice(-TREND_STALL_SESSIONS)
    const bestBefore = Math.max(...trend.slice(0, -TREND_STALL_SESSIONS))
    if (window.every((value) => value <= bestBefore)) {
      return { reason: 'e1rm_trend', sessions: TREND_STALL_SESSIONS }
    }
  }

  // --- Диапазон повторов: дважды подряд провален на одном и том же весе. ---
  if (repMin !== null && ordered.length >= RANGE_FAIL_SESSIONS) {
    const recent = ordered
      .slice(-RANGE_FAIL_SESSIONS)
      .map((point) => topWeight(point))
    const first = recent[0]
    if (
      first &&
      recent.every(
        (top) => top !== null && top.weightKg === first.weightKg && top.minReps < repMin,
      )
    ) {
      return { reason: 'rep_range', sessions: RANGE_FAIL_SESSIONS, weightKg: first.weightKg }
    }
  }

  return null
}

/** Текст причины для карточки-инсайта. */
export function stagnationLine(insight: StagnationInsight): string {
  switch (insight.reason) {
    case 'e1rm_trend':
      return `сила не растёт ${insight.sessions} тренировки подряд`
    case 'rep_range':
      return 'диапазон повторов дважды не закрыт на одном весе'
  }
}
