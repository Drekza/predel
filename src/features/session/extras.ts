/**
 * Списки упражнений, привязанные к сессии и живущие в localStorage.
 *
 * Их два, устроены одинаково (сессия -> массив id упражнений):
 *
 *  - Внеплановые (extras) — добавленные прямо на тренировке, без пункта
 *    программы (свободная тренировка целиком из таких). Упражнение без
 *    единого подхода нельзя вывести из строк sets, а терять его при
 *    перезагрузке страницы нельзя — пользователь его только что выбрал.
 *    Упражнения, по которым подходы уже записаны, восстанавливаются и без
 *    этого хранилища (из sets) — оно отвечает только за «выбрано, но ещё
 *    не сделано».
 *
 *  - Убранные (skipped) — плановые упражнения, снятые с этой тренировки.
 *    План дня приходит из program_items и сам по себе ничего про сессию
 *    не знает, поэтому «сегодня без жима» можно запомнить только сбоку.
 *    Программу это не трогает: на следующей тренировке упражнение на месте.
 *
 * Оба списка чистятся при закрытии сессии, как и офлайн-очередь.
 */

import { useCallback, useSyncExternalStore } from 'react'

export const EXTRAS_STORAGE_KEY = 'gymrpg.session-extras.v1'
export const SKIPPED_STORAGE_KEY = 'gymrpg.session-skipped.v1'

type SessionIdMap = Record<string, string[]>

const EMPTY: readonly string[] = []

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

// --- Подписка (общая на оба хранилища) --------------------------------------

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

/** Сбросы кэшей по событию storage: заполняется при создании хранилищ. */
const cacheResets: Array<(key: string | null) => void> = []

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Другая вкладка могла изменить список — сбрасываем кэш и оповещаем.
  const onStorage = (event: StorageEvent) => {
    if (
      event.key !== null &&
      event.key !== EXTRAS_STORAGE_KEY &&
      event.key !== SKIPPED_STORAGE_KEY
    ) {
      return
    }
    for (const reset of cacheResets) reset(event.key)
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

// --- Хранилище «сессия -> список id упражнений» -----------------------------

type SessionIdListStore = {
  get: (sessionId: string) => readonly string[]
  add: (sessionId: string, exerciseId: string) => void
  remove: (sessionId: string, exerciseId: string) => void
  clear: (sessionId: string) => void
  resetCache: () => void
}

function createStore(storageKey: string): SessionIdListStore {
  // Кэш разобранной карты: снапшот useSyncExternalStore обязан быть стабильным
  // между изменениями, иначе подписчики уйдут в бесконечный ререндер.
  let cache: SessionIdMap | null = null

  cacheResets.push((key) => {
    if (key === null || key === storageKey) cache = null
  })

  function readMap(): SessionIdMap {
    if (cache) return cache
    const store = storage()
    let parsed: SessionIdMap = {}
    if (store) {
      try {
        const raw = store.getItem(storageKey)
        const value: unknown = raw ? JSON.parse(raw) : null
        if (value && typeof value === 'object' && !Array.isArray(value)) {
          for (const [sessionId, ids] of Object.entries(value as Record<string, unknown>)) {
            if (Array.isArray(ids) && ids.every((id) => typeof id === 'string')) {
              parsed[sessionId] = ids
            }
          }
        }
      } catch {
        parsed = {}
      }
    }
    cache = parsed
    return parsed
  }

  function writeMap(next: SessionIdMap): void {
    cache = next
    const store = storage()
    if (store) {
      try {
        store.setItem(storageKey, JSON.stringify(next))
      } catch {
        // Переполнение или приватный режим — работаем из памяти.
      }
    }
    emit()
  }

  return {
    get(sessionId) {
      return readMap()[sessionId] ?? EMPTY
    },
    add(sessionId, exerciseId) {
      const map = readMap()
      const current = map[sessionId] ?? []
      if (current.includes(exerciseId)) return
      writeMap({ ...map, [sessionId]: [...current, exerciseId] })
    },
    remove(sessionId, exerciseId) {
      const map = readMap()
      const current = map[sessionId]
      if (!current || !current.includes(exerciseId)) return
      const next = current.filter((id) => id !== exerciseId)
      const nextMap = { ...map }
      if (next.length > 0) nextMap[sessionId] = next
      else delete nextMap[sessionId]
      writeMap(nextMap)
    },
    clear(sessionId) {
      const map = readMap()
      if (!(sessionId in map)) return
      const next = { ...map }
      delete next[sessionId]
      writeMap(next)
    },
    resetCache() {
      cache = null
    },
  }
}

const extrasStore = createStore(EXTRAS_STORAGE_KEY)
const skippedStore = createStore(SKIPPED_STORAGE_KEY)

function useSessionIdList(
  store: SessionIdListStore,
  sessionId: string | undefined,
): readonly string[] {
  const getSnapshot = useCallback(
    () => (sessionId ? store.get(sessionId) : EMPTY),
    [store, sessionId],
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}

// --- Внеплановые упражнения -------------------------------------------------

export function getExtraExerciseIds(sessionId: string): readonly string[] {
  return extrasStore.get(sessionId)
}

/** Добавить упражнение в сессию. Повторное добавление — no-op. */
export function addExtraExercise(sessionId: string, exerciseId: string): void {
  extrasStore.add(sessionId, exerciseId)
}

export function removeExtraExercise(sessionId: string, exerciseId: string): void {
  extrasStore.remove(sessionId, exerciseId)
}

/** Список внеплановых упражнений сессии, живой (перерисовка при изменении). */
export function useSessionExtras(sessionId: string | undefined): readonly string[] {
  return useSessionIdList(extrasStore, sessionId)
}

// --- Убранные плановые упражнения -------------------------------------------

export function getSkippedExerciseIds(sessionId: string): readonly string[] {
  return skippedStore.get(sessionId)
}

/** Снять плановое упражнение с этой тренировки. Повтор — no-op. */
export function addSkippedExercise(sessionId: string, exerciseId: string): void {
  skippedStore.add(sessionId, exerciseId)
}

/** Список убранных плановых упражнений сессии, живой. */
export function useSessionSkipped(sessionId: string | undefined): readonly string[] {
  return useSessionIdList(skippedStore, sessionId)
}

// --- Обслуживание -----------------------------------------------------------

/** Сессия закрыта — её списки больше не нужны. */
export function clearSessionExtras(sessionId: string): void {
  extrasStore.clear(sessionId)
  skippedStore.clear(sessionId)
}

/** Только для тестов: сброс кэшей модуля. */
export function __resetExtrasCache(): void {
  extrasStore.resetCache()
  skippedStore.resetCache()
}
