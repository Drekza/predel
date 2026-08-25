import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@/components/ui'
import { cn } from '@/lib/cn'
import { formatVolume, pluralRu } from '@/lib/format'
import { DEFAULT_WEIGHT_STEP_KG } from '@/lib/constants'
import type { SetPatch } from '@/lib/offline/types'
import type { PendingWorkoutSet, SessionExerciseView, SetDraft, SetDraftFilled } from '@/types/domain'

import { SetInputBar } from './SetInputBar'
import { SetRow } from './SetRow'
import { draftForExercise, setVolumeKg, targetLine, type SetLike } from './prefill'

type ExerciseBlockProps = {
  view: SessionExerciseView
  /** Последний подход этого упражнения из истории — третий эшелон предзаполнения. */
  historySet?: SetLike | null
  onLog: (view: SessionExerciseView, draft: SetDraftFilled) => void
  onUpdateSet: (set: PendingWorkoutSet, patch: SetPatch) => void
  onDeleteSet: (set: PendingWorkoutSet) => void
  /** Убрать упражнение из тренировки вместе с его подходами. */
  onRemove: (view: SessionExerciseView) => void
  disabled?: boolean
}

/**
 * Блок одного упражнения дня: цель, уже записанные подходы, строка ввода.
 * Все блоки видны сразу — никакого пошагового визарда (спека 9.2, пункт 1).
 */
export function ExerciseBlock({
  view,
  historySet,
  onLog,
  onUpdateSet,
  onDeleteSet,
  onRemove,
  disabled = false,
}: ExerciseBlockProps) {
  const isCardio = view.kind === 'cardio'

  // Подтверждение удаления упражнения — инлайновое, модалок в тренировке нет.
  const [askRemove, setAskRemove] = useState(false)

  // Черновик пересобирается, когда меняется число подходов: следующий подход
  // предзаполняется предыдущим. Пока пользователь крутит степперы — не трогаем:
  // запрос истории приходит позже готового экрана, и без флага «трогали»
  // он затирал бы уже набранные вес и повторы.
  const signature = `${view.sets.length}`
  const historyMark = historySet ? 'h' : '-'
  const [state, setState] = useState(() => ({
    signature,
    historyMark,
    dirty: false,
    draft: draftForExercise(view, historySet),
  }))
  if (state.signature !== signature || (!state.dirty && state.historyMark !== historyMark)) {
    setState({
      signature,
      historyMark,
      dirty: false,
      draft: draftForExercise(view, historySet),
    })
  }

  const setDraft = (draft: SetDraft) => setState((prev) => ({ ...prev, draft, dirty: true }))

  const doneSets = view.sets.length
  const volumeKg = view.sets.reduce((sum, set) => sum + setVolumeKg(set), 0)

  // Цель по подходам закрыта — строка ввода складывается в одну кнопку.
  // «Добавить подход» раскрывает её обратно и до конца блока не прячет.
  // У внепланового упражнения цели нет, поэтому строка открыта всегда.
  const [extraOpen, setExtraOpen] = useState(false)
  const showBar = doneSets < view.targetSets || extraOpen || view.programItemId === null

  return (
    <section
      className={cn(
        'flex flex-col gap-2.5 rounded-lg px-3 pt-3 pb-3',
        // Кардио — разминка, а не основная работа: корпус тише, заголовок глуше.
        isCardio ? 'border border-edge/60 bg-panel/60' : 'bezel bg-panel',
      )}
    >
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0 flex-1">
          <h2
            className={cn(
              'truncate text-[0.9375rem] leading-tight font-semibold',
              isCardio ? 'text-ink-muted' : 'text-ink',
            )}
          >
            {view.exercise.name_ru}
          </h2>
          <p className="mark mt-1.5 text-ink-muted">{targetLine(view)}</p>
        </div>

        <div className="flex shrink-0 items-start gap-1">
          <div className="flex flex-col items-end gap-1.5">
            {/* Счётчик поверенных подходов стоит на пластине — как отпечатанный. */}
            <span className="plate num rounded-xs px-2 py-0.5 text-sm leading-tight">
              {doneSets}
              {/* «2/0» у внепланового читалось бы как перевыполненный ноль. */}
              {view.programItemId !== null ? (
                <span className="text-plate-muted">/{view.targetSets}</span>
              ) : null}
            </span>
            {isCardio ? <span className="mark text-ink-muted">разминка</span> : null}
            {!isCardio && volumeKg > 0 ? (
              <span className="num text-xs text-ink-muted">{formatVolume(volumeKg)}</span>
            ) : null}
          </div>
          <button
            type="button"
            aria-label={`Убрать упражнение ${view.exercise.name_ru}`}
            disabled={disabled}
            onClick={() => setAskRemove((prev) => !prev)}
            className="tap -mt-2.5 -mr-1.5 grid h-11 w-11 place-items-center rounded-sm text-ink-muted/70 transition-colors duration-100 ease-station hover:text-stamp"
          >
            <Trash2 size={15} aria-hidden />
          </button>
        </div>
      </header>

      {askRemove ? (
        <div className="flex items-center gap-2 rounded-sm border-l-2 border-stamp bg-stamp/10 py-1.5 pr-1.5 pl-3">
          <span className="flex-1 text-sm leading-snug text-ink">
            {doneSets > 0
              ? // Подходы уходят вместе с упражнением — об этом говорим прямо.
                `Убрать вместе с ${doneSets} ${
                  isCardio
                    ? pluralRu(doneSets, 'отрезком', 'отрезками', 'отрезками')
                    : pluralRu(doneSets, 'подходом', 'подходами', 'подходами')
                }?`
              : 'Убрать из тренировки?'}
          </span>
          <Button size="sm" variant="ghost" onClick={() => setAskRemove(false)}>
            Отмена
          </Button>
          <Button size="sm" variant="danger" onClick={() => onRemove(view)}>
            Убрать
          </Button>
        </div>
      ) : null}

      {view.sets.length > 0 ? (
        // Общий «журнал»: строки-записи без собственных корпусов. Вертикаль
        // экрана принадлежит вводу, а не архиву сделанного.
        <ul className="recess divide-y divide-edge/40 overflow-hidden rounded-sm">
          {view.sets.map((set, index) => (
            <SetRow
              key={set.client_id}
              set={set}
              index={index + 1}
              targetRir={view.targetRir}
              weightStepKg={view.exercise.weight_step_kg || DEFAULT_WEIGHT_STEP_KG}
              onSave={(patch) => onUpdateSet(set, patch)}
              onDelete={() => onDeleteSet(set)}
            />
          ))}
        </ul>
      ) : null}

      {showBar ? (
        <SetInputBar
          draft={state.draft}
          onChange={setDraft}
          onSubmit={(draft) => onLog(view, draft)}
          weightStepKg={view.exercise.weight_step_kg || DEFAULT_WEIGHT_STEP_KG}
          targetRir={view.targetRir}
          disabled={disabled}
        />
      ) : (
        // Цель выполнена — строка ввода складывается: блок перестаёт занимать
        // экран, но сверхплановый подход в одном тапе.
        <Button
          variant="outline"
          size="sm"
          fullWidth
          disabled={disabled}
          onClick={() => setExtraOpen(true)}
        >
          <Plus size={15} aria-hidden />
          {isCardio ? 'Добавить отрезок' : 'Добавить подход'}
        </Button>
      )}
    </section>
  )
}
