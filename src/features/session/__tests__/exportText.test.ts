import { describe, expect, it } from 'vitest'

import type { PendingWorkoutSet, Session, SessionTotals } from '@/types/domain'

import { buildSessionText, sessionExportFilename, type SessionExportInput } from '../exportText'
import type { ExerciseBreakdown } from '../prefill'

// --- Фабрики ---------------------------------------------------------------

function set(over: Partial<PendingWorkoutSet> = {}): PendingWorkoutSet {
  return {
    id: 'srv-1',
    session_id: 'S1',
    exercise_id: 'E1',
    program_item_id: null,
    order_index: 0,
    kind: 'strength',
    weight_kg: 80,
    reps: 8,
    rir: 2,
    duration_sec: null,
    distance_m: null,
    e1rm: null,
    e1rm_ref: null,
    ri: null,
    score: null,
    client_id: 'c1',
    logged_at: '2026-08-15T15:31:00.000Z',
    ...over,
  }
}

function totals(over: Partial<SessionTotals> = {}): SessionTotals {
  return {
    setCount: 2,
    volumeKg: 1300,
    exerciseCount: 1,
    durationMs: 72 * 60_000,
    cardioSec: 0,
    cardioDistanceM: 0,
    ...over,
  }
}

function session(over: Partial<Session> = {}): SessionExportInput['session'] {
  return {
    started_at: '2026-08-15T15:30:00.000Z',
    finished_at: '2026-08-15T16:42:00.000Z',
    state: 'finished',
    note: null,
    ...over,
  }
}

function strengthRow(over: Partial<ExerciseBreakdown> = {}): ExerciseBreakdown {
  return {
    exerciseId: 'E1',
    name: 'Жим лёжа',
    kind: 'strength',
    setCount: 2,
    volumeKg: 1300,
    cardioSec: 0,
    cardioDistanceM: 0,
    sets: [set(), set({ client_id: 'c2', weight_kg: 82.5 })],
    ...over,
  }
}

function build(over: Partial<SessionExportInput> = {}): string {
  return buildSessionText({
    session: session(),
    dayName: 'Грудь и трицепс',
    totals: totals(),
    breakdown: [strengthRow()],
    ...over,
  })
}

// --- Тесты -----------------------------------------------------------------

describe('buildSessionText', () => {
  it('шапка: марка, дата с годом и название дня', () => {
    const lines = build().split('\n')
    expect(lines[0]).toContain('ПРЕДЕЛ')
    expect(lines[0]).toContain('августа 2026')
    expect(lines[1]).toBe('Грудь и трицепс')
  })

  it('тренировка без программы подписана свободной', () => {
    expect(build({ dayName: null })).toContain('Свободная тренировка')
  })

  it('общие показания повторяют экран итогов', () => {
    const text = build()
    expect(text).toContain('время: 1 ч 12 мин')
    expect(text).toContain('подходы: 2')
    expect(text).toContain('тоннаж: 1 300 кг')
  })

  it('подходы пронумерованы внутри упражнения', () => {
    const text = build()
    expect(text).toContain('Жим лёжа — 2 подхода · 1 300 кг')
    expect(text).toContain('  1. 80 кг × 8 · RIR 2')
    expect(text).toContain('  2. 82,5 кг × 8 · RIR 2')
  })

  it('кардио идёт отдельной строкой и только когда оно есть', () => {
    expect(build()).not.toContain('кардио:')
    const withCardio = build({ totals: totals({ cardioSec: 720, cardioDistanceM: 2100 }) })
    expect(withCardio).toContain('кардио: 12:00 · 2,1 км')
  })

  it('кардио-упражнение печатается временем и дистанцией, без тоннажа', () => {
    const text = build({
      breakdown: [
        strengthRow({
          exerciseId: 'E2',
          name: 'Беговая дорожка',
          kind: 'cardio',
          setCount: 0,
          volumeKg: 0,
          cardioSec: 720,
          cardioDistanceM: 2100,
          sets: [
            set({
              exercise_id: 'E2',
              kind: 'cardio',
              weight_kg: null,
              reps: null,
              rir: null,
              duration_sec: 720,
              distance_m: 2100,
            }),
          ],
        }),
      ],
    })
    expect(text).toContain('Беговая дорожка — 12:00 · 2,1 км')
    expect(text).toContain('  1. 12:00 · 2,1 км')
    expect(text).not.toContain('Беговая дорожка — 0 подходов')
  })

  it('прерванная тренировка помечена', () => {
    expect(build({ session: session({ state: 'abandoned' }) })).toContain('тренировка прервана')
    expect(build()).not.toContain('тренировка прервана')
  })

  it('заметка попадает в конец, пустая — нет', () => {
    expect(build({ session: session({ note: 'Спина зажата' }) })).toContain(
      'заметка: Спина зажата',
    )
    expect(build({ session: session({ note: '   ' }) })).not.toContain('заметка:')
  })

  it('пустая тренировка не притворяется полной', () => {
    const text = build({ breakdown: [], totals: totals({ setCount: 0, volumeKg: 0 }) })
    expect(text).toContain('Ни одного подхода не записано.')
    expect(text).toContain('подходы: 0')
  })

  it('неразрывных пробелов в тексте не остаётся', () => {
    const text = build({ totals: totals({ volumeKg: 12_500 }) })
    expect(text).toContain('тоннаж: 12 500 кг')
    expect(/[\u00a0\u202f]/.test(text)).toBe(false)
  })
})

describe('sessionExportFilename', () => {
  it('имя файла содержит дату и время начала', () => {
    const name = sessionExportFilename('2026-08-15T15:30:00.000Z')
    expect(name).toMatch(/^predel-2026-08-\d{2}-\d{4}\.txt$/)
  })

  it('без даты — запасное имя', () => {
    expect(sessionExportFilename(null)).toBe('predel-workout.txt')
    expect(sessionExportFilename('не дата')).toBe('predel-workout.txt')
  })
})
