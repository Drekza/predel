import { describe, expect, it } from 'vitest'

import { DEFAULT_WEIGHT_STEP_KG } from '@/lib/constants'

import type { SetLike } from '../prefill'
import {
  progressionLine,
  progressionVerdict,
  type ProgressionGoal,
} from '../progression'

// --- Фабрики ---------------------------------------------------------------

function set(weightKg: number, reps: number, rir: number): SetLike {
  return {
    kind: 'strength',
    weight_kg: weightKg,
    reps,
    rir,
    duration_sec: null,
    distance_m: null,
  }
}

function cardio(): SetLike {
  return {
    kind: 'cardio',
    weight_kg: null,
    reps: null,
    rir: null,
    duration_sec: 600,
    distance_m: null,
  }
}

function goal(over: Partial<ProgressionGoal> = {}): ProgressionGoal {
  // 3 × 8–12 при RIR 2 — пример прямо из спеки 4.1.
  return {
    targetSets: 3,
    repMin: 8,
    repMax: 12,
    targetRir: 2,
    weightStepKg: 2.5,
    ...over,
  }
}

// --- Четыре исхода из спеки ------------------------------------------------

describe('progressionVerdict: исходы двойной прогрессии', () => {
  it('все подходы у верха диапазона и медианный RIR >= цели -> +вес, сброс к низу', () => {
    const verdict = progressionVerdict(goal(), [set(60, 12, 2), set(60, 12, 3), set(60, 12, 2)])
    expect(verdict).toEqual({
      kind: 'increase',
      weightKg: 60,
      nextWeightKg: 62.5,
      resetReps: 8,
    })
  })

  it('верх взят, но медианный RIR ниже цели -> держим вес', () => {
    const verdict = progressionVerdict(goal(), [set(60, 12, 1), set(60, 12, 0), set(60, 12, 2)])
    expect(verdict).toEqual({ kind: 'hold', weightKg: 60 })
  })

  it('повторы выросли против прошлого раза, но не до верха -> цель +1 повтор', () => {
    const current = [set(60, 10, 2), set(60, 9, 2), set(60, 9, 1)]
    const previous = [set(60, 9, 2), set(60, 9, 2), set(60, 8, 1)]
    expect(progressionVerdict(goal(), current, previous)).toEqual({
      kind: 'add_rep',
      weightKg: 60,
      targetReps: 10,
    })
  })

  it('повторы упали И RIR упал -> флаг усталости', () => {
    const current = [set(60, 8, 1), set(60, 7, 0), set(60, 7, 1)]
    const previous = [set(60, 10, 2), set(60, 9, 2), set(60, 9, 2)]
    expect(progressionVerdict(goal(), current, previous)).toEqual({
      kind: 'fatigue',
      weightKg: 60,
    })
  })

  it('повторы упали, но запас прежний -> вердикта нет (день не задался, не тренд)', () => {
    const current = [set(60, 9, 2), set(60, 8, 2)]
    const previous = [set(60, 10, 2), set(60, 10, 2)]
    expect(progressionVerdict(goal({ targetSets: 2 }), current, previous)).toBeNull()
  })
})

// --- Гейты и граничные случаи ----------------------------------------------

describe('progressionVerdict: гейты', () => {
  it('без целевого диапазона вердикта нет (упражнение вне плана)', () => {
    expect(progressionVerdict(goal({ repMin: null, repMax: null }), [set(60, 12, 2)])).toBeNull()
  })

  it('без единого силового подхода вердикта нет', () => {
    expect(progressionVerdict(goal(), [])).toBeNull()
    expect(progressionVerdict(goal(), [cardio()])).toBeNull()
  })

  it('план не отработан: один подход из трёх у верха — прибавки нет', () => {
    expect(progressionVerdict(goal(), [set(60, 12, 2)])).toBeNull()
  })

  it('рабочий вес не совпал с прошлой сессией — сравнивать нечего', () => {
    const current = [set(62.5, 8, 2), set(62.5, 8, 2), set(62.5, 8, 2)]
    const previous = [set(60, 12, 2), set(60, 12, 2), set(60, 12, 2)]
    expect(progressionVerdict(goal(), current, previous)).toBeNull()
  })

  it('разминка легче рабочего веса не мешает вердикту', () => {
    const verdict = progressionVerdict(goal(), [
      set(20, 10, 5), // разминка
      set(60, 12, 2),
      set(60, 12, 2),
      set(60, 12, 2),
    ])
    expect(verdict?.kind).toBe('increase')
  })

  it('медиана нижняя: из RIR [1, 2] берётся 1 — прибавки нет, держим вес', () => {
    const verdict = progressionVerdict(goal({ targetSets: 2 }), [set(60, 12, 1), set(60, 12, 2)])
    expect(verdict).toEqual({ kind: 'hold', weightKg: 60 })
  })

  it('цель RIR не задана — берётся запас по умолчанию (2)', () => {
    const sets = [set(60, 12, 2), set(60, 12, 2), set(60, 12, 2)]
    expect(progressionVerdict(goal({ targetRir: null }), sets)?.kind).toBe('increase')
    const hard = [set(60, 12, 1), set(60, 12, 1), set(60, 12, 1)]
    expect(progressionVerdict(goal({ targetRir: null }), hard)?.kind).toBe('hold')
  })

  it('шаг веса без ошибок плавающей точки и с дефолтом при null', () => {
    const sets = [set(82.5, 12, 2), set(82.5, 12, 2), set(82.5, 12, 2)]
    const fine = progressionVerdict(goal({ weightStepKg: 1.25 }), sets)
    expect(fine).toMatchObject({ kind: 'increase', nextWeightKg: 83.75 })
    const fallback = progressionVerdict(goal({ weightStepKg: null }), sets)
    expect(fallback).toMatchObject({ kind: 'increase', nextWeightKg: 82.5 + DEFAULT_WEIGHT_STEP_KG })
  })

  it('цель +1 повтор не выходит за верх диапазона', () => {
    const current = [set(60, 12, 2), set(60, 11, 2), set(60, 11, 2)]
    const previous = [set(60, 11, 2), set(60, 11, 2), set(60, 10, 2)]
    const verdict = progressionVerdict(goal(), current, previous)
    expect(verdict).toEqual({ kind: 'add_rep', weightKg: 60, targetReps: 12 })
  })
})

// --- Тексты ----------------------------------------------------------------

describe('progressionLine', () => {
  it('печатает вес и повторы по-русски', () => {
    expect(
      progressionLine({ kind: 'increase', weightKg: 60, nextWeightKg: 62.5, resetReps: 8 }),
    ).toBe('Вес взят. В следующий раз 62,5 кг, снова от 8 повторов')
    expect(progressionLine({ kind: 'hold', weightKg: 60 })).toContain('60 кг')
    expect(progressionLine({ kind: 'add_rep', weightKg: 60, targetReps: 10 })).toContain(
      '10 повторов',
    )
    expect(progressionLine({ kind: 'fatigue', weightKg: 60 })).toContain('усталость')
  })
})
