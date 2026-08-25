import { beforeEach, describe, expect, it } from 'vitest'

import {
  EXTRAS_STORAGE_KEY,
  __resetExtrasCache,
  addExtraExercise,
  addSkippedExercise,
  clearSessionExtras,
  getExtraExerciseIds,
  getSkippedExerciseIds,
  removeExtraExercise,
} from '../extras'

const S1 = 'session-1'
const S2 = 'session-2'

beforeEach(() => {
  localStorage.clear()
  __resetExtrasCache()
})

describe('extras', () => {
  it('пустая сессия — пустой список', () => {
    expect(getExtraExerciseIds(S1)).toEqual([])
  })

  it('добавляет с сохранением порядка, повтор — no-op', () => {
    addExtraExercise(S1, 'a')
    addExtraExercise(S1, 'b')
    addExtraExercise(S1, 'a')
    expect(getExtraExerciseIds(S1)).toEqual(['a', 'b'])
  })

  it('списки сессий не пересекаются', () => {
    addExtraExercise(S1, 'a')
    addExtraExercise(S2, 'b')
    expect(getExtraExerciseIds(S1)).toEqual(['a'])
    expect(getExtraExerciseIds(S2)).toEqual(['b'])
  })

  it('переживает перезагрузку (чтение из localStorage заново)', () => {
    addExtraExercise(S1, 'a')
    __resetExtrasCache() // имитация новой вкладки/перезагрузки
    expect(getExtraExerciseIds(S1)).toEqual(['a'])
  })

  it('удаляет одно упражнение', () => {
    addExtraExercise(S1, 'a')
    addExtraExercise(S1, 'b')
    removeExtraExercise(S1, 'a')
    expect(getExtraExerciseIds(S1)).toEqual(['b'])
  })

  it('clearSessionExtras чистит только свою сессию', () => {
    addExtraExercise(S1, 'a')
    addExtraExercise(S2, 'b')
    clearSessionExtras(S1)
    expect(getExtraExerciseIds(S1)).toEqual([])
    expect(getExtraExerciseIds(S2)).toEqual(['b'])
  })

  it('битый JSON в хранилище не роняет чтение', () => {
    localStorage.setItem(EXTRAS_STORAGE_KEY, '{oops')
    __resetExtrasCache()
    expect(getExtraExerciseIds(S1)).toEqual([])
    addExtraExercise(S1, 'a')
    expect(getExtraExerciseIds(S1)).toEqual(['a'])
  })
})

describe('skipped (убранные плановые упражнения)', () => {
  it('пустая сессия — пустой список', () => {
    expect(getSkippedExerciseIds(S1)).toEqual([])
  })

  it('помечает упражнение убранным, повтор — no-op', () => {
    addSkippedExercise(S1, 'a')
    addSkippedExercise(S1, 'a')
    expect(getSkippedExerciseIds(S1)).toEqual(['a'])
  })

  it('не пересекается со списком внеплановых', () => {
    addExtraExercise(S1, 'a')
    addSkippedExercise(S1, 'b')
    expect(getExtraExerciseIds(S1)).toEqual(['a'])
    expect(getSkippedExerciseIds(S1)).toEqual(['b'])
  })

  it('переживает перезагрузку (чтение из localStorage заново)', () => {
    addSkippedExercise(S1, 'a')
    __resetExtrasCache()
    expect(getSkippedExerciseIds(S1)).toEqual(['a'])
  })

  it('clearSessionExtras чистит и убранные — только своей сессии', () => {
    addSkippedExercise(S1, 'a')
    addSkippedExercise(S2, 'b')
    clearSessionExtras(S1)
    expect(getSkippedExerciseIds(S1)).toEqual([])
    expect(getSkippedExerciseIds(S2)).toEqual(['b'])
  })
})
