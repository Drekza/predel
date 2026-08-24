import { useMemo, useState } from 'react'
import { Navigate, useNavigate, useParams } from 'react-router'
import { Check, FileText, TrendingUp, Trash2 } from 'lucide-react'

import { cn } from '@/lib/cn'
import {
  formatCardio,
  formatDurationMs,
  formatNumber,
  formatSetsWord,
  formatStrengthSet,
  formatVolume,
  pluralRu,
} from '@/lib/format'
import type { ExerciseKind, SessionExerciseView } from '@/types/domain'
import { Button, Card, CardBody, EmptyState, Skeleton, useToast } from '@/components/ui'

import { useDeleteSession, usePreviousExerciseSets, useSessionBoard } from './api'
import { buildSessionText, sessionExportFilename } from './exportText'
import { computeBreakdown } from './prefill'
import { progressionLine, progressionVerdict } from './progression'
import { SessionExportSheet } from './SessionExportSheet'

/**
 * Итоги тренировки: время, подходы, тоннаж, очки — и под каждым упражнением
 * вердикт движка прогрессии (спека 4.1): пора ли прибавлять вес, закрепиться
 * или день просел. Вердикт — подсказка дневника, решение за пользователем,
 * поэтому он стоит тихой строкой в карточке, а не баннером.
 *
 * TODO (фаза 2, продолжение): прирост статов, уровень и класс появятся здесь
 * же, когда будут вьюхи статов. Заглушку не рисуем: пустая рамка
 * «тут что-то будет» хуже её отсутствия.
 */
export function SessionSummaryPage() {
  const { sessionId } = useParams<{ sessionId: string }>()
  const navigate = useNavigate()
  const board = useSessionBoard(sessionId)
  const toast = useToast()
  const deleteSession = useDeleteSession()
  const [exportOpen, setExportOpen] = useState(false)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  const nameIndex = useMemo(() => {
    const map = new Map<string, { name: string; kind: ExerciseKind }>()
    for (const view of board.views) {
      map.set(view.exercise.id, { name: view.exercise.name_ru, kind: view.kind })
    }
    return map
  }, [board.views])

  // Прошлая сессия каждого силового упражнения — для вердиктов прогрессии.
  const strengthIds = useMemo(
    () =>
      board.views.filter((view) => view.kind === 'strength').map((view) => view.exercise.id),
    [board.views],
  )
  const previousQuery = usePreviousExerciseSets(strengthIds, sessionId)

  const viewByExercise = useMemo(() => {
    const map = new Map<string, SessionExerciseView>()
    for (const view of board.views) map.set(view.exercise.id, view)
    return map
  }, [board.views])

  // Вердикты — только у завершённой тренировки: советовать прибавку веса по
  // брошенной на середине сессии значит советовать по половине данных.
  const verdictFor = (exerciseId: string): string | null => {
    if (board.session?.state !== 'finished') return null
    const view = viewByExercise.get(exerciseId)
    if (!view || view.kind !== 'strength') return null
    const verdict = progressionVerdict(
      {
        targetSets: view.targetSets,
        repMin: view.repMin,
        repMax: view.repMax,
        targetRir: view.targetRir,
        weightStepKg: view.weightStepKg,
      },
      view.sets,
      previousQuery.data?.[exerciseId] ?? null,
    )
    return verdict ? progressionLine(verdict) : null
  }

  // Очки сессии считает сервер: сумма по строкам надёжнее total_score,
  // который появляется только после того, как finish_session доехал.
  const totalScore = useMemo(() => {
    const fromSets = board.sets.reduce((sum, set) => sum + (set.score ?? 0), 0)
    return Math.max(fromSets, board.session?.total_score ?? 0)
  }, [board.sets, board.session])

  const breakdown = useMemo(
    () =>
      computeBreakdown(
        board.sets,
        (exerciseId) => nameIndex.get(exerciseId),
        board.views.map((view) => view.exercise.id),
      ),
    [board.sets, board.views, nameIndex],
  )

  // Текст собираем из того же разбора, что и экран: расхождению взяться неоткуда.
  const exportText = useMemo(
    () =>
      board.session
        ? buildSessionText({
            session: board.session,
            dayName: board.day?.name ?? null,
            totals: board.totals,
            breakdown,
          })
        : '',
    [board.session, board.day, board.totals, breakdown],
  )

  if (!sessionId) return <Navigate to="/" replace />

  if (board.loading) {
    return (
      <div className="flex flex-col gap-3">
        <Skeleton className="h-28 w-full" />
        <Skeleton className="h-40 w-full" />
      </div>
    )
  }

  if (!board.session) {
    return (
      <EmptyState
        title="Тренировка не найдена"
        action={
          <Button variant="outline" onClick={() => navigate('/')}>
            На главную
          </Button>
        }
      />
    )
  }

  const { totals } = board
  const hasCardio = totals.cardioSec > 0 || totals.cardioDistanceM > 0

  // Удалять можно только закрытую тренировку, и только когда очередь по ней
  // пуста: иначе доехавшие следом операции воскресят удалённые строки ошибками.
  const canDelete = board.session.state !== 'active' && board.pending === 0

  const handleDelete = () => {
    if (!sessionId) return
    deleteSession.mutate(
      { sessionId },
      {
        onSuccess: () => {
          toast.show('Тренировка удалена')
          navigate('/history', { replace: true })
        },
        onError: () => toast.show('Не удалось удалить тренировку', 'error'),
      },
    )
  }

  return (
    <div className="flex flex-col gap-4">
      <header className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2">
        <h1 className="font-stencil text-xl leading-tight font-medium tracking-mark uppercase text-ink">
          {board.day?.name ?? 'Свободная тренировка'}
        </h1>
        {/* Клеймо поверки: тренировка закрыта, её итог больше не меняется.
            Стоит рядом с названием, а не над ним: это отметка, не рубрика. */}
        <span className="stamped animate-stamp mark inline-flex items-center gap-1.5 rounded-xs px-2 py-1.5">
          <Check size={14} strokeWidth={2.5} aria-hidden />
          тренировка закрыта
        </span>
      </header>

      {/* Итог — одна крупная пластина: три показания, отпечатанные разом. */}
      <div className="plate plate-etch flex flex-col divide-y divide-plate-etch/70 rounded-lg px-4 pt-2 pb-6">
        <Metric label="время" value={formatDurationMs(totals.durationMs)} />
        <Metric label="подходы" value={String(totals.setCount)} />
        <Metric label="тоннаж" value={formatVolume(totals.volumeKg)} />
        {/* Очки — игровой слой фазы 2. Ноль не печатаем: у кардио-прогулки
            или старой (до триггера) тренировки он выглядел бы как упрёк. */}
        {totalScore > 0 ? (
          <Metric label="очки" value={formatNumber(Math.round(totalScore), 0)} />
        ) : null}
      </div>

      {/* Кардио отдельной строкой: в тоннаж и в счёт подходов оно не входит. */}
      {hasCardio ? (
        <div className="flex items-center justify-between gap-3 rounded-sm border border-edge/60 bg-panel-2 px-3 py-2.5">
          <span className="mark text-ink-muted">кардио</span>
          <span className="num text-sm text-ink">
            {formatCardio(totals.cardioSec, totals.cardioDistanceM)}
          </span>
        </div>
      ) : null}

      <section className="flex flex-col gap-2">
        <h2 className="mark text-ink-muted">по упражнениям</h2>

        {breakdown.length === 0 ? (
          <EmptyState title="Ни одного подхода" hint="В этой тренировке ничего не записано." />
        ) : (
          breakdown.map((row) => (
            <Card key={row.exerciseId}>
              <CardBody className="flex flex-col gap-2.5">
                {/* Название на своей строке: делить её с итогами значит резать
                    многоточием то, ради чего строку и читают. */}
                <div className="flex flex-col gap-1">
                  <h3
                    className={cn(
                      'text-[0.9375rem] leading-snug font-semibold',
                      row.kind === 'cardio' ? 'text-ink-muted' : 'text-ink',
                    )}
                  >
                    {row.name}
                  </h3>
                  <span className="num text-xs text-ink-muted">
                    {row.kind === 'cardio'
                      ? formatCardio(row.cardioSec, row.cardioDistanceM)
                      : `${formatSetsWord(row.setCount)} · ${formatVolume(row.volumeKg)}`}
                  </span>
                </div>

                {/* Каждый подход — гнездо с поставленным клеймом номера. */}
                <ul className="flex flex-wrap gap-1.5">
                  {row.sets.map((set, index) => (
                    <li
                      key={set.client_id}
                      className="recess num rounded-xs px-2 py-1 text-[0.6875rem] text-ink-muted"
                    >
                      <span className="text-stamp">{index + 1}</span>{' '}
                      {set.kind === 'cardio'
                        ? formatCardio(set.duration_sec, set.distance_m)
                        : formatStrengthSet(set.weight_kg, set.reps, set.rir)}
                    </li>
                  ))}
                </ul>

                {/* Вердикт движка прогрессии — подсказка, не приказ. */}
                {(() => {
                  const line = verdictFor(row.exerciseId)
                  return line ? (
                    <p className="flex items-start gap-1.5 text-xs leading-snug text-ink-muted">
                      <TrendingUp size={14} aria-hidden className="mt-px shrink-0 text-stamp" />
                      <span>{line}</span>
                    </p>
                  ) : null
                })()}
              </CardBody>
            </Card>
          ))
        )}
      </section>

      {totals.exerciseCount > 0 ? (
        <p className="text-xs text-ink-muted">
          <span className="num text-ink">{totals.exerciseCount}</span>{' '}
          {pluralRu(totals.exerciseCount, 'упражнение', 'упражнения', 'упражнений')} за тренировку
        </p>
      ) : null}

      {/* Экспорт — рядом с итогами, а не в меню: тренировку пересылают сразу
          после того, как посмотрели на её числа. */}
      <div className="flex flex-col gap-2">
        <Button variant="outline" fullWidth onClick={() => setExportOpen(true)}>
          <FileText size={16} aria-hidden />
          Экспорт текстом
        </Button>

        <Button size="lg" fullWidth onClick={() => navigate('/')}>
          На главную
        </Button>
      </div>

      {/* Удаление — тихой строкой в самом низу: истории оно нужно редко,
          а сносит тренировку вместе со всеми подходами безвозвратно. */}
      {canDelete ? (
        confirmingDelete ? (
          <div className="flex flex-wrap items-center gap-2 rounded-sm border border-stamp/60 bg-stamp/10 px-3 py-2.5">
            <span className="flex-1 text-xs text-ink">
              Удалить тренировку вместе со всеми подходами?
            </span>
            <Button
              size="sm"
              variant="danger"
              loading={deleteSession.isPending}
              onClick={handleDelete}
            >
              Удалить
            </Button>
            <Button
              size="sm"
              variant="ghost"
              disabled={deleteSession.isPending}
              onClick={() => setConfirmingDelete(false)}
            >
              Отмена
            </Button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => setConfirmingDelete(true)}
            className="tap mx-auto inline-flex items-center gap-1.5 rounded-sm px-3 py-2 text-xs text-ink-muted transition-colors duration-100 ease-station hover:text-stamp"
          >
            <Trash2 size={14} aria-hidden />
            Удалить тренировку
          </button>
        )
      ) : null}

      <SessionExportSheet
        open={exportOpen}
        onClose={() => setExportOpen(false)}
        text={exportText}
        filename={sessionExportFilename(board.session.started_at)}
      />
    </div>
  )
}

/** Строка показания на итоговой пластине: метка слева, число справа. */
function Metric({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-3">
      <span className="mark text-plate-muted">{label}</span>
      <span className="num text-2xl leading-none font-semibold tracking-tight text-plate-ink">
        {value}
      </span>
    </div>
  )
}
