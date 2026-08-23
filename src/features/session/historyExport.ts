/**
 * Экспорт истории тренировок за период.
 *
 * Две подробности на два формата:
 *  - сводка: строка = тренировка (итоги дня);
 *  - полный журнал: строка = подход, с упражнением и всеми полями.
 * И то и другое — текстовой таблицей с выровненными колонками (заметки,
 * мессенджер) или CSV с «;» и десятичной запятой (русский Excel, Sheets).
 *
 * Файл чистый: ни React, ни Supabase. Строки истории приходят аргументом,
 * а значит формат закреплён тестами и не сломается незаметно.
 */

import {
  EM_DASH,
  formatCardio,
  formatDurationMs,
  formatStrengthSet,
  formatTime,
  formatVolume,
  pluralRu,
  toDateKey,
} from '@/lib/format'

import type { HistoryExportRow, HistoryExportSet, HistoryRow } from './api'
import { plain } from './exportText'

/** Заголовок первой строки — тот же, что в экспорте одной тренировки. */
const APP_MARK = 'ПРЕДЕЛ'

export type HistoryExportInput = {
  rows: readonly HistoryRow[]
  /** Границы периода датами «2026-07-01»; null — граница не задана. */
  fromKey: string | null
  toKey: string | null
}

export type HistoryFullExportInput = {
  rows: readonly HistoryExportRow[]
  fromKey: string | null
  toKey: string | null
}

/** «2026-08-15» -> «15.08.2026». Ключ уже локальный, часовой пояс не трогаем. */
function keyToHuman(key: string): string {
  const parts = key.split('-')
  return parts.length === 3 ? `${parts[2]}.${parts[1]}.${parts[0]}` : key
}

/** Дата тренировки в ячейке: «15.08.2026». С годом — период бывает длинным. */
function dateCell(startedAt: string): string {
  const key = toDateKey(startedAt)
  return key ? keyToHuman(key) : EM_DASH
}

/** Название строки: день программы или свободная тренировка, прерванная — с пометкой. */
function nameCell(row: HistoryRow): string {
  const base = row.dayName ?? 'Свободная тренировка'
  return row.session.state === 'abandoned' ? `${base} (прервана)` : base
}

/** Подход одной ячейкой — ровно как в экспорте одной тренировки. */
function setCell(set: HistoryExportSet): string {
  return set.kind === 'cardio'
    ? formatCardio(set.duration_sec, set.distance_m)
    : formatStrengthSet(set.weight_kg, set.reps, set.rir)
}

/** «период: 01.07.2026 — 24.08.2026» / «с …» / «по …» / «за всё время». */
export function formatPeriod(fromKey: string | null, toKey: string | null): string {
  if (fromKey && toKey) return `${keyToHuman(fromKey)} — ${keyToHuman(toKey)}`
  if (fromKey) return `с ${keyToHuman(fromKey)}`
  if (toKey) return `по ${keyToHuman(toKey)}`
  return 'за всё время'
}

// --- Общие куски текстового формата ----------------------------------------

type ColumnSpec = { title: string; align: 'left' | 'right' }

function pad(value: string, width: number, align: 'left' | 'right'): string {
  return align === 'right' ? value.padStart(width) : value.padEnd(width)
}

/**
 * Таблица с выровненными колонками: заголовок, черта, строки.
 * Ширина колонки — по самой длинной ячейке, включая заголовок.
 */
function renderTable(columns: readonly ColumnSpec[], cells: readonly string[][]): string[] {
  const widths = columns.map((column, index) =>
    Math.max(column.title.length, ...cells.map((line) => line[index]?.length ?? 0)),
  )

  const render = (line: readonly string[]) =>
    line
      .map((value, index) => pad(value, widths[index] ?? 0, columns[index]?.align ?? 'left'))
      .join('  ')
      .trimEnd()

  return [
    render(columns.map((column) => column.title)),
    widths.map((width) => '-'.repeat(width)).join('  '),
    ...cells.map(render),
  ]
}

/** Шапка экспорта: марка приложения и период. */
function headerLines(fromKey: string | null, toKey: string | null): string[] {
  return [`${APP_MARK} · история тренировок`, `период: ${formatPeriod(fromKey, toKey)}`, '']
}

/** Итоги периода: то, ради чего таблицу обычно и выгружают. */
function totalsLines(rows: readonly HistoryRow[]): string[] {
  let setCount = 0
  let volumeKg = 0
  let cardioSec = 0
  let cardioDistanceM = 0
  for (const row of rows) {
    setCount += row.totals.setCount
    volumeKg += row.totals.volumeKg
    cardioSec += row.totals.cardioSec
    cardioDistanceM += row.totals.cardioDistanceM
  }

  const workouts = `${rows.length} ${pluralRu(rows.length, 'тренировка', 'тренировки', 'тренировок')}`
  const lines = ['', `итого: ${workouts} · ${setCount} подх. · ${formatVolume(volumeKg)}`]
  const cardio = formatCardio(cardioSec, cardioDistanceM)
  if (cardio !== EM_DASH) lines.push(`кардио: ${cardio}`)
  return lines
}

const EMPTY_PERIOD = 'За период нет ни одной тренировки.'

// --- Текстовая сводка: строка = тренировка ---------------------------------

const SUMMARY_COLUMNS: ColumnSpec[] = [
  { title: 'Дата', align: 'left' },
  { title: 'Тренировка', align: 'left' },
  { title: 'Время', align: 'left' },
  { title: 'Подх.', align: 'right' },
  { title: 'Тоннаж', align: 'right' },
  { title: 'Кардио', align: 'left' },
]

/**
 * Сводка одной текстовой таблицей: шапка с периодом, по строке на тренировку,
 * итоги под чертой. Колонки выровнены пробелами — в моноширинном поле
 * просмотра и в заметках текст выглядит как настоящая таблица.
 */
export function buildHistoryTableText(input: HistoryExportInput): string {
  const { rows, fromKey, toKey } = input
  const lines = headerLines(fromKey, toKey)

  if (rows.length === 0) {
    lines.push(EMPTY_PERIOD)
    return plain(lines.join('\n'))
  }

  const cells = rows.map((row) => [
    dateCell(row.session.started_at),
    nameCell(row),
    formatDurationMs(row.totals.durationMs),
    String(row.totals.setCount),
    formatVolume(row.totals.volumeKg),
    formatCardio(row.totals.cardioSec, row.totals.cardioDistanceM),
  ])

  lines.push(...renderTable(SUMMARY_COLUMNS, cells), ...totalsLines(rows))
  return plain(lines.join('\n'))
}

// --- Полный текстовый журнал: строка = подход ------------------------------

const FULL_COLUMNS: ColumnSpec[] = [
  { title: 'Дата', align: 'left' },
  { title: 'Тренировка', align: 'left' },
  { title: 'Упражнение', align: 'left' },
  { title: '№', align: 'right' },
  { title: 'Подход', align: 'left' },
]

/**
 * Полный журнал: каждая строка — один подход. Дата и название тренировки
 * не повторяются на каждой строке — глаз группирует блоки по первой строке,
 * как в бумажном журнале. Тренировка без подходов остаётся видимой строкой.
 */
export function buildHistorySetsTableText(input: HistoryFullExportInput): string {
  const { rows, fromKey, toKey } = input
  const lines = headerLines(fromKey, toKey)

  if (rows.length === 0) {
    lines.push(EMPTY_PERIOD)
    return plain(lines.join('\n'))
  }

  const cells: string[][] = []
  for (const row of rows) {
    if (row.sets.length === 0) {
      cells.push([dateCell(row.session.started_at), nameCell(row), EM_DASH, '', EM_DASH])
      continue
    }

    // Номер подхода — внутри упражнения этой тренировки.
    const counters = new Map<string, number>()
    row.sets.forEach((set, index) => {
      const n = (counters.get(set.exercise_id) ?? 0) + 1
      counters.set(set.exercise_id, n)
      cells.push([
        index === 0 ? dateCell(row.session.started_at) : '',
        index === 0 ? nameCell(row) : '',
        set.exerciseName,
        String(n),
        setCell(set),
      ])
    })
  }

  lines.push(...renderTable(FULL_COLUMNS, cells), ...totalsLines(rows))
  return plain(lines.join('\n'))
}

// --- CSV -------------------------------------------------------------------

/**
 * Число для CSV: десятичная запятая, БЕЗ разрядных пробелов — иначе Excel
 * перестанет видеть в ячейке число. Пустое значение — пустая ячейка.
 */
function csvNumber(value: number | null | undefined, maxFrac = 0): string {
  if (typeof value !== 'number' || !Number.isFinite(value)) return ''
  const factor = 10 ** maxFrac
  return String(Math.round(value * factor) / factor).replace('.', ',')
}

/** Ячейка CSV: кавычим только когда внутри разделитель, кавычка или перенос. */
function csvCell(value: string): string {
  return /[";\n\r]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value
}

/** Общие первые колонки обеих CSV: когда и какая тренировка. */
function csvSessionCells(row: HistoryRow): string[] {
  return [
    toDateKey(row.session.started_at),
    plain(formatTime(row.session.started_at)),
    csvCell(row.dayName ?? 'Свободная тренировка'),
    row.session.state === 'abandoned' ? 'прервана' : 'завершена',
  ]
}

const CSV_SUMMARY_HEADER = [
  'дата',
  'время',
  'тренировка',
  'статус',
  'длительность, мин',
  'подходы',
  'тоннаж, кг',
  'кардио, мин',
  'кардио, км',
  'заметка',
]

/**
 * CSV-сводка: строка = тренировка. Разделитель «;» и десятичная запятая —
 * то, что ждёт таблица с русской локалью. Даты в ISO («2026-08-15»):
 * они сортируются как текст и понятны формулам.
 */
export function buildHistoryCsv(rows: readonly HistoryRow[]): string {
  const lines = [CSV_SUMMARY_HEADER.join(';')]

  for (const row of rows) {
    const { totals } = row
    lines.push(
      [
        ...csvSessionCells(row),
        csvNumber(totals.durationMs === null ? null : totals.durationMs / 60_000),
        String(totals.setCount),
        csvNumber(Math.round(totals.volumeKg)),
        csvNumber(totals.cardioSec > 0 ? totals.cardioSec / 60 : null, 1),
        csvNumber(totals.cardioDistanceM > 0 ? totals.cardioDistanceM / 1000 : null, 2),
        csvCell(row.session.note?.trim() ?? ''),
      ].join(';'),
    )
  }

  return lines.join('\r\n')
}

const CSV_FULL_HEADER = [
  'дата',
  'время',
  'тренировка',
  'статус',
  'упражнение',
  'тип',
  'подход',
  'вес, кг',
  'повторы',
  'RIR',
  'объём, кг',
  'кардио, мин',
  'кардио, км',
  'заметка',
]

/**
 * Полный CSV: строка = подход. Плоская таблица — дата и тренировка
 * повторяются на каждой строке, чтобы фильтры и сводные таблицы работали.
 * Тренировка без подходов даёт одну строку с пустыми полями подхода.
 */
export function buildHistorySetsCsv(rows: readonly HistoryExportRow[]): string {
  const lines = [CSV_FULL_HEADER.join(';')]

  for (const row of rows) {
    const note = csvCell(row.session.note?.trim() ?? '')
    const sessionCells = csvSessionCells(row)

    if (row.sets.length === 0) {
      lines.push([...sessionCells, '', '', '', '', '', '', '', '', '', note].join(';'))
      continue
    }

    const counters = new Map<string, number>()
    for (const set of row.sets) {
      const n = (counters.get(set.exercise_id) ?? 0) + 1
      counters.set(set.exercise_id, n)

      const cardio = set.kind === 'cardio'
      const volume =
        !cardio && set.weight_kg !== null && set.reps !== null
          ? Math.round(set.weight_kg * set.reps)
          : null

      lines.push(
        [
          ...sessionCells,
          csvCell(set.exerciseName),
          cardio ? 'кардио' : 'силовой',
          String(n),
          cardio ? '' : csvNumber(set.weight_kg, 2),
          cardio ? '' : csvNumber(set.reps),
          cardio ? '' : csvNumber(set.rir),
          csvNumber(volume),
          cardio && set.duration_sec !== null && set.duration_sec > 0
            ? csvNumber(set.duration_sec / 60, 1)
            : '',
          cardio && set.distance_m !== null && set.distance_m > 0
            ? csvNumber(set.distance_m / 1000, 2)
            : '',
          note,
        ].join(';'),
      )
    }
  }

  return lines.join('\r\n')
}

// --- Имя файла -------------------------------------------------------------

/**
 * «predel-history-sets-2026-07-01-2026-08-24.csv» для полного журнала,
 * без «sets» — для сводки; без границ — просто history.
 */
export function historyExportFilename(
  fromKey: string | null,
  toKey: string | null,
  ext: 'txt' | 'csv',
  detail: 'summary' | 'sets' = 'summary',
): string {
  const parts = ['predel-history', detail === 'sets' ? 'sets' : null, fromKey, toKey].filter(
    Boolean,
  )
  return `${parts.join('-')}.${ext}`
}
