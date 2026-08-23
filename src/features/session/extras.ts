/**
 * Внеплановые упражнения сессии — те, что добавлены прямо на тренировке
 * и не имеют пункта программы (свободная тренировка целиком из таких).
 *
 * Зачем отдельное хранилище: упражнение без единого подхода нельзя вывести
 * из строк sets, а терять его при перезагрузке страницы нельзя — пользователь
 * его только что выбрал. Поэтому список живёт в localStorage под ключом
 * сессии, как и офлайн-очередь, и чистится при закрытии сессии.
 *
 * Упражнения, по которым подходы уже записаны, восстанавливаются и без этого
 * хранилища (из sets) — оно отвечает только за «выбрано, но ещё не сделано».
 */

import { useCallback, useSyncExternalStore } from 'react'

export const EXTRAS_STORAGE_KEY = 'gymrpg.session-extras.v1'

type ExtrasMap = Record<string, string[]>

const EMPTY: readonly string[] = []

function storage(): Storage | null {
  try {
    if (typeof localStorage === 'undefined') return null
    return localStorage
  } catch {
    return null
  }
}

// Кэш разобранной карты: снапшот useSyncExternalStore обязан быть стабильным
// между изменениями, иначе подписчики уйдут в бесконечный ререндер.
let cache: ExtrasMap | null = null

function readMap(): ExtrasMap {
  if (cache) return cache
  const store = storage()
  let parsed: ExtrasMap = {}
  if (store) {
    try {
      const raw = store.getItem(EXTRAS_STORAGE_KEY)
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

function writeMap(next: ExtrasMap): void {
  cache = next
  const store = storage()
  if (store) {
    try {
      store.setItem(EXTRAS_STORAGE_KEY, JSON.stringify(next))
    } catch {
      // Переполнение или приватный режим — работаем из памяти.
    }
  }
  emit()
}

// --- Подписка --------------------------------------------------------------

const listeners = new Set<() => void>()

function emit(): void {
  for (const listener of listeners) listener()
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener)
  // Другая вкладка могла изменить список — сбрасываем кэш и оповещаем.
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== EXTRAS_STORAGE_KEY) return
    cache = null
    listener()
  }
  window.addEventListener('storage', onStorage)
  return () => {
    listeners.delete(listener)
    window.removeEventListener('storage', onStorage)
  }
}

// --- API -------------------------------------------------------------------

export function getExtraExerciseIds(sessionId: string): readonly string[] {
  return readMap()[sessionId] ?? EMPTY
}

/** Добавить упражнение в сессию. Повторное добавление — no-op. */
export function addExtraExercise(sessionId: string, exerciseId: string): void {
  const map = readMap()
  const current = map[sessionId] ?? []
  if (current.includes(exerciseId)) return
  writeMap({ ...map, [sessionId]: [...current, exerciseId] })
}

export function removeExtraExercise(sessionId: string, exerciseId: string): void {
  const map = readMap()
  const current = map[sessionId]
  if (!current || !current.includes(exerciseId)) return
  const next = current.filter((id) => id !== exerciseId)
  const nextMap = { ...map }
  if (next.length > 0) nextMap[sessionId] = next
  else delete nextMap[sessionId]
  writeMap(nextMap)
}

/** Сессия закрыта — её список больше не нужен. */
export function clearSessionExtras(sessionId: string): void {
  const map = readMap()
  if (!(sessionId in map)) return
  const next = { ...map }
  delete next[sessionId]
  writeMap(next)
}

/** Только для тестов: сброс кэша модуля. */
export function __resetExtrasCache(): void {
  cache = null
}

/** Список внеплановых упражнений сессии, живой (перерисовка при изменении). */
export function useSessionExtras(sessionId: string | undefined): readonly string[] {
  const getSnapshot = useCallback(
    () => (sessionId ? getExtraExerciseIds(sessionId) : EMPTY),
    [sessionId],
  )
  return useSyncExternalStore(subscribe, getSnapshot, getSnapshot)
}
