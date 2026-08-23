import { useState, type ReactNode } from 'react'
import { Check, ChevronDown, ChevronUp, Timer, Trash2 } from 'lucide-react'

import { Button, DurationStepper, NumberStepper, RirStepper } from '@/components/ui'
import { cn } from '@/lib/cn'
import { equipmentLabelRu } from '@/lib/constants'
import { EM_DASH, formatCardio, formatRepRange, formatStrengthSet } from '@/lib/format'
import type { ProgramItemUpdate, ProgramItemWithExercise } from '@/types/domain'

import { MIN_TARGET_DURATION_SEC } from './api'
import type { Direction } from './reorder'

const REPS_MIN = 1
const REPS_MAX = 100
const SETS_MIN = 1
const SETS_MAX = 12
const MAX_DURATION_SEC = 36_000
const MAX_DISTANCE_M = 100_000

type ProgramItemRowProps = {
  item: ProgramItemWithExercise
  index: number
  canMoveUp: boolean
  canMoveDown: boolean
  /** Только что добавленное упражнение раскрыто сразу: цели задают не отходя. */
  defaultOpen?: boolean
  onMove: (direction: Direction) => void
  onDelete: () => void
  onPatch: (patch: ProgramItemUpdate) => void
}

type Draft = {
  targetSets: number | null
  repMin: number | null
  repMax: number | null
  targetRir: number | null
  durationSec: number | null
  distanceM: number | null
}

function toDraft(item: ProgramItemWithExercise): Draft {
  return {
    targetSets: item.target_sets,
    repMin: item.rep_min,
    repMax: item.rep_max,
    targetRir: item.target_rir,
    durationSec: item.target_duration_sec,
    distanceM: item.target_distance_m,
  }
}

function sameDraft(a: Draft, b: Draft): boolean {
  return (
    a.targetSets === b.targetSets &&
    a.repMin === b.repMin &&
    a.repMax === b.repMax &&
    a.targetRir === b.targetRir &&
    a.durationSec === b.durationSec &&
    a.distanceM === b.distanceM
  )
}

/** Обратный разбор: то, что ушло на сервер, показываем на строке до его ответа. */
function fromUpdate(update: ProgramItemUpdate): Draft {
  return {
    targetSets: update.target_sets ?? null,
    repMin: update.rep_min ?? null,
    repMax: update.rep_max ?? null,
    targetRir: update.target_rir ?? null,
    durationSec: update.target_duration_sec ?? null,
    distanceM: update.target_distance_m ?? null,
  }
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value))
}

/** Цели силового и кардио не смешиваются: чужие поля всегда уходят как null. */
function toUpdate(draft: Draft, kind: string): ProgramItemUpdate {
  if (kind === 'cardio') {
    const duration =
      draft.durationSec === null || draft.durationSec <= 0
        ? null
        : clamp(Math.round(draft.durationSec), MIN_TARGET_DURATION_SEC, MAX_DURATION_SEC)
    const distance =
      draft.distanceM === null || draft.distanceM <= 0
        ? null
        : clamp(Math.round(draft.distanceM * 10) / 10, 0.1, MAX_DISTANCE_M)
    return {
      target_sets: clamp(draft.targetSets ?? 1, SETS_MIN, SETS_MAX),
      rep_min: null,
      rep_max: null,
      target_rir: null,
      target_duration_sec: duration,
      target_distance_m: distance,
    }
  }

  const repMin = draft.repMin === null ? null : clamp(Math.round(draft.repMin), REPS_MIN, REPS_MAX)
  const repMax = draft.repMax === null ? null : clamp(Math.round(draft.repMax), REPS_MIN, REPS_MAX)
  return {
    target_sets: clamp(draft.targetSets ?? 3, SETS_MIN, SETS_MAX),
    // Диапазон не может быть перевёрнут — этого не даст и констрейнт в БД.
    rep_min: repMin !== null && repMax !== null ? Math.min(repMin, repMax) : repMin,
    rep_max: repMin !== null && repMax !== null ? Math.max(repMin, repMax) : repMax,
    target_rir: draft.targetRir,
    target_duration_sec: null,
    target_distance_m: null,
  }
}

export function ProgramItemRow({
  item,
  index,
  canMoveUp,
  canMoveDown,
  defaultOpen = false,
  onMove,
  onDelete,
  onPatch,
}: ProgramItemRowProps) {
  const isCardio = item.exercise.kind === 'cardio'

  /**
   * Строка свёрнута до шильда с целью: день из шести упражнений виден целиком.
   * Редактор раскрывается тапом по строке; только что добавленное упражнение
   * приходит раскрытым — цели задают не отходя.
   */
  const [open, setOpen] = useState(defaultOpen)
  const [confirmingDelete, setConfirmingDelete] = useState(false)

  /**
   * Правка живёт только здесь и уходит на сервер по кнопке.
   * Автосохранение с паузой отсюда убрано: отправка и обновление кэша шли
   * вразнобой, и число на строке успевало подъехать поверх набранного.
   *
   * Черновик помнит, от какой серверной строки он отсчитан, и отпадает сам,
   * как только та изменилась: после ответа мутации — или правки с другого
   * устройства. Синхронизации через эффект здесь нет и быть не должно.
   */
  const [edit, setEdit] = useState<{ base: Draft; draft: Draft } | null>(null)
  const saved = toDraft(item)
  const draft = edit && sameDraft(edit.base, saved) ? edit.draft : saved
  const dirty = !sameDraft(draft, saved)

  const patchDraft = (patch: Partial<Draft>) =>
    setEdit({ base: saved, draft: { ...draft, ...patch } })

  const save = () => {
    const update = toUpdate(draft, item.exercise.kind)
    // Держим на строке ровно то, что ушло: toUpdate ещё и режет значения по границам.
    setEdit({ base: saved, draft: fromUpdate(update) })
    onPatch(update)
  }

  const setRepMin = (value: number | null) => {
    const repMax = draft.repMax
    patchDraft({
      repMin: value,
      repMax: value !== null && repMax !== null && value > repMax ? value : repMax,
    })
  }

  const setRepMax = (value: number | null) => {
    const repMin = draft.repMin
    patchDraft({
      repMax: value,
      repMin: value !== null && repMin !== null && value < repMin ? value : repMin,
    })
  }

  const toggle = () => {
    if (open) setConfirmingDelete(false)
    setOpen(!open)
  }

  const memory = isCardio
    ? item.last_duration_sec === null && item.last_distance_m === null
      ? null
      : formatCardio(item.last_duration_sec, item.last_distance_m)
    : item.last_weight_kg === null && item.last_reps === null
      ? null
      : formatStrengthSet(item.last_weight_kg, item.last_reps)

  // Сводка считается по черновику: свёрнутая строка не расходится с редактором,
  // а полоса «не сохранено» ниже честно говорит, что в базе пока другое.
  const cardioTarget = formatCardio(draft.durationSec, draft.distanceM)
  const scheme = isCardio
    ? (draft.targetSets ?? 1) > 1
      ? `${draft.targetSets} × ${cardioTarget}`
      : cardioTarget
    : `${draft.targetSets ?? EM_DASH} × ${formatRepRange(draft.repMin, draft.repMax)}`

  return (
    <li className="rounded-sm border border-edge bg-panel-2/60">
      <button
        type="button"
        aria-expanded={open}
        onClick={toggle}
        className={cn(
          'tap flex w-full items-start gap-2 rounded-sm px-3 py-2.5 text-left',
          'transition-colors duration-100 ease-station hover:bg-panel-2',
        )}
      >
        <span className="num shrink-0 text-xs leading-snug text-ink-muted">
          {String(index + 1).padStart(2, '0')}
        </span>
        <span className="flex min-w-0 flex-1 flex-col gap-1">
          <span className="text-sm leading-snug text-ink">{item.exercise.name_ru}</span>
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span
              className={cn(
                'num text-xs',
                isCardio && cardioTarget === EM_DASH ? 'text-ink-muted' : 'text-ink',
              )}
            >
              {scheme}
            </span>
            {isCardio ? (
              <span className="mark text-ink-muted">кардио</span>
            ) : draft.targetRir !== null ? (
              <span className="mark text-ink-muted">запас {draft.targetRir}</span>
            ) : null}
          </span>
        </span>
        <ChevronDown
          size={16}
          aria-hidden
          className={cn(
            'mt-0.5 shrink-0 text-ink-muted transition-transform duration-100 ease-station',
            open && 'rotate-180',
          )}
        />
      </button>

      {open ? (
        <div className="border-t border-edge/60">
          {/* Оснащение и порядок живут в раскрытой строке: в свёрнутом списке
              три клавиши по 44px съедали бы место у названия. */}
          <div className="flex items-center gap-2 py-1.5 pr-2 pl-3">
            <p className="mark flex min-w-0 flex-1 items-center gap-1.5 text-ink-muted">
              {isCardio ? <Timer size={12} aria-hidden /> : null}
              <span className="truncate">
                {isCardio ? 'кардио' : equipmentLabelRu(item.exercise.equipment)}
              </span>
            </p>
            <div className="flex shrink-0 items-center gap-1">
              <IconButton
                label="переместить выше"
                disabled={!canMoveUp}
                onClick={() => onMove('up')}
              >
                <ChevronUp size={18} aria-hidden />
              </IconButton>
              <IconButton
                label="переместить ниже"
                disabled={!canMoveDown}
                onClick={() => onMove('down')}
              >
                <ChevronDown size={18} aria-hidden />
              </IconButton>
              <IconButton
                label="убрать упражнение"
                danger
                onClick={() => setConfirmingDelete((prev) => !prev)}
              >
                <Trash2 size={16} aria-hidden />
              </IconButton>
            </div>
          </div>

          {confirmingDelete ? (
            // Подтверждение инлайновое: модалок в приложении нет.
            <div className="mb-1 flex items-center gap-2 border-y border-stamp/60 bg-stamp/10 px-3 py-2.5">
              <span className="flex-1 text-sm text-ink">Убрать упражнение из дня?</span>
              <Button size="sm" variant="danger" onClick={onDelete}>
                Убрать
              </Button>
              <Button size="sm" variant="ghost" onClick={() => setConfirmingDelete(false)}>
                Отмена
              </Button>
            </div>
          ) : null}

          <div className="grid gap-3 px-3 pt-1 pb-3">
            <Control label="Подходы">
              <NumberStepper
                value={draft.targetSets}
                onChange={(value) => patchDraft({ targetSets: value })}
                step={1}
                min={SETS_MIN}
                max={SETS_MAX}
                precision={0}
                aria-label="целевые подходы"
              />
            </Control>

            {isCardio ? (
              <>
                <Control label="Время">
                  <DurationStepper
                    valueSec={draft.durationSec}
                    onChange={(value) => patchDraft({ durationSec: value })}
                    stepSec={30}
                    aria-label="целевое время"
                  />
                </Control>
                <Control label="Дистанция, км" hint="необязательно">
                  <NumberStepper
                    value={draft.distanceM === null ? null : draft.distanceM / 1000}
                    onChange={(value) =>
                      patchDraft({ distanceM: value === null ? null : Math.round(value * 1000) })
                    }
                    step={0.1}
                    min={0}
                    max={MAX_DISTANCE_M / 1000}
                    precision={1}
                    unit="км"
                    aria-label="целевая дистанция"
                  />
                </Control>
              </>
            ) : (
              <>
                <Control label="Повторы" hint="от – до">
                  {/* Пара в одну строку: клавиши sm, иначе на 375px показание
                      не влезает в пластину. */}
                  <div className="flex items-center gap-1.5">
                    <div className="min-w-0 flex-1">
                      <NumberStepper
                        value={draft.repMin}
                        onChange={setRepMin}
                        step={1}
                        min={REPS_MIN}
                        max={REPS_MAX}
                        precision={0}
                        size="sm"
                        aria-label="повторов от"
                      />
                    </div>
                    <span aria-hidden className="num text-sm text-ink-muted">
                      –
                    </span>
                    <div className="min-w-0 flex-1">
                      <NumberStepper
                        value={draft.repMax}
                        onChange={setRepMax}
                        step={1}
                        min={REPS_MIN}
                        max={REPS_MAX}
                        precision={0}
                        size="sm"
                        aria-label="повторов до"
                      />
                    </div>
                  </div>
                </Control>
                <Control label="Целевой запас">
                  <RirStepper
                    value={draft.targetRir}
                    onChange={(value) => patchDraft({ targetRir: value })}
                  />
                </Control>
              </>
            )}

            <p className="text-xs text-ink-muted">
              {memory ? (
                <>
                  в прошлый раз: <span className="num text-ink">{memory}</span>
                </>
              ) : (
                'ещё не выполнялось'
              )}
            </p>
          </div>
        </div>
      ) : null}

      {dirty ? (
        // Полоса видна и на свёрнутой строке: пока она здесь, цели в базе прежние.
        <div className="flex items-center gap-2 border-t border-stamp/60 bg-stamp/10 px-3 py-2.5">
          <span className="mark flex-1 text-stamp-lit">не сохранено</span>
          <Button size="sm" onClick={save}>
            <Check size={15} strokeWidth={2.5} aria-hidden />
            Сохранить
          </Button>
          <Button size="sm" variant="ghost" onClick={() => setEdit(null)}>
            Отмена
          </Button>
        </div>
      ) : null}
    </li>
  )
}

function Control({
  label,
  hint,
  children,
}: {
  label: string
  hint?: string
  children: ReactNode
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <span className="mark text-ink-muted">
        {label}
        {hint ? (
          <span className="font-sans normal-case tracking-normal text-ink-muted/70"> · {hint}</span>
        ) : null}
      </span>
      {children}
    </div>
  )
}

function IconButton({
  label,
  onClick,
  disabled,
  danger,
  children,
}: {
  label: string
  onClick: () => void
  disabled?: boolean
  danger?: boolean
  children: ReactNode
}) {
  return (
    <button
      type="button"
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
      className={cn(
        'tap grid h-11 w-11 place-items-center rounded-sm border border-edge',
        'transition-colors duration-100 ease-station',
        disabled
          ? 'border-edge/50 text-ink-muted/40'
          : danger
            ? 'text-ink-muted hover:border-stamp/60 hover:text-stamp-lit'
            : 'text-ink-muted hover:border-ink-muted/50 hover:text-ink',
      )}
    >
      {children}
    </button>
  )
}
