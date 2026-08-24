import { describe, expect, it } from 'vitest'

import {
  RANGE_FAIL_SESSIONS,
  TREND_STALL_SESSIONS,
  detectStagnation,
  stagnationLine,
  type StagnationPoint,
  type StagnationSet,
} from '../stagnation'

// --- Фабрики ---------------------------------------------------------------

function set(weightKg: number, reps: number, e1rm?: number): StagnationSet {
  return {
    kind: 'strength',
    weight_kg: weightKg,
    reps,
    rir: 2,
    duration_sec: null,
    distance_m: null,
    // По умолчанию — формула Эпли, как в триггере БД.
    e1rm: e1rm ?? Math.round(weightKg * (1 + reps / 30) * 1000) / 1000,
  }
}

let counter = 0
function point(daysAgo: number, sets: StagnationSet[]): StagnationPoint {
  counter += 1
  return {
    sessionId: `S${counter}`,
    startedAt: new Date(Date.UTC(2026, 7, 24) - daysAgo * 86_400_000).toISOString(),
    sets,
  }
}

// --- Тренд e1RM ------------------------------------------------------------

describe('detectStagnation: тренд e1RM', () => {
  it(`ловит ${TREND_STALL_SESSIONS} сессии подряд без нового максимума`, () => {
    const points = [
      point(21, [set(100, 8)]), // рекорд: e1rm 126.667
      point(14, [set(100, 7)]),
      point(7, [set(100, 8)]), // повторение рекорда — не рост
      point(0, [set(100, 6)]),
    ]
    expect(detectStagnation(points)).toEqual({
      reason: 'e1rm_trend',
      sessions: TREND_STALL_SESSIONS,
    })
  })

  it('новый максимум в окне сбрасывает застой', () => {
    const points = [
      point(21, [set(100, 8)]),
      point(14, [set(100, 7)]),
      point(7, [set(100, 9)]), // новый рекорд
      point(0, [set(100, 6)]),
    ]
    expect(detectStagnation(points)).toBeNull()
  })

  it('меньше четырёх сессий — молчит: сравнивать не с чем', () => {
    const points = [point(14, [set(100, 8)]), point(7, [set(100, 8)]), point(0, [set(100, 8)])]
    expect(detectStagnation(points)).toBeNull()
  })

  it('порядок точек не важен — сортирует по дате сам', () => {
    const points = [
      point(0, [set(100, 6)]),
      point(21, [set(100, 8)]),
      point(7, [set(100, 8)]),
      point(14, [set(100, 7)]),
    ]
    expect(detectStagnation(points)?.reason).toBe('e1rm_trend')
  })

  it('сессии без e1rm (старые строки до триггера) выпадают из тренда', () => {
    const points = [
      point(21, [set(100, 8, undefined), { ...set(100, 8), e1rm: null }]),
      point(14, [{ ...set(100, 9), e1rm: null }]), // не считается
      point(7, [set(100, 7)]),
      point(0, [set(100, 6)]),
    ]
    // Валидных точек всего три — на тренд не хватает.
    expect(detectStagnation(points)).toBeNull()
  })
})

// --- Провал диапазона ------------------------------------------------------

describe('detectStagnation: диапазон повторов', () => {
  it(`ловит ${RANGE_FAIL_SESSIONS} провала подряд на одном весе`, () => {
    const points = [
      point(7, [set(80, 7), set(80, 6)]), // низ диапазона 8 не взят
      point(0, [set(80, 7), set(80, 7)]),
    ]
    expect(detectStagnation(points, 8)).toEqual({
      reason: 'rep_range',
      sessions: RANGE_FAIL_SESSIONS,
      weightKg: 80,
    })
  })

  it('один провал — ещё не застой', () => {
    const points = [
      point(7, [set(80, 8), set(80, 8)]),
      point(0, [set(80, 7), set(80, 7)]),
    ]
    expect(detectStagnation(points, 8)).toBeNull()
  })

  it('провалы на разных весах не складываются', () => {
    const points = [
      point(7, [set(82.5, 7)]),
      point(0, [set(80, 7)]),
    ]
    expect(detectStagnation(points, 8)).toBeNull()
  })

  it('без целевого низа диапазона критерий не проверяется', () => {
    const points = [point(7, [set(80, 7)]), point(0, [set(80, 7)])]
    expect(detectStagnation(points, null)).toBeNull()
  })

  it('провал считается по худшему подходу на рабочем весе, разминка не мешает', () => {
    const points = [
      point(7, [set(40, 12), set(80, 7)]),
      point(0, [set(40, 12), set(80, 6)]),
    ]
    expect(detectStagnation(points, 8)?.reason).toBe('rep_range')
  })
})

// --- Тексты ----------------------------------------------------------------

describe('stagnationLine', () => {
  it('печатает причину по-русски', () => {
    expect(stagnationLine({ reason: 'e1rm_trend', sessions: 3 })).toContain('3')
    expect(stagnationLine({ reason: 'rep_range', sessions: 2, weightKg: 80 })).toContain(
      'диапазон',
    )
  })
})
