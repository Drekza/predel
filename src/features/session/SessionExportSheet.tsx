import { useState } from 'react'
import { Copy, Download } from 'lucide-react'

import { copyText } from '@/lib/clipboard'
import { downloadTextFile } from '@/lib/download'
import { Button, Sheet, useToast } from '@/components/ui'

type SessionExportSheetProps = {
  open: boolean
  onClose: () => void
  /** Готовый текст тренировки. */
  text: string
  filename: string
}

/**
 * Экспорт тренировки текстом.
 *
 * Текст показан целиком, а не спрятан за кнопкой «скопировать»: пользователь
 * видит, что именно уйдёт, и может выделить кусок руками — это единственный
 * путь, который работает даже там, где буфер обмена браузеру недоступен.
 */
export function SessionExportSheet({ open, onClose, text, filename }: SessionExportSheetProps) {
  const toast = useToast()
  const [copying, setCopying] = useState(false)

  const onCopy = async () => {
    setCopying(true)
    try {
      const copied = await copyText(text)
      toast.show(
        copied ? 'Тренировка скопирована' : 'Не вышло скопировать — выделите текст вручную',
        copied ? 'ok' : 'error',
      )
    } finally {
      setCopying(false)
    }
  }

  const onDownload = () => {
    const saved = downloadTextFile(filename, text)
    if (!saved) toast.show('Не вышло сохранить файл', 'error')
  }

  return (
    <Sheet open={open} onClose={onClose} title="экспорт тренировки">
      <div className="flex flex-col gap-3">
        {/* Поле только для чтения: моноширинный текст ровно в том виде,
            в каком он ляжет в буфер и в файл. */}
        <textarea
          readOnly
          value={text}
          rows={12}
          aria-label="Текст тренировки"
          onFocus={(event) => event.currentTarget.select()}
          className="plate num w-full resize-none rounded-sm px-3 py-2.5 text-xs leading-relaxed focus:outline-2 focus:outline-offset-2 focus:outline-stamp"
        />

        <div className="flex gap-2">
          <Button fullWidth loading={copying} onClick={() => void onCopy()}>
            <Copy size={16} aria-hidden />
            Скопировать
          </Button>
          <Button variant="outline" fullWidth onClick={onDownload}>
            <Download size={16} aria-hidden />
            Файлом
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
