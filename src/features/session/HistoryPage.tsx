import { useState } from 'react'
import { useNavigate } from 'react-router'
import { ChevronRight, FileDown, History, TrendingDown } from 'lucide-react'

import {
  formatCardio,
  formatDurationMs,
  formatRelativeDay,
  formatTime,
  formatVolume,
} from '@/lib/format'
import { Button, EmptyState, Skeleton } from '@/components/ui'

import { useSessionsHistory, useStagnationInsights, type HistoryRow, type StagnationCard } from './api'
import { HistoryExportSheet } from './HistoryExportSheet'
import { stagnationLine } from './stagnation'

/** Завершённые тренировки. Дальше — по кнопке, без бесконечной ленты. */
export function HistoryPage() {
  const navigate = useNavigate()
  const query = useSessionsHistory()
  const [exportOpen, setExportOpen] = useState(false)

  if (query.isPending) {
    return (
      <div className="flex flex-col gap-2">
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-20 w-full" />
      </div>
    )
  }

  const rows = query.data?.pages.flatMap((page) => page.rows) ?? []

  if (rows.length === 0) {
    return (
      <EmptyState
        icon={<History size={22} aria-hidden />}
        title="История пуста"
        hint="Здесь появятся завершённые тренировки."
        action={<Button onClick={() => navigate('/')}>К тренировке</Button>}
      />
    )
  }

  return (
    <div className="flex flex-col gap-2">
      {/* Экспорт живёт над списком: выгружают период, а не одну строку. */}
      <div className="flex justify-end">
        <Button variant="ghost" size="sm" onClick={() => setExportOpen(true)}>
          <FileDown size={16} aria-hidden />
          Экспорт
        </Button>
      </div>

      <StagnationInsights />

      {rows.map((row) => (
        <SessionRow
          key={row.session.id}
          row={row}
          onOpen={() => navigate(`/session/${row.session.id}/summary`)}
        />
      ))}

      {query.hasNextPage ? (
        <Button
          variant="outline"
          fullWidth
          loading={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        >
          Показать ещё
        </Button>
      ) : (
        <p className="mark py-2 text-center text-ink-muted/60">это всё</p>
      )}

      <HistoryExportSheet open={exportOpen} onClose={() => setExportOpen(false)} />
    </div>
  )
}

/**
 * Карточка-инсайт детектора застоя (спека 4.3): именно карточка в дневнике,
 * а не модальное окно посреди тренировки. Система только предупреждает —
 * что менять (вес, диапазон, само упражнение), решает пользователь.
 * Пока инсайтов нет, секция не занимает ни пикселя.
 */
function StagnationInsights() {
  const query = useStagnationInsights()
  const cards = query.data ?? []
  if (cards.length === 0) return null

  return (
    <section className="flex flex-col gap-2 rounded-sm border border-warn/50 bg-panel-2/60 px-3 py-2.5">
      <h2 className="mark flex items-center gap-1.5 text-warn">
        <TrendingDown size={14} aria-hidden />
        похоже на застой
      </h2>
      <ul className="flex flex-col gap-1.5">
        {cards.map((card: StagnationCard) => (
          <li key={card.exerciseId} className="text-xs leading-snug">
            <span className="font-semibold text-ink">{card.name}</span>{' '}
            <span className="text-ink-muted">— {stagnationLine(card.insight)}</span>
          </li>
        ))}
      </ul>
      <p className="text-xs leading-snug text-ink-muted/80">
        Стоит сменить вес, диапазон повторов или само упражнение — решать тебе.
      </p>
    </section>
  )
}

/** Экспортируется ещё и для витрины дизайн-системы (`src/dev/Showroom.tsx`). */
export function SessionRow({ row, onOpen }: { row: HistoryRow; onOpen: () => void }) {
  const { session, dayName, totals } = row
  const abandoned = session.state === 'abandoned'
  const hasCardio = totals.cardioSec > 0 || totals.cardioDistanceM > 0

  return (
    <button
      type="button"
      onClick={onOpen}
      className="bezel tap flex w-full items-center gap-3 rounded-lg bg-panel px-3.5 py-3 text-left transition-colors duration-100 ease-station hover:bg-panel-2"
    >
      <div className="min-w-0 flex-1">
        <div className="flex items-baseline gap-2">
          <span className="num text-xs text-ink">{formatRelativeDay(session.started_at)}</span>
          <span className="num text-xs text-ink-muted/70">
            {formatTime(session.started_at)}
          </span>
          {abandoned ? (
            <span className="font-stencil text-[0.625rem] font-medium tracking-wide-mark uppercase text-warn">
              прервана
            </span>
          ) : null}
        </div>

        <p className="mt-1.5 truncate text-[0.9375rem] leading-tight font-semibold text-ink">
          {dayName ?? 'Свободная тренировка'}
        </p>

        {/* Итоги поверенной тренировки напечатаны на пластине — их читают, а не листают. */}
        <p className="plate num mt-2 rounded-xs px-2 py-1 text-xs leading-snug">
          {formatDurationMs(totals.durationMs)} · {totals.setCount} подх. ·{' '}
          {formatVolume(totals.volumeKg)}
        </p>

        {hasCardio ? (
          <p className="mark mt-1.5 text-ink-muted">
            кардио:{' '}
            <span className="num">{formatCardio(totals.cardioSec, totals.cardioDistanceM)}</span>
          </p>
        ) : null}
      </div>

      <ChevronRight size={16} aria-hidden className="shrink-0 text-ink-muted" />
    </button>
  )
}
