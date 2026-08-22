import { afterEach, describe, expect, it, vi } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'

import { ToastProvider } from '@/components/ui'

import { SessionExportSheet } from '../SessionExportSheet'

const TEXT = 'ПРЕДЕЛ · 15 августа 2026 г., 18:30\nЖим лёжа — 2 подхода · 1 300 кг'

function setup(overrides: { text?: string } = {}) {
  render(
    <ToastProvider>
      <SessionExportSheet
        open
        onClose={() => {}}
        text={overrides.text ?? TEXT}
        filename="predel-2026-08-15-1830.txt"
      />
    </ToastProvider>,
  )
}

/** Подменяем буфер обмена: в jsdom его нет. */
function stubClipboard(writeText: () => Promise<void>) {
  Object.defineProperty(navigator, 'clipboard', {
    value: { writeText },
    configurable: true,
    writable: true,
  })
}

afterEach(() => {
  vi.restoreAllMocks()
  Reflect.deleteProperty(navigator, 'clipboard')
  Reflect.deleteProperty(document, 'execCommand')
})

describe('SessionExportSheet', () => {
  it('показывает текст целиком — его можно выделить руками', () => {
    setup()
    expect(screen.getByLabelText('Текст тренировки')).toHaveValue(TEXT)
  })

  it('кладёт текст в буфер обмена и подтверждает это', async () => {
    const writeText = vi.fn().mockResolvedValue(undefined)
    stubClipboard(writeText)
    setup()

    await userEvent.click(screen.getByRole('button', { name: /скопировать/i }))

    expect(writeText).toHaveBeenCalledWith(TEXT)
    expect(await screen.findByText(/скопирована/i)).toBeInTheDocument()
  })

  it('о неудаче говорит прямо, а не молчит', async () => {
    stubClipboard(() => Promise.reject(new Error('нет прав')))
    // Запасной execCommand тоже отказывает — важно, что это видно пользователю.
    // В jsdom его нет вовсе, поэтому именно определяем, а не подменяем шпионом.
    Object.defineProperty(document, 'execCommand', {
      value: () => false,
      configurable: true,
      writable: true,
    })
    setup()

    await userEvent.click(screen.getByRole('button', { name: /скопировать/i }))

    expect(await screen.findByText(/выделите текст вручную/i)).toBeInTheDocument()
  })

  it('сохраняет файлом', async () => {
    const click = vi.fn()
    const createObjectURL = vi.fn().mockReturnValue('blob:predel')
    vi.stubGlobal('URL', { ...URL, createObjectURL, revokeObjectURL: vi.fn() })
    const create = document.createElement.bind(document)
    vi.spyOn(document, 'createElement').mockImplementation((tag: string) => {
      const element = create(tag)
      if (tag === 'a') element.click = click
      return element
    })

    setup()
    await userEvent.click(screen.getByRole('button', { name: /файлом/i }))

    expect(createObjectURL).toHaveBeenCalled()
    expect(click).toHaveBeenCalled()
    vi.unstubAllGlobals()
  })
})
