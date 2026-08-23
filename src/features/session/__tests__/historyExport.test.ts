import { describe, expect, it } from 'vitest'

import type { HistoryExportRow, HistoryExportSet, HistoryRow } from '../api'
import {
  buildHistoryCsv,
  buildHistorySetsCsv,
  buildHistorySetsTableText,
  buildHistoryTableText,
  formatPeriod,
  historyExportFilename,
} from '../historyExport'

// Неразрывные пробелы, которых в экспорте быть не должно.
// Коды вместо литералов: сырые U+00A0/U+202F в исходнике ловит eslint.
const NBSP = String.fromCharCode(0x00a0)
const NNBSP = String.fromCharCode(0x202f)

// --- Фабрики ---------------------------------------------------------------

function row(over: {
  startedAt?: string
  state?: 'finished' | 'abandoned'
  dayName?: string | null
  note?: string | null
  totals?: Partial<HistoryRow['totals']>
} = {}): HistoryRow {
  return {
    session: {
      id: 'S1',
      profile_id: 'P1',
      program_day_id: null,
      state: over.state ?? 'finished',
      started_at: over.startedAt ?? '2026-08-15T15:30:00.000Z',
      finished_at: '2026-08-15T16:42:00.000Z',
      note: over.note ?? null,
      created_at: '2026-08-15T15:30:00.000Z',
    } as HistoryRow['session'],
    dayName: over.dayName === undefined ? 'Грудь и трицепс' : over.dayName,
    totals: {
      setCount: 14,
      volumeKg: 4120,
      exerciseCount: 5,
      durationMs: 72 * 60_000,
      cardioSec: 0,
      cardioDistanceM: 0,
      ...over.totals,
    },
  }
}

function exportSet(over: Partial<HistoryExportSet> = {}): HistoryExportSet {
  return {
    exercise_id: 'E1',
    exerciseName: 'Жим лёжа',
    kind: 'strength',
    weight_kg: 80,
    reps: 8,
    rir: 2,
    duration_sec: null,
    distance_m: null,
    logged_at: '2026-08-15T15:31:00.000Z',
    ...over,
  }
}

function fullRow(
  over: Parameters<typeof row>[0] & { sets?: HistoryExportSet[] } = {},
): HistoryExportRow {
  const { sets, ...rest } = over
  return { ...row(rest), sets: sets ?? [exportSet(), exportSet({ weight_kg: 82.5 })] }
}

// --- Текстовая таблица -----------------------------------------------------

describe('buildHistoryTableText', () => {
  it('строит шапку, строки и итоги', () => {
    const text = buildHistoryTableText({
      rows: [
        row(),
        row({ dayName: null, totals: { setCount: 6, volumeKg: 880 } }),
      ],
      fromKey: '2026-07-01',
      toKey: '2026-08-24',
    })

    expect(text).toContain('ПРЕДЕЛ · история тренировок')
    expect(text).toContain('период: 01.07.2026 — 24.08.2026')
    expect(text).toContain('Дата')
    expect(text).toContain('Тоннаж')
    expect(text).toContain('Грудь и трицепс')
    expect(text).toContain('Свободная тренировка')
    expect(text).toContain('итого: 2 тренировки · 20 подх. · 5 000 кг')
    // Неразрывных пробелов в экспорте нет.
    expect(text.includes(NBSP)).toBe(false)
    expect(text.includes(NNBSP)).toBe(false)
  })

  it('колонки выровнены: строки таблицы одинаково начинаются', () => {
    const text = buildHistoryTableText({
      rows: [row(), row({ dayName: 'Спина' })],
      fromKey: null,
      toKey: null,
    })
    const lines = text.split('\n')
    const header = lines.find((line) => line.startsWith('Дата'))
    const divider = lines.find((line) => /^-+\s/.test(line))
    expect(header).toBeDefined()
    expect(divider).toBeDefined()
    // Колонка «Тренировка» начинается в одной и той же позиции во всех строках.
    const start = header!.indexOf('Тренировка')
    expect(lines.find((line) => line.includes('Грудь и трицепс'))!.indexOf('Грудь')).toBe(start)
    expect(lines.find((line) => line.includes('Спина'))!.indexOf('Спина')).toBe(start)
  })

  it('прерванная тренировка помечена', () => {
    const text = buildHistoryTableText({
      rows: [row({ state: 'abandoned' })],
      fromKey: null,
      toKey: null,
    })
    expect(text).toContain('Грудь и трицепс (прервана)')
  })

  it('кардио попадает в строку и в итоги', () => {
    const text = buildHistoryTableText({
      rows: [row({ totals: { cardioSec: 720, cardioDistanceM: 2100 } })],
      fromKey: null,
      toKey: null,
    })
    expect(text).toContain('12:00 · 2,1 км')
    expect(text).toContain('кардио: 12:00 · 2,1 км')
  })

  it('пустой период — честное сообщение вместо таблицы', () => {
    const text = buildHistoryTableText({ rows: [], fromKey: '2026-01-01', toKey: '2026-01-31' })
    expect(text).toContain('За период нет ни одной тренировки.')
    expect(text).not.toContain('итого')
  })
})

// --- Полный текстовый журнал -----------------------------------------------

describe('buildHistorySetsTableText', () => {
  it('строка = подход; дата и тренировка только на первой строке блока', () => {
    const text = buildHistorySetsTableText({
      rows: [
        fullRow({
          sets: [
            exportSet(),
            exportSet({ weight_kg: 82.5 }),
            exportSet({
              exercise_id: 'E2',
              exerciseName: 'Бег',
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
      fromKey: '2026-07-01',
      toKey: '2026-08-24',
    })

    expect(text).toContain('Упражнение')
    expect(text).toContain('80 кг × 8 · RIR 2')
    expect(text).toContain('82,5 кг × 8 · RIR 2')
    expect(text).toContain('Бег')
    expect(text).toContain('12:00 · 2,1 км')
    // Дата встречается один раз на тренировку, а не на каждый подход.
    expect(text.split('15.08.2026').length - 1).toBe(1)
    // Нумерация внутри упражнения: у «Бег» снова 1.
    const begLine = text.split('\n').find((line) => line.includes('Бег'))!
    expect(begLine).toMatch(/\s1\s/)
  })

  it('тренировка без подходов остаётся строкой с прочерком', () => {
    const text = buildHistorySetsTableText({
      rows: [fullRow({ sets: [] })],
      fromKey: null,
      toKey: null,
    })
    expect(text).toContain('Грудь и трицепс')
    expect(text).toContain('—')
  })
})

// --- Период ----------------------------------------------------------------

describe('formatPeriod', () => {
  it('обе границы, одна и ни одной', () => {
    expect(formatPeriod('2026-07-01', '2026-08-24')).toBe('01.07.2026 — 24.08.2026')
    expect(formatPeriod('2026-07-01', null)).toBe('с 01.07.2026')
    expect(formatPeriod(null, '2026-08-24')).toBe('по 24.08.2026')
    expect(formatPeriod(null, null)).toBe('за всё время')
  })
})

// --- CSV -------------------------------------------------------------------

describe('buildHistoryCsv', () => {
  it('шапка и строка тренировки: «;», десятичная запятая, ISO-дата', () => {
    const csv = buildHistoryCsv([
      row({ totals: { cardioSec: 750, cardioDistanceM: 2100 } }),
    ])
    const [header, line] = csv.split('\r\n') as [string, string]

    expect(header).toBe(
      'дата;время;тренировка;статус;длительность, мин;подходы;тоннаж, кг;кардио, мин;кардио, км;заметка',
    )
    const cells = line.split(';')
    expect(cells[0]).toBe('2026-08-15')
    expect(cells[2]).toBe('Грудь и трицепс')
    expect(cells[3]).toBe('завершена')
    expect(cells[4]).toBe('72')
    expect(cells[5]).toBe('14')
    expect(cells[6]).toBe('4120')
    expect(cells[7]).toBe('12,5')
    expect(cells[8]).toBe('2,1')
    // Никаких разрядных пробелов внутри чисел.
    expect(csv.includes(NBSP)).toBe(false)
    expect(csv.includes(NNBSP)).toBe(false)
  })

  it('название и заметка с «;» берутся в кавычки', () => {
    const csv = buildHistoryCsv([
      row({ dayName: 'Спина; руки', note: 'болит "локоть"; лёгкий день' }),
    ])
    expect(csv).toContain('"Спина; руки"')
    expect(csv).toContain('"болит ""локоть""; лёгкий день"')
  })

  it('прерванная — статус «прервана», пустое кардио — пустые ячейки', () => {
    const csv = buildHistoryCsv([row({ state: 'abandoned' })])
    const line = csv.split('\r\n')[1] ?? ''
    expect(line).toContain(';прервана;')
    const cells = line.split(';')
    expect(cells[7]).toBe('')
    expect(cells[8]).toBe('')
    expect(cells[9]).toBe('')
  })
})

// --- Полный CSV ------------------------------------------------------------

describe('buildHistorySetsCsv', () => {
  it('строка = подход: силовой с весом/повторами/RIR/объёмом', () => {
    const csv = buildHistorySetsCsv([fullRow()])
    const lines = csv.split('\r\n')

    expect(lines[0]).toBe(
      'дата;время;тренировка;статус;упражнение;тип;подход;вес, кг;повторы;RIR;объём, кг;кардио, мин;кардио, км;заметка',
    )
    expect(lines).toHaveLength(3) // шапка + 2 подхода

    const cells = (lines[1] ?? '').split(';')
    expect(cells[0]).toBe('2026-08-15')
    expect(cells[2]).toBe('Грудь и трицепс')
    expect(cells[4]).toBe('Жим лёжа')
    expect(cells[5]).toBe('силовой')
    expect(cells[6]).toBe('1')
    expect(cells[7]).toBe('80')
    expect(cells[8]).toBe('8')
    expect(cells[9]).toBe('2')
    expect(cells[10]).toBe('640')

    const second = (lines[2] ?? '').split(';')
    expect(second[6]).toBe('2')
    expect(second[7]).toBe('82,5')
    expect(second[10]).toBe('660')
  })

  it('кардио: пустые силовые поля, минуты и километры заполнены', () => {
    const csv = buildHistorySetsCsv([
      fullRow({
        sets: [
          exportSet({
            exerciseName: 'Бег',
            kind: 'cardio',
            weight_kg: null,
            reps: null,
            rir: null,
            duration_sec: 750,
            distance_m: 2100,
          }),
        ],
      }),
    ])
    const cells = (csv.split('\r\n')[1] ?? '').split(';')
    expect(cells[5]).toBe('кардио')
    expect(cells[7]).toBe('')
    expect(cells[8]).toBe('')
    expect(cells[9]).toBe('')
    expect(cells[10]).toBe('')
    expect(cells[11]).toBe('12,5')
    expect(cells[12]).toBe('2,1')
  })

  it('тренировка без подходов даёт одну строку с пустыми полями подхода', () => {
    const csv = buildHistorySetsCsv([fullRow({ sets: [], note: 'пропуск' })])
    const lines = csv.split('\r\n')
    expect(lines).toHaveLength(2)
    const cells = (lines[1] ?? '').split(';')
    expect(cells[2]).toBe('Грудь и трицепс')
    expect(cells[4]).toBe('')
    expect(cells[13]).toBe('пропуск')
  })
})

// --- Имя файла -------------------------------------------------------------

describe('historyExportFilename', () => {
  it('обе границы, одна и ни одной', () => {
    expect(historyExportFilename('2026-07-01', '2026-08-24', 'csv')).toBe(
      'predel-history-2026-07-01-2026-08-24.csv',
    )
    expect(historyExportFilename('2026-07-01', null, 'txt')).toBe(
      'predel-history-2026-07-01.txt',
    )
    expect(historyExportFilename(null, null, 'csv')).toBe('predel-history.csv')
  })

  it('полный журнал получает суффикс sets', () => {
    expect(historyExportFilename('2026-07-01', '2026-08-24', 'csv', 'sets')).toBe(
      'predel-history-sets-2026-07-01-2026-08-24.csv',
    )
  })
})
