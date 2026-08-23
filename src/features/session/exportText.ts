/**
 * Экспорт тренировки простым текстом.
 *
 * Текст — единственный формат, который открывается везде: заметки, мессенджер,
 * письмо тренеру, файл на диске. Поэтому здесь нет ни разметки, ни таблиц,
 * ни эмодзи — только те же числа, что человек видел на экране итогов.
 *
 * Файл чистый: ни React, ни Supabase. Всё, что нужно, приходит аргументом,
 * а значит формат можно закрепить тестами и не бояться его сломать.
 */

import {
  EM_DASH,
  formatCardio,
  formatDateTimeFull,
  formatDurationMs,
  formatSetsWord,
  formatStrengthSet,
  formatVolume,
  toDateKey,
} from '@/lib/format'
import type { PendingWorkoutSet, Session, SessionTotals } from '@/types/domain'

import type { ExerciseBreakdown } from './prefill'

/** Заголовок первой строки: по нему текст узнают, когда он всплывёт через год. */
const APP_MARK = 'ПРЕДЕЛ'

export type SessionExportInput = {
  session: Pick<Session, 'started_at' | 'finished_at' | 'state' | 'note'>
  /** Название дня программы; null — свободная тренировка. */
  dayName: string | null
  totals: SessionTotals
  /** Разбор по упражнениям — тот же, что на экране итогов. */
  breakdown: readonly ExerciseBreakdown[]
}

/**
 * Неразрывные пробелы Intl заменяем обычными.
 *
 * На экране они держат «4 120 кг» одной строкой, но экспорт уезжает в чужие
 * поля ввода и в файлы, где U+00A0 в лучшем случае лишний, а в худшем —
 * ломает поиск по тексту.
 */
export function plain(value: string): string {
  return value.replace(/[\u00a0\u202f]/g, ' ')
}

/** Строка одного подхода — ровно как в гнезде на экране итогов. */
function setLine(set: PendingWorkoutSet): string {
  return set.kind === 'cardio'
    ? formatCardio(set.duration_sec, set.distance_m)
    : formatStrengthSet(set.weight_kg, set.reps, set.rir)
}

/** Итог упражнения: подходы и тоннаж, у кардио — время и дистанция. */
function exerciseSummary(row: ExerciseBreakdown): string {
  if (row.kind === 'cardio') return formatCardio(row.cardioSec, row.cardioDistanceM)
  return `${formatSetsWord(row.setCount)} · ${formatVolume(row.volumeKg)}`
}

/**
 * Тренировка одним текстовым блоком.
 *
 * Порядок сверху вниз повторяет экран итогов: когда и что, общие показания,
 * разбор по упражнениям, заметка. Читающий видит то же самое, что видел
 * тот, кто экспортировал.
 */
export function buildSessionText(input: SessionExportInput): string {
  const { session, dayName, totals, breakdown } = input
  const lines: string[] = []

  lines.push(`${APP_MARK} · ${formatDateTimeFull(session.started_at)}`)
  lines.push(dayName ?? 'Свободная тренировка')
  // Прерванную тренировку помечаем: её итоги — не то же самое, что закрытые.
  if (session.state === 'abandoned') lines.push('тренировка прервана')

  lines.push('')
  lines.push(`время: ${formatDurationMs(totals.durationMs)}`)
  lines.push(`подходы: ${totals.setCount}`)
  lines.push(`тоннаж: ${formatVolume(totals.volumeKg)}`)

  const cardio = formatCardio(totals.cardioSec, totals.cardioDistanceM)
  if (cardio !== EM_DASH) lines.push(`кардио: ${cardio}`)

  if (breakdown.length === 0) {
    lines.push('')
    lines.push('Ни одного подхода не записано.')
  }

  for (const row of breakdown) {
    lines.push('')
    lines.push(`${row.name} — ${exerciseSummary(row)}`)
    row.sets.forEach((set, index) => {
      lines.push(`  ${index + 1}. ${setLine(set)}`)
    })
  }

  const note = session.note?.trim()
  if (note) {
    lines.push('')
    lines.push(`заметка: ${note}`)
  }

  return plain(lines.join('\n'))
}

/** Имя файла: «predel-2026-08-15-1830.txt». Две тренировки за день не сольются. */
export function sessionExportFilename(startedAt: string | null | undefined): string {
  const date = startedAt ? new Date(startedAt) : null
  if (!date || Number.isNaN(date.getTime())) return 'predel-workout.txt'
  const hh = String(date.getHours()).padStart(2, '0')
  const mm = String(date.getMinutes()).padStart(2, '0')
  return `predel-${toDateKey(date)}-${hh}${mm}.txt`
}
