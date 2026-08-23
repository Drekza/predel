/**
 * Экспорт истории тренировок за период.
 *
 * Два формата под два адресата:
 *  - текстовая таблица с выровненными колонками — читается глазами в заметках
 *    и мессенджере, моноширинный шрифт держит колонки;
 *  - CSV с «;» и десятичной запятой — открывается русским Excel и Google
 *    Sheets как настоящая таблица, по строке на тренировку.
 *
 * Файл чистый: ни React, ни Supabase. Строки истории приходят аргументом,
 * а значит формат закреплён тестами и не сломается незаметно.
 */

import {
  EM_DASH,
  formatCardio,
  formatDurationMs,
  formatTime,
  formatVolume,
  pluralRu,
  toDateKey,
} from '@/lib/format'

import type { HistoryRow } from './api'
import { plain } from './exportText'

/** Заголовок первой строки — тот же, что в экспорте одной тренировки. */
const APP_MARK = 'ПРЕДЕЛ'

export type HistoryExportInput = {
  rows: readonly HistoryRow[]
  /** Границы периода датами «2026-07-01»; null — граница не задана. */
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

/** «период: 01.07.2026 — 24.08.2026» / «с …» / «по …» / «за всё время». */
export function formatPeriod(fromKey: string | null, toKey: string | null): string {
  if (fromKey && toKey) return `${keyToHuman(fromKey)} — ${keyToHuman(toKey)}`
  if (fromKey) return `с ${keyToHuman(fromKey)}`
  if (toKey) return `по ${keyToHuman(toKey)}`
  return 'за всё время'
}

// --- Текстовая таблица -----------------------------------------------------

type Column = {
  title: string
  align: 'left' | 'right'
  cell: (row: HistoryRow) => string
}

const TEXT_COLUMNS: Column[] = [
  { title: 'Дата', align: 'left', cell: (row) => dateCell(row.session.started_at) },
  { title: 'Тренировка', align: 'left', cell: nameCell },
  { title: 'Время', align: 'left', cell: (row) => formatDurationMs(row.totals.durationMs) },
  { title: 'Подх.', align: 'right', cell: (row) => String(row.totals.setCount) },
  { title: 'Тоннаж', align: 'right', cell: (row) => formatVolume(row.totals.volumeKg) },
  {
    title: 'Кардио',
    align: 'left',
    cell: (row) => formatCardio(row.totals.cardioSec, row.totals.cardioDistanceM),
  },
]

function pad(value: string, width: number, align: 'left' | 'right'): string {
  return align === 'right' ? value.padStart(width) : value.padEnd(width)
}

/**
 * История одной текстовой таблицей: шапка с периодом, по строке на тренировку,
 * итоги под чертой. Колонки выровнены пробелами — в моноширинном поле
 * просмотра и в заметках текст выглядит как настоящая таблица.
 */
export function buildHistoryTableText(input: HistoryExportInput): string {
  const { rows, fromKey, toKey } = input
  const lines: string[] = []

  lines.push(`${APP_MARK} · история тренировок`)
  lines.push(`период: ${formatPeriod(fromKey, toKey)}`)
  lines.push('')

  if (rows.length === 0) {
    lines.push('За период нет ни одной тренировки.')
    return plain(lines.join('\n'))
  }

  // Ширина колонки — по самой длинной ячейке, включая заголовок.
  const cells = rows.map((row) => TEXT_COLUMNS.map((column) => plain(column.cell(row))))
  const widths = TEXT_COLUMNS.map((column, index) =>
    Math.max(column.title.length, ...cells.map((line) => line[index]?.length ?? 0)),
  )

  const render = (line: string[]) =>
    line
      .map((value, index) => pad(value, widths[index] ?? 0, TEXT_COLUMNS[index]?.align ?? 'left'))
      .join('  ')
      .trimEnd()

  lines.push(render(TEXT_COLUMNS.map((column) => column.title)))
  lines.push(widths.map((width) => '-'.repeat(width)).join('  '))
  for (const line of cells) lines.push(render(line))

  // Итоги периода: то, ради чего таблицу обычно и выгружают.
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

  lines.push('')
  const workouts = `${rows.length} ${pluralRu(rows.length, 'тренировка', 'тренировки', 'тренировок')}`
  lines.push(`итого: ${workouts} · ${setCount} подх. · ${formatVolume(volumeKg)}`)
  const cardio = formatCardio(cardioSec, cardioDistanceM)
  if (cardio !== EM_DASH) lines.push(`кардио: ${cardio}`)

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

const CSV_HEADER = [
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
 * CSV для Excel и Google Sheets: разделитель «;» и десятичная запятая —
 * то, что ждёт таблица с русской локалью. Строка = тренировка.
 * Даты в ISO («2026-08-15»): они сортируются как текст и понятны формулам.
 */
export function buildHistoryCsv(rows: readonly HistoryRow[]): string {
  const lines = [CSV_HEADER.join(';')]

  for (const row of rows) {
    const { session, totals } = row
    lines.push(
      [
        toDateKey(session.started_at),
        plain(formatTime(session.started_at)),
        csvCell(row.dayName ?? 'Свободная тренировка'),
        session.state === 'abandoned' ? 'прервана' : 'завершена',
        csvNumber(totals.durationMs === null ? null : totals.durationMs / 60_000),
        String(totals.setCount),
        csvNumber(Math.round(totals.volumeKg)),
        csvNumber(totals.cardioSec > 0 ? totals.cardioSec / 60 : null, 1),
        csvNumber(totals.cardioDistanceM > 0 ? totals.cardioDistanceM / 1000 : null, 2),
        csvCell(session.note?.trim() ?? ''),
      ].join(';'),
    )
  }

  return lines.join('\r\n')
}

// --- Имя файла -------------------------------------------------------------

/** «predel-history-2026-07-01-2026-08-24.csv»; без границ — просто history. */
export function historyExportFilename(
  fromKey: string | null,
  toKey: string | null,
  ext: 'txt' | 'csv',
): string {
  const parts = ['predel-history', fromKey, toKey].filter(Boolean)
  return `${parts.join('-')}.${ext}`
}
