/**
 * Движок прогрессии нагрузок: двойная прогрессия, гейтированная по RIR
 * (спека 4.1). Чистая логика без React и Supabase — как prefill.ts.
 *
 * Объективное правило ведёт (диапазон повторов), RIR служит гейтом,
 * тренд e1RM работает аудитором (он живёт отдельно, в stagnation.ts).
 *
 * Вердикт считается по подходам на РАБОЧЕМ весе — самом тяжёлом в сессии.
 * Разминочные подходы легче рабочего в решение не попадают, ровно как они
 * не дают очков из-за отсечки RI. Известное ограничение: тяжёлый сингл
 * поверх рабочих подходов утянет «рабочий вес» на себя — с этим живём,
 * пока такой стиль не появится в реальных данных.
 *
 * Все четыре исхода — из спеки, дословно:
 *   все подходы дошли до верха диапазона И медианный RIR ≥ цели
 *       → +вес, сброс к низу диапазона                        (increase)
 *   верх диапазона достигнут, но медианный RIR < цели
 *       → держим вес: дошёл на морально-волевых, закрепись    (hold)
 *   повторы выросли, но не до верха диапазона
 *       → тот же вес, цель +1 повтор                          (add_rep)
 *   повторы упали И RIR упал
 *       → флаг накопленной усталости                          (fatigue)
 *
 * «Выросли»/«упали» — против прошлой сессии этого упражнения НА ТОМ ЖЕ весе:
 * сравнивать повторы на разных весах бессмысленно. Кардио движок не касается
 * вовсе (осознанное решение фазы 1).
 */

import { DEFAULT_WEIGHT_STEP_KG } from '@/lib/constants'
import { formatRepsWord, formatWeight } from '@/lib/format'

import { DEFAULT_RIR, type SetLike } from './prefill'

/** Цели пункта программы + шаг веса упражнения. */
export type ProgressionGoal = {
  targetSets: number
  repMin: number | null
  repMax: number | null
  targetRir: number | null
  /** exercises.weight_step_kg: 2.5 низ, 1.25 верх/изоляция, 2 стек. */
  weightStepKg: number | null
}

export type ProgressionVerdict =
  | { kind: 'increase'; weightKg: number; nextWeightKg: number; resetReps: number }
  | { kind: 'hold'; weightKg: number }
  | { kind: 'add_rep'; weightKg: number; targetReps: number }
  | { kind: 'fatigue'; weightKg: number }

type WorkSet = { weightKg: number; reps: number; rir: number }

/** Подходы на рабочем (максимальном) весе, в порядке логирования. */
function workingSets(sets: readonly SetLike[]): WorkSet[] {
  const strength: WorkSet[] = []
  for (const set of sets) {
    if (set.kind !== 'strength') continue
    if (
      typeof set.weight_kg !== 'number' ||
      typeof set.reps !== 'number' ||
      typeof set.rir !== 'number'
    ) {
      continue
    }
    strength.push({ weightKg: set.weight_kg, reps: set.reps, rir: set.rir })
  }
  if (strength.length === 0) return []
  const top = Math.max(...strength.map((set) => set.weightKg))
  return strength.filter((set) => set.weightKg === top)
}

/**
 * Нижняя медиана: средний элемент, при чётном количестве — меньший из двух.
 * Гейт «медианный RIR ≥ цели» с ней строже, чем со средним двух серединных, —
 * сомнение трактуется против прибавки веса, а не за неё.
 */
function lowerMedian(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  // Вызывается только с непустым списком; ?? — для проверки индексации TS.
  return sorted[Math.floor((sorted.length - 1) / 2)] ?? 0
}

function totalReps(sets: readonly WorkSet[]): number {
  return sets.reduce((sum, set) => sum + set.reps, 0)
}

/** Вес + шаг без ошибок плавающей точки (82.5 + 1.25, а не 83.74999...). */
function addStep(weightKg: number, stepKg: number | null): number {
  const step = stepKg !== null && stepKg > 0 ? stepKg : DEFAULT_WEIGHT_STEP_KG
  return Math.round((weightKg + step) * 100) / 100
}

/**
 * Вердикт по упражнению после тренировки.
 *
 * null — вердикта нет: упражнение без диапазона повторов (не по плану или
 * цели не заданы), ни одного силового подхода, план подходов не отработан,
 * либо рабочий вес не совпал с прошлой сессией и сравнивать не с чем.
 * Молчание здесь честнее натянутой рекомендации.
 */
export function progressionVerdict(
  goal: ProgressionGoal,
  currentSets: readonly SetLike[],
  previousSets: readonly SetLike[] | null = null,
): ProgressionVerdict | null {
  if (goal.repMax === null) return null

  const current = workingSets(currentSets)
  const first = current[0]
  if (!first) return null

  const weightKg = first.weightKg
  const targetRir = goal.targetRir ?? DEFAULT_RIR
  // «Все подходы дошли до верха» — про отработанный план: один удачный подход
  // из трёх запланированных ещё не повод прибавлять вес.
  const planDone = goal.targetSets <= 0 || current.length >= goal.targetSets
  const allAtTop = current.every((set) => set.reps >= (goal.repMax as number))

  if (planDone && allAtTop) {
    if (lowerMedian(current.map((set) => set.rir)) >= targetRir) {
      return {
        kind: 'increase',
        weightKg,
        nextWeightKg: addStep(weightKg, goal.weightStepKg),
        resetReps: goal.repMin ?? goal.repMax,
      }
    }
    return { kind: 'hold', weightKg }
  }

  const previous = previousSets ? workingSets(previousSets) : []
  const previousFirst = previous[0]
  if (!previousFirst || previousFirst.weightKg !== weightKg) return null

  const currentReps = totalReps(current)
  const previousReps = totalReps(previous)

  if (currentReps > previousReps) {
    return {
      kind: 'add_rep',
      weightKg,
      targetReps: Math.min(
        Math.min(...current.map((set) => set.reps)) + 1,
        goal.repMax,
      ),
    }
  }

  if (
    currentReps < previousReps &&
    lowerMedian(current.map((set) => set.rir)) < lowerMedian(previous.map((set) => set.rir))
  ) {
    return { kind: 'fatigue', weightKg }
  }

  return null
}

/** Текст вердикта для карточки в итогах. Решение всегда за пользователем. */
export function progressionLine(verdict: ProgressionVerdict): string {
  switch (verdict.kind) {
    case 'increase':
      return `Вес взят. В следующий раз ${formatWeight(verdict.nextWeightKg)}, снова от ${formatRepsWord(verdict.resetReps)}`
    case 'hold':
      return `Верх диапазона взят на морально-волевых — закрепись на ${formatWeight(verdict.weightKg)}`
    case 'add_rep':
      return `Тот же вес, цель — ${formatRepsWord(verdict.targetReps)} в подходе`
    case 'fatigue':
      return 'Повторы и запас просели — похоже на накопленную усталость'
  }
}
