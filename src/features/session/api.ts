/**
 * Данные экрана тренировки.
 *
 * Два правила, которым подчинён весь файл:
 *  1. Компоненты не трогают supabase напрямую — только эти хуки.
 *  2. Запись подхода НИКОГДА не идёт в сеть напрямую. Она кладётся в
 *     офлайн-очередь (localStorage) и оттуда уходит на сервер. Список на
 *     экране — это серверные строки плюс наложенная очередь, поэтому
 *     обновление с сервера физически не может стереть неотправленный подход,
 *     а перезагрузка страницы посреди тренировки его не теряет.
 *
 * Запросы намеренно плоские (без вложенных select'ов PostgREST): схема
 * описана типом вручную, и разбор вложенных строк запроса опирался бы на
 * вывод типов, который легко разъезжается. Несколько маленьких запросов
 * надёжнее одного умного.
 *
 * Фильтрации по profile_id здесь нет — её делает RLS (спека 10.2), поэтому
 * фича не зависит от того, как устроен модуль авторизации.
 */

import { useCallback, useMemo } from 'react'
import {
  useInfiniteQuery,
  useMutation,
  useQuery,
  useQueryClient,
  type UseMutationResult,
} from '@tanstack/react-query'

import { parseDateKey } from '@/lib/format'
import { qk } from '@/lib/keys'
import { supabase } from '@/lib/supabase'
import { newUuid } from '@/lib/uuid'
import { enqueue, getQueuedOps, useOfflineQueue } from '@/lib/offline/queue'
import { registerOfflineExecutors } from '@/lib/offline/executors'
import type { SetPatch } from '@/lib/offline/types'
import type {
  Exercise,
  ExerciseKind,
  PendingWorkoutSet,
  Program,
  ProgramDay,
  ProgramItem,
  Session,
  SessionExerciseView,
  SessionState,
  SessionTotals,
  SetDraftFilled,
  WorkoutSet,
} from '@/types/domain'

import {
  computeSessionTotals,
  hasQueuedFinish,
  mergeQueuedSets,
  type SetLike,
} from './prefill'
import { detectStagnation, type StagnationInsight, type StagnationPoint } from './stagnation'
import {
  addSkippedExercise,
  clearSessionExtras,
  removeExtraExercise,
  useSessionExtras,
  useSessionSkipped,
} from './extras'

// --- Общее -----------------------------------------------------------------

const HISTORY_PAGE_SIZE = 10
/** Сколько прошлых подходов тянуть, чтобы найти последний по каждому упражнению. */
const HISTORY_SET_LOOKUP_LIMIT = 300

function unwrap<T>(result: { data: T | null; error: unknown }): T {
  if (result.error) throw result.error
  return (result.data ?? null) as T
}

/** rpc может вернуть строку или массив из одной строки — принимаем оба вида. */
function firstRow<T>(data: unknown): T | null {
  if (Array.isArray(data)) return (data[0] ?? null) as T | null
  return (data ?? null) as T | null
}

function nowIso(): string {
  return new Date().toISOString()
}

// --- Исполнители очереди ---------------------------------------------------

// Реальная отправка операций живёт в src/lib/offline/executors.ts —
// одно место на всё приложение. Регистрация идемпотентна.
registerOfflineExecutors()

// --- Активная программа (главный экран) ------------------------------------

export type ProgramDayCard = {
  day: ProgramDay
  exerciseCount: number
  strengthSetCount: number
  /** Когда этот день выполнялся последний раз. */
  lastSessionAt: string | null
}

export type ActiveProgramView = {
  program: Program
  days: ProgramDayCard[]
}

/**
 * Ключ производный от qk.programs(): инвалидация программ подхватит и его,
 * но форма данных своя, поэтому кэш не конфликтует со списком программ.
 */
const activeProgramKey = () => [...qk.programs(), 'active-with-days'] as const

export function useActiveProgram() {
  return useQuery({
    queryKey: activeProgramKey(),
    queryFn: async (): Promise<ActiveProgramView | null> => {
      const programs = unwrap(
        await supabase.from('programs').select('*').eq('is_active', true).limit(1),
      ) as Program[] | null
      const program = programs?.[0]
      if (!program) return null

      const days = (unwrap(
        await supabase
          .from('program_days')
          .select('*')
          .eq('program_id', program.id)
          .order('order_index', { ascending: true }),
      ) ?? []) as ProgramDay[]

      if (days.length === 0) return { program, days: [] }

      const dayIds = days.map((day) => day.id)

      const items = (unwrap(
        await supabase
          .from('program_items')
          .select('id, program_day_id, target_sets, exercise_id')
          .in('program_day_id', dayIds),
      ) ?? []) as Array<Pick<ProgramItem, 'id' | 'program_day_id' | 'target_sets' | 'exercise_id'>>

      // Вид упражнения нужен, чтобы кардио не попало в счётчик подходов:
      // оно не даёт ни очков, ни тоннажа и не считается в прогрессе тренировки.
      const itemExerciseIds = [...new Set(items.map((item) => item.exercise_id))]
      const kinds =
        itemExerciseIds.length > 0
          ? ((unwrap(
              await supabase.from('exercises').select('id, kind').in('id', itemExerciseIds),
            ) ?? []) as Array<Pick<Exercise, 'id' | 'kind'>>)
          : []
      const kindById = new Map(kinds.map((exercise) => [exercise.id, exercise.kind]))

      // Когда каждый день выполнялся последний раз.
      const past = (unwrap(
        await supabase
          .from('sessions')
          .select('program_day_id, started_at')
          .eq('state', 'finished')
          .in('program_day_id', dayIds)
          .order('started_at', { ascending: false })
          .limit(120),
      ) ?? []) as Array<Pick<Session, 'program_day_id' | 'started_at'>>

      const lastByDay = new Map<string, string>()
      for (const row of past) {
        if (!row.program_day_id) continue
        if (!lastByDay.has(row.program_day_id)) lastByDay.set(row.program_day_id, row.started_at)
      }

      const cards: ProgramDayCard[] = days.map((day) => {
        const dayItems = items.filter((item) => item.program_day_id === day.id)
        return {
          day,
          exerciseCount: dayItems.length,
          strengthSetCount: dayItems.reduce(
            (sum, item) =>
              kindById.get(item.exercise_id) === 'cardio' ? sum : sum + (item.target_sets ?? 0),
            0,
          ),
          lastSessionAt: lastByDay.get(day.id) ?? null,
        }
      })

      return { program, days: cards }
    },
  })
}

// --- Активная сессия -------------------------------------------------------

/**
 * Незавершённая сессия пользователя. Если её закрытие уже лежит в очереди,
 * считаем сессию закрытой: иначе экран будет звать «продолжить» тренировку,
 * которую пользователь только что завершил в офлайне.
 */
export function useActiveSession() {
  const query = useQuery({
    queryKey: qk.activeSession(),
    queryFn: async (): Promise<Session | null> => {
      const rows = (unwrap(
        await supabase
          .from('sessions')
          .select('*')
          .eq('state', 'active')
          .order('started_at', { ascending: false })
          .limit(1),
      ) ?? []) as Session[]
      return rows[0] ?? null
    },
    staleTime: 10_000,
  })

  // Подписка на очередь: компонент перерисуется, когда операция добавится или уйдёт.
  useOfflineQueue()
  const ops = getQueuedOps()

  const session = query.data ?? null
  const finishing = session ? hasQueuedFinish(ops, session.id) : false

  return { ...query, data: finishing ? null : session, finishing }
}

export function useStartSession(): UseMutationResult<Session, unknown, string | null> {
  const client = useQueryClient()

  return useMutation({
    mutationFn: async (programDayId: string | null): Promise<Session> => {
      const { data, error } = await supabase.rpc('start_session', {
        p_program_day_id: programDayId,
      })
      if (error) throw error
      const session = firstRow<Session>(data)
      if (!session) throw new Error('Сервер не вернул тренировку')
      return session
    },
    onSuccess: (session) => {
      client.setQueryData(qk.activeSession(), session)
      void client.invalidateQueries({ queryKey: qk.sessions() })
    },
  })
}

// --- Одна сессия -----------------------------------------------------------

export type SessionPlan = {
  session: Session
  day: ProgramDay | null
  items: Array<ProgramItem & { exercise: Exercise }>
}

/** Сессия вместе с планом дня: пункты программы и их упражнения. */
export function useSession(sessionId: string | undefined) {
  return useQuery({
    queryKey: qk.session(sessionId ?? 'none'),
    enabled: Boolean(sessionId),
    queryFn: async (): Promise<SessionPlan | null> => {
      if (!sessionId) return null

      const sessions = (unwrap(
        await supabase.from('sessions').select('*').eq('id', sessionId).limit(1),
      ) ?? []) as Session[]
      const session = sessions[0]
      if (!session) return null

      if (!session.program_day_id) return { session, day: null, items: [] }

      const days = (unwrap(
        await supabase
          .from('program_days')
          .select('*')
          .eq('id', session.program_day_id)
          .limit(1),
      ) ?? []) as ProgramDay[]

      const items = (unwrap(
        await supabase
          .from('program_items')
          .select('*')
          .eq('program_day_id', session.program_day_id)
          .order('order_index', { ascending: true }),
      ) ?? []) as ProgramItem[]

      if (items.length === 0) return { session, day: days[0] ?? null, items: [] }

      const exercises = (unwrap(
        await supabase
          .from('exercises')
          .select('*')
          .in(
            'id',
            items.map((item) => item.exercise_id),
          ),
      ) ?? []) as Exercise[]

      const byId = new Map(exercises.map((exercise) => [exercise.id, exercise]))
      const withExercise = items.flatMap((item) => {
        const exercise = byId.get(item.exercise_id)
        // Упражнение могло исчезнуть — пункт без него показать нечем.
        return exercise ? [{ ...item, exercise }] : []
      })

      return { session, day: days[0] ?? null, items: withExercise }
    },
  })
}

/** Подтверждённые сервером подходы сессии. */
export function useSessionSets(sessionId: string | undefined) {
  return useQuery({
    queryKey: qk.sessionSets(sessionId ?? 'none'),
    enabled: Boolean(sessionId),
    queryFn: async (): Promise<WorkoutSet[]> => {
      if (!sessionId) return []
      return (unwrap(
        await supabase
          .from('sets')
          .select('*')
          .eq('session_id', sessionId)
          .order('logged_at', { ascending: true }),
      ) ?? []) as WorkoutSet[]
    },
    staleTime: 5_000,
  })
}

/**
 * Последний силовой подход по каждому упражнению за пределами текущей сессии.
 * Нужен только как третий эшелон предзаполнения, когда у пункта программы
 * ещё нет памяти (спека 9.2, пункт 2).
 */
export function useExerciseHistory(exerciseIds: string[], excludeSessionId?: string) {
  const ids = useMemo(() => [...new Set(exerciseIds)].sort(), [exerciseIds])

  return useQuery({
    queryKey: [...qk.exercises(), 'last-sets', ids],
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Record<string, SetLike>> => {
      let request = supabase
        .from('sets')
        .select('exercise_id, kind, weight_kg, reps, rir, duration_sec, distance_m, logged_at')
        .in('exercise_id', ids)
        .eq('kind', 'strength')
        .order('logged_at', { ascending: false })
        .limit(HISTORY_SET_LOOKUP_LIMIT)

      if (excludeSessionId) request = request.neq('session_id', excludeSessionId)

      const rows = (unwrap(await request) ?? []) as Array<SetLike & { exercise_id: string }>

      const latest: Record<string, SetLike> = {}
      for (const row of rows) {
        // Строки отсортированы по убыванию времени — первая встреча и есть последняя.
        if (!(row.exercise_id in latest)) latest[row.exercise_id] = row
      }
      return latest
    },
  })
}

/**
 * Все силовые подходы ПРОШЛОЙ сессии по каждому упражнению — сырьё для
 * движка прогрессии (спека 4.1): исходы «повторы выросли/упали» сравнивают
 * текущую сессию с прошлой на том же весе, одного последнего подхода мало.
 */
export function usePreviousExerciseSets(exerciseIds: string[], excludeSessionId?: string) {
  const ids = useMemo(() => [...new Set(exerciseIds)].sort(), [exerciseIds])

  return useQuery({
    queryKey: [...qk.exercises(), 'previous-session-sets', ids, excludeSessionId ?? ''],
    enabled: ids.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Record<string, SetLike[]>> => {
      let request = supabase
        .from('sets')
        .select('exercise_id, session_id, kind, weight_kg, reps, rir, duration_sec, distance_m')
        .in('exercise_id', ids)
        .eq('kind', 'strength')
        .order('logged_at', { ascending: false })
        .limit(HISTORY_SET_LOOKUP_LIMIT)

      if (excludeSessionId) request = request.neq('session_id', excludeSessionId)

      const rows = (unwrap(await request) ?? []) as Array<
        SetLike & { exercise_id: string; session_id: string }
      >

      // Строки идут от новых к старым: первая сессия каждого упражнения и есть
      // его прошлая, всё из более ранних сессий отбрасывается.
      const lastSession = new Map<string, string>()
      const grouped: Record<string, SetLike[]> = {}
      for (const row of rows) {
        const chosen = lastSession.get(row.exercise_id)
        if (chosen === undefined) lastSession.set(row.exercise_id, row.session_id)
        else if (chosen !== row.session_id) continue
        ;(grouped[row.exercise_id] ??= []).push(row)
      }
      // Внутри сессии — обратно в порядок логирования.
      for (const list of Object.values(grouped)) list.reverse()
      return grouped
    },
  })
}

/**
 * Упражнения по списку id — для внеплановых упражнений сессии:
 * у них нет пункта программы, и полные строки надо дотянуть отдельно.
 */
function useExercisesByIds(ids: readonly string[]) {
  const sorted = useMemo(() => [...new Set(ids)].sort(), [ids])

  return useQuery({
    queryKey: [...qk.exercises(), 'by-ids', sorted],
    enabled: sorted.length > 0,
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<Exercise[]> => {
      if (sorted.length === 0) return []
      return (unwrap(
        await supabase.from('exercises').select('*').in('id', sorted),
      ) ?? []) as Exercise[]
    },
  })
}

// --- Сводная доска сессии --------------------------------------------------

export type SessionBoard = {
  session: Session | null
  day: ProgramDay | null
  views: SessionExerciseView[]
  /** Все подходы сессии с наложенной очередью, в порядке логирования. */
  sets: PendingWorkoutSet[]
  totals: SessionTotals
  history: Record<string, SetLike>
  loading: boolean
  error: unknown
  /** Есть ли неотправленные операции по этой сессии. */
  pending: number
}

/**
 * Всё, что нужно экрану логирования, одним объектом.
 * Здесь сходятся план дня, серверные подходы и офлайн-очередь.
 */
export function useSessionBoard(sessionId: string | undefined): SessionBoard {
  const planQuery = useSession(sessionId)
  const setsQuery = useSessionSets(sessionId)

  const plan = planQuery.data ?? null

  // Подписка на очередь: любое изменение перерисует экран.
  useOfflineQueue()
  const ops = getQueuedOps()

  const serverSets = setsQuery.data
  const sets = useMemo(
    () => (sessionId ? mergeQueuedSets(serverSets ?? [], ops, sessionId) : []),
    [serverSets, ops, sessionId],
  )

  // Внеплановые упражнения: выбранные на тренировке (extras) плюс те, по
  // которым уже есть подходы вне плана дня — вторые переживают любой сброс
  // локального списка, потому что восстанавливаются из самих sets.
  const extras = useSessionExtras(sessionId)
  // Убранные с этой тренировки плановые упражнения: план дня их не считает.
  const skipped = useSessionSkipped(sessionId)
  const adhocIds = useMemo(() => {
    const planned = new Set((plan?.items ?? []).map((item) => item.exercise_id))
    const hidden = new Set(skipped)
    const ids: string[] = []
    for (const id of extras) {
      if (!planned.has(id) && !hidden.has(id) && !ids.includes(id)) ids.push(id)
    }
    for (const set of sets) {
      if (!planned.has(set.exercise_id) && !hidden.has(set.exercise_id) &&
          !ids.includes(set.exercise_id)) {
        ids.push(set.exercise_id)
      }
    }
    return ids
  }, [plan, extras, skipped, sets])
  const adhocQuery = useExercisesByIds(adhocIds)

  const exerciseIds = useMemo(
    () => [...(plan?.items ?? []).map((item) => item.exercise_id), ...adhocIds],
    [plan, adhocIds],
  )
  const historyQuery = useExerciseHistory(exerciseIds, sessionId)

  const views = useMemo<SessionExerciseView[]>(() => {
    if (!plan) return []
    const byExercise = new Map<string, PendingWorkoutSet[]>()
    for (const set of sets) {
      const list = byExercise.get(set.exercise_id)
      if (list) list.push(set)
      else byExercise.set(set.exercise_id, [set])
    }

    // Убранные упражнения выпадают из плана вместе с целями: прогресс дня
    // и предупреждение «без единого подхода» их больше не считают.
    const hidden = new Set(skipped)
    const planned = plan.items
      .filter((item) => !hidden.has(item.exercise_id))
      .map<SessionExerciseView>((item) => ({
        programItemId: item.id,
        exercise: item.exercise,
        kind: item.exercise.kind,
        orderIndex: item.order_index,
        targetSets: item.target_sets,
        repMin: item.rep_min,
        repMax: item.rep_max,
        targetRir: item.target_rir,
        targetDurationSec: item.target_duration_sec,
        targetDistanceM: item.target_distance_m,
        weightStepKg: item.exercise.weight_step_kg,
        lastWeightKg: item.last_weight_kg,
        lastReps: item.last_reps,
        lastDurationSec: item.last_duration_sec,
        lastDistanceM: item.last_distance_m,
        sets: byExercise.get(item.exercise_id) ?? [],
      }))

    // Внеплановые — после плана, в порядке добавления. Без целей: у них нет
    // пункта программы, а значит ни плановых подходов, ни памяти прошлого раза.
    const adhocById = new Map((adhocQuery.data ?? []).map((exercise) => [exercise.id, exercise]))
    const adhoc = adhocIds.flatMap<SessionExerciseView>((id, index) => {
      const exercise = adhocById.get(id)
      if (!exercise) return [] // строка упражнения ещё едет с сервера
      return [
        {
          programItemId: null,
          exercise,
          kind: exercise.kind,
          orderIndex: plan.items.length + index,
          targetSets: 0,
          repMin: null,
          repMax: null,
          targetRir: null,
          targetDurationSec: null,
          targetDistanceM: null,
          weightStepKg: exercise.weight_step_kg,
          lastWeightKg: null,
          lastReps: null,
          lastDurationSec: null,
          lastDistanceM: null,
          sets: byExercise.get(id) ?? [],
        },
      ]
    })

    return [...planned, ...adhoc]
  }, [plan, sets, skipped, adhocIds, adhocQuery.data])

  const totals = useMemo(
    () =>
      computeSessionTotals(sets, {
        startedAt: plan?.session.started_at ?? null,
        finishedAt: plan?.session.finished_at ?? null,
      }),
    [sets, plan],
  )

  const pending = useMemo(
    () =>
      sessionId
        ? ops.filter((op) => op.payload.sessionId === sessionId && op.status !== 'failed').length
        : 0,
    [ops, sessionId],
  )

  return {
    session: plan?.session ?? null,
    day: plan?.day ?? null,
    views,
    sets,
    totals,
    history: historyQuery.data ?? {},
    loading: planQuery.isPending || setsQuery.isPending,
    error: planQuery.error ?? setsQuery.error,
    pending,
  }
}

// --- Мутации подходов ------------------------------------------------------

export type LogSetVars = {
  sessionId: string
  exerciseId: string
  programItemId: string | null
  orderIndex: number
  draft: SetDraftFilled
}

function draftToFields(draft: SetDraftFilled): {
  kind: ExerciseKind
  weightKg: number | null
  reps: number | null
  rir: number | null
  durationSec: number | null
  distanceM: number | null
} {
  if (draft.kind === 'cardio') {
    return {
      kind: 'cardio',
      weightKg: null,
      reps: null,
      rir: null,
      durationSec: draft.durationSec,
      distanceM: draft.distanceM,
    }
  }
  return {
    kind: 'strength',
    weightKg: draft.weightKg,
    reps: draft.reps,
    rir: draft.rir,
    durationSec: null,
    distanceM: null,
  }
}

/**
 * Записать подход. Возвращает client_id мгновенно: строка появляется на экране
 * из очереди, не дожидаясь сети. Потерять подход нельзя (спека 10.4).
 */
export function useLogSet(): UseMutationResult<string, unknown, LogSetVars> {
  return useMutation({
    mutationFn: async (vars: LogSetVars): Promise<string> => {
      const clientId = newUuid()
      enqueue({
        kind: 'log_set',
        id: clientId,
        payload: {
          sessionId: vars.sessionId,
          clientId,
          exerciseId: vars.exerciseId,
          programItemId: vars.programItemId,
          orderIndex: vars.orderIndex,
          ...draftToFields(vars.draft),
          // Время нажатия кнопки, а не момента отправки: таймер отдыха врать не должен.
          loggedAt: nowIso(),
        },
      })
      return clientId
    },
  })
}

export type UpdateSetVars = {
  sessionId: string
  clientId: string
  setId: string | null
  patch: SetPatch
}

export function useUpdateSet(): UseMutationResult<void, unknown, UpdateSetVars> {
  return useMutation({
    mutationFn: async (vars: UpdateSetVars): Promise<void> => {
      enqueue({
        kind: 'update_set',
        payload: {
          sessionId: vars.sessionId,
          setId: vars.setId,
          clientId: vars.clientId,
          patch: vars.patch,
        },
      })
    },
  })
}

export type DeleteSetVars = {
  sessionId: string
  clientId: string
  setId: string | null
}

export function useDeleteSet(): UseMutationResult<void, unknown, DeleteSetVars> {
  return useMutation({
    mutationFn: async (vars: DeleteSetVars): Promise<void> => {
      enqueue({
        kind: 'delete_set',
        payload: { sessionId: vars.sessionId, setId: vars.setId, clientId: vars.clientId },
      })
    },
  })
}

export type RemoveExerciseVars = {
  sessionId: string
  exerciseId: string
  /** null — внеплановое упражнение, id — пункт программы дня. */
  programItemId: string | null
  /** Подходы упражнения в этой сессии — уходят в очередь на удаление. */
  sets: readonly PendingWorkoutSet[]
}

/**
 * Убрать упражнение из идущей тренировки вместе с его подходами.
 *
 * Подходы удаляются через очередь, как и поодиночке. Само упражнение:
 * плановое — помечается убранным в локальном списке сессии (программа не
 * трогается, на следующей тренировке оно на месте), внеплановое — снимается
 * из extras; без подходов из sets ему воскреснуть не из чего.
 */
export function useRemoveExercise(): UseMutationResult<void, unknown, RemoveExerciseVars> {
  return useMutation({
    mutationFn: async (vars: RemoveExerciseVars): Promise<void> => {
      for (const set of vars.sets) {
        enqueue({
          kind: 'delete_set',
          payload: {
            sessionId: vars.sessionId,
            setId: set.pending ? null : set.id,
            clientId: set.client_id,
          },
        })
      }
      if (vars.programItemId !== null) addSkippedExercise(vars.sessionId, vars.exerciseId)
      else removeExtraExercise(vars.sessionId, vars.exerciseId)
    },
  })
}

// --- Завершение сессии -----------------------------------------------------

export type FinishSessionVars = {
  sessionId: string
  note?: string | null
}

/**
 * Закрытие сессии тоже идёт через очередь — и это принципиально:
 * FIFO гарантирует, что сервер посчитает итоги уже после того,
 * как доедут все подходы.
 */
function useCloseSession(state: Extract<SessionState, 'finished' | 'abandoned'>) {
  const client = useQueryClient()

  return useMutation({
    mutationFn: async (vars: FinishSessionVars): Promise<void> => {
      enqueue({
        kind: 'finish_session',
        payload: { sessionId: vars.sessionId, state, note: vars.note ?? null },
      })
    },
    onSuccess: (_data, vars) => {
      // Локально сессия закрыта сразу: экран не должен ждать сеть.
      clearSessionExtras(vars.sessionId)
      client.setQueryData(qk.activeSession(), null)
      client.setQueryData<SessionPlan | null>(qk.session(vars.sessionId), (previous) =>
        previous
          ? {
              ...previous,
              session: { ...previous.session, state, finished_at: nowIso() },
            }
          : previous,
      )
    },
  })
}

export function useFinishSession() {
  return useCloseSession('finished')
}

export function useAbandonSession() {
  return useCloseSession('abandoned')
}

// --- История ---------------------------------------------------------------

export type HistoryRow = {
  session: Session
  dayName: string | null
  totals: SessionTotals
}

export type HistoryPage = {
  rows: HistoryRow[]
  nextOffset: number | null
}

/** Завершённые тренировки постранично: «Показать ещё» вместо бесконечной ленты. */
export function useSessionsHistory() {
  return useInfiniteQuery({
    queryKey: [...qk.sessions(), 'history'] as const,
    initialPageParam: 0,
    getNextPageParam: (lastPage: HistoryPage) => lastPage.nextOffset,
    queryFn: async ({ pageParam }): Promise<HistoryPage> => {
      const offset = pageParam
      const sessions = (unwrap(
        await supabase
          .from('sessions')
          .select('*')
          .in('state', ['finished', 'abandoned'])
          .order('started_at', { ascending: false })
          .range(offset, offset + HISTORY_PAGE_SIZE - 1),
      ) ?? []) as Session[]

      if (sessions.length === 0) return { rows: [], nextOffset: null }

      const sessionIds = sessions.map((session) => session.id)
      const sets = (unwrap(
        await supabase
          .from('sets')
          .select('session_id, exercise_id, kind, weight_kg, reps, duration_sec, distance_m')
          .in('session_id', sessionIds),
      ) ?? []) as Array<SetLike & { session_id: string; exercise_id: string }>

      const dayIds = [
        ...new Set(
          sessions.flatMap((session) => (session.program_day_id ? [session.program_day_id] : [])),
        ),
      ]
      const days =
        dayIds.length > 0
          ? (((unwrap(await supabase.from('program_days').select('id, name').in('id', dayIds)) ??
              []) as Array<Pick<ProgramDay, 'id' | 'name'>>))
          : []
      const dayNames = new Map(days.map((day) => [day.id, day.name]))

      const setsBySession = new Map<string, Array<SetLike & { exercise_id: string }>>()
      for (const set of sets) {
        const list = setsBySession.get(set.session_id)
        if (list) list.push(set)
        else setsBySession.set(set.session_id, [set])
      }

      const rows: HistoryRow[] = sessions.map((session) => ({
        session,
        dayName: session.program_day_id
          ? (dayNames.get(session.program_day_id) ?? null)
          : null,
        totals: computeSessionTotals(setsBySession.get(session.id) ?? [], {
          startedAt: session.started_at,
          finishedAt: session.finished_at,
        }),
      }))

      return {
        rows,
        nextOffset: sessions.length < HISTORY_PAGE_SIZE ? null : offset + HISTORY_PAGE_SIZE,
      }
    },
  })
}

// --- Инсайты дневника: детектор застоя --------------------------------------

/** Окно анализа тренда — как окно e1rm_ref в game_config. */
const INSIGHT_WINDOW_DAYS = 90
/** Потолки выборки: новее — важнее, старый хвост можно отрезать. */
const INSIGHT_SESSION_LIMIT = 200
const INSIGHT_SET_LIMIT = 1500

export type StagnationCard = {
  exerciseId: string
  name: string
  insight: StagnationInsight
}

/**
 * Застой по упражнениям за последние 90 дней (спека 4.3).
 *
 * Берутся только завершённые сессии: активная тренировка и брошенные попытки
 * не должны портить тренд. e1rm читается из строк sets — его посчитал триггер
 * БД, клиент формулу не дублирует. Низ целевого диапазона берётся из активной
 * программы: по нему проверяется критерий «дважды не выполнен диапазон».
 */
export function useStagnationInsights() {
  return useQuery({
    queryKey: [...qk.sessions(), 'stagnation-insights'],
    staleTime: 5 * 60_000,
    queryFn: async (): Promise<StagnationCard[]> => {
      const fromIso = new Date(Date.now() - INSIGHT_WINDOW_DAYS * 86_400_000).toISOString()

      const sessions = (unwrap(
        await supabase
          .from('sessions')
          .select('id, started_at, state')
          .eq('state', 'finished')
          .gte('started_at', fromIso)
          .order('started_at', { ascending: false })
          .limit(INSIGHT_SESSION_LIMIT),
      ) ?? []) as Array<Pick<Session, 'id' | 'started_at' | 'state'>>
      if (sessions.length === 0) return []
      const startedAt = new Map(sessions.map((session) => [session.id, session.started_at]))

      type RawSet = SetLike & {
        session_id: string
        exercise_id: string
        e1rm: number | null
      }
      const sets = (unwrap(
        await supabase
          .from('sets')
          .select('session_id, exercise_id, kind, weight_kg, reps, rir, duration_sec, distance_m, e1rm')
          .eq('kind', 'strength')
          .gte('logged_at', fromIso)
          .order('logged_at', { ascending: false })
          .limit(INSIGHT_SET_LIMIT),
      ) ?? []) as RawSet[]

      // упражнение -> сессия -> подходы (только завершённых сессий)
      const byExercise = new Map<string, Map<string, StagnationPoint>>()
      for (const set of sets) {
        const at = startedAt.get(set.session_id)
        if (at === undefined) continue
        let perSession = byExercise.get(set.exercise_id)
        if (!perSession) {
          perSession = new Map()
          byExercise.set(set.exercise_id, perSession)
        }
        let point = perSession.get(set.session_id)
        if (!point) {
          point = { sessionId: set.session_id, startedAt: at, sets: [] }
          perSession.set(set.session_id, point)
        }
        point.sets.push(set)
      }
      if (byExercise.size === 0) return []

      // Низ диапазона — из активной программы (плоскими запросами, как всюду).
      const repMinByExercise = new Map<string, number>()
      const programs = (unwrap(
        await supabase.from('programs').select('id').eq('is_active', true).limit(1),
      ) ?? []) as Array<Pick<Program, 'id'>>
      if (programs[0]) {
        const days = (unwrap(
          await supabase.from('program_days').select('id').eq('program_id', programs[0].id),
        ) ?? []) as Array<Pick<ProgramDay, 'id'>>
        if (days.length > 0) {
          const items = (unwrap(
            await supabase
              .from('program_items')
              .select('exercise_id, rep_min')
              .in(
                'program_day_id',
                days.map((day) => day.id),
              ),
          ) ?? []) as Array<Pick<ProgramItem, 'exercise_id' | 'rep_min'>>
          for (const item of items) {
            // Упражнение может стоять в нескольких днях: берём самый строгий низ.
            if (item.rep_min === null) continue
            const known = repMinByExercise.get(item.exercise_id)
            if (known === undefined || item.rep_min < known) {
              repMinByExercise.set(item.exercise_id, item.rep_min)
            }
          }
        }
      }

      const insights: Array<{ exerciseId: string; insight: StagnationInsight }> = []
      for (const [exerciseId, perSession] of byExercise) {
        const insight = detectStagnation(
          [...perSession.values()],
          repMinByExercise.get(exerciseId) ?? null,
        )
        if (insight) insights.push({ exerciseId, insight })
      }
      if (insights.length === 0) return []

      const names = (unwrap(
        await supabase
          .from('exercises')
          .select('id, name_ru')
          .in(
            'id',
            insights.map((row) => row.exerciseId),
          ),
      ) ?? []) as Array<Pick<Exercise, 'id' | 'name_ru'>>
      const nameById = new Map(names.map((exercise) => [exercise.id, exercise.name_ru]))

      return insights
        .map((row) => ({
          exerciseId: row.exerciseId,
          name: nameById.get(row.exerciseId) ?? 'Упражнение',
          insight: row.insight,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, 'ru'))
    },
  })
}

// --- Экспорт истории за период --------------------------------------------

/** Страница выборки: PostgREST всё равно не отдаст больше ~1000 строк за раз. */
const EXPORT_PAGE_SIZE = 500
/**
 * Сколько сессий за раз спрашивать про подходы. Десять сессий — это сотни
 * строк максимум, потолок ответа PostgREST не задевается даже у марафонцев.
 */
const EXPORT_SET_CHUNK = 10

export type HistoryExportRange = {
  /** Границы периода датами «2026-07-01» (локальными); null — без границы. */
  fromKey: string | null
  toKey: string | null
}

/** Подход в экспорте: все поля строки плюс имя упражнения. */
export type HistoryExportSet = SetLike & {
  exercise_id: string
  logged_at: string
  /** name_ru упражнения; упражнение могло исчезнуть — тогда заглушка. */
  exerciseName: string
}

/** Строка истории с полным составом: подходы в порядке логирования. */
export type HistoryExportRow = HistoryRow & { sets: HistoryExportSet[] }

/**
 * Вся история за период одним списком — для экспорта таблицей.
 *
 * В отличие от useSessionsHistory здесь нет страниц: экспортируют период
 * целиком, поэтому сессии выбираются циклом до конца, а подходы — кусками
 * по нескольку сессий. Порядок хронологический: таблица читается как журнал.
 * Подходы возвращаются целиком, с именами упражнений: экспорт бывает и
 * сводкой по тренировкам, и полным журналом по подходам.
 */
export function useHistoryExport(range: HistoryExportRange, enabled: boolean) {
  return useQuery({
    queryKey: [...qk.sessions(), 'history-export', range.fromKey ?? '', range.toKey ?? ''],
    enabled,
    staleTime: 60_000,
    queryFn: async (): Promise<HistoryExportRow[]> => {
      const from = parseDateKey(range.fromKey)
      const to = parseDateKey(range.toKey)
      // Верхняя граница включительно: «по 24.08» значит весь день 24-го.
      const toExclusive = to
        ? new Date(to.getFullYear(), to.getMonth(), to.getDate() + 1)
        : null

      const sessions: Session[] = []
      for (let offset = 0; ; offset += EXPORT_PAGE_SIZE) {
        let request = supabase
          .from('sessions')
          .select('*')
          .in('state', ['finished', 'abandoned'])
          .order('started_at', { ascending: true })
          .range(offset, offset + EXPORT_PAGE_SIZE - 1)
        if (from) request = request.gte('started_at', from.toISOString())
        if (toExclusive) request = request.lt('started_at', toExclusive.toISOString())

        const page = (unwrap(await request) ?? []) as Session[]
        sessions.push(...page)
        if (page.length < EXPORT_PAGE_SIZE) break
      }

      if (sessions.length === 0) return []

      const dayIds = [
        ...new Set(
          sessions.flatMap((session) => (session.program_day_id ? [session.program_day_id] : [])),
        ),
      ]
      const days =
        dayIds.length > 0
          ? ((unwrap(await supabase.from('program_days').select('id, name').in('id', dayIds)) ??
              []) as Array<Pick<ProgramDay, 'id' | 'name'>>)
          : []
      const dayNames = new Map(days.map((day) => [day.id, day.name]))

      type RawSet = SetLike & { session_id: string; exercise_id: string; logged_at: string }
      const setsBySession = new Map<string, RawSet[]>()
      for (let i = 0; i < sessions.length; i += EXPORT_SET_CHUNK) {
        const ids = sessions.slice(i, i + EXPORT_SET_CHUNK).map((session) => session.id)
        const chunk = (unwrap(
          await supabase
            .from('sets')
            .select(
              'session_id, exercise_id, kind, weight_kg, reps, rir, duration_sec, distance_m, logged_at',
            )
            .in('session_id', ids)
            .order('logged_at', { ascending: true }),
        ) ?? []) as RawSet[]

        for (const set of chunk) {
          const list = setsBySession.get(set.session_id)
          if (list) list.push(set)
          else setsBySession.set(set.session_id, [set])
        }
      }

      // Имена упражнений — одним справочником на весь период.
      const exerciseIds = [
        ...new Set([...setsBySession.values()].flat().map((set) => set.exercise_id)),
      ]
      const exercises =
        exerciseIds.length > 0
          ? ((unwrap(
              await supabase.from('exercises').select('id, name_ru').in('id', exerciseIds),
            ) ?? []) as Array<Pick<Exercise, 'id' | 'name_ru'>>)
          : []
      const exerciseNames = new Map(exercises.map((exercise) => [exercise.id, exercise.name_ru]))

      return sessions.map((session) => {
        const raw = setsBySession.get(session.id) ?? []
        return {
          session,
          dayName: session.program_day_id
            ? (dayNames.get(session.program_day_id) ?? null)
            : null,
          totals: computeSessionTotals(raw, {
            startedAt: session.started_at,
            finishedAt: session.finished_at,
          }),
          sets: raw.map((set) => ({
            ...set,
            exerciseName: exerciseNames.get(set.exercise_id) ?? 'Упражнение',
          })),
        }
      })
    },
  })
}

/**
 * Удаление тренировки из истории. Идёт в сеть напрямую, мимо офлайн-очереди:
 * это административное действие над закрытой сессией, а не запись фактов
 * тренировки, и делать его в офлайне незачем. Подходы удалять отдельно
 * не нужно — их снесёт каскад ON DELETE в БД.
 */
export function useDeleteSession(): UseMutationResult<void, unknown, { sessionId: string }> {
  const client = useQueryClient()

  return useMutation({
    mutationFn: async ({ sessionId }): Promise<void> => {
      const { error } = await supabase.from('sessions').delete().eq('id', sessionId)
      if (error) throw error
    },
    onSuccess: (_data, { sessionId }) => {
      // Ключи иерархические: префикс qk.session(id) снимает и кэш подходов.
      client.removeQueries({ queryKey: qk.session(sessionId) })
      void client.invalidateQueries({ queryKey: qk.sessions() })
    },
  })
}

/**
 * Перечитать подходы сессии. Экран зовёт это при возврате из фона:
 * пока приложение было свёрнуто, очередь могла дослать операции.
 */
export function useRefreshSession(sessionId: string | undefined) {
  const client = useQueryClient()
  return useCallback(() => {
    if (!sessionId) return
    void client.invalidateQueries({ queryKey: qk.sessionSets(sessionId) })
  }, [client, sessionId])
}
