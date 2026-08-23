import { useMemo, useState } from 'react'
import { Copy, Download } from 'lucide-react'

import { copyText } from '@/lib/clipboard'
import { downloadTextFile } from '@/lib/download'
import { pluralRu, toDateKey } from '@/lib/format'
import { Button, Field, Input, Segmented, Sheet, Skeleton, useToast } from '@/components/ui'

import { useHistoryExport } from './api'
import {
  buildHistoryCsv,
  buildHistorySetsCsv,
  buildHistorySetsTableText,
  buildHistoryTableText,
  historyExportFilename,
} from './historyExport'

type ExportFormat = 'text' | 'csv'
type ExportDetail = 'sets' | 'summary'

const FORMAT_OPTIONS = [
  { value: 'text', label: 'Текст' },
  { value: 'csv', label: 'CSV' },
] as const

const DETAIL_OPTIONS = [
  { value: 'sets', label: 'Все подходы' },
  { value: 'summary', label: 'Сводка' },
] as const

/** Быстрые периоды: сколько дней назад начало. null — вся история. */
const PRESETS: Array<{ label: string; days: number | null }> = [
  { label: 'месяц', days: 30 },
  { label: '3 мес', days: 91 },
  { label: 'год', days: 365 },
  { label: 'всё', days: null },
]

function daysAgoKey(days: number): string {
  const date = new Date()
  date.setDate(date.getDate() - days)
  return toDateKey(date)
}

type HistoryExportSheetProps = {
  open: boolean
  onClose: () => void
}

/**
 * Экспорт истории за период таблицей.
 *
 * Как и экспорт одной тренировки: текст показан целиком, пользователь видит,
 * что именно уйдёт в буфер или файл. Два формата — текстовая таблица для
 * заметок и мессенджера, CSV для Excel и Google Sheets.
 */
export function HistoryExportSheet({ open, onClose }: HistoryExportSheetProps) {
  const toast = useToast()
  const [fromKey, setFromKey] = useState(() => daysAgoKey(30))
  const [toKey, setToKey] = useState(() => toDateKey())
  const [format, setFormat] = useState<ExportFormat>('text')
  const [detail, setDetail] = useState<ExportDetail>('sets')
  const [copying, setCopying] = useState(false)

  // Начало позже конца — запрос не шлём и честно говорим почему.
  const rangeInvalid = Boolean(fromKey && toKey && fromKey > toKey)

  const query = useHistoryExport(
    { fromKey: fromKey || null, toKey: toKey || null },
    open && !rangeInvalid,
  )
  const rows = useMemo(() => query.data ?? [], [query.data])

  const content = useMemo(() => {
    const period = { fromKey: fromKey || null, toKey: toKey || null }
    if (detail === 'sets') {
      return format === 'csv'
        ? buildHistorySetsCsv(rows)
        : buildHistorySetsTableText({ rows, ...period })
    }
    return format === 'csv' ? buildHistoryCsv(rows) : buildHistoryTableText({ rows, ...period })
  }, [rows, format, detail, fromKey, toKey])

  const ready = !rangeInvalid && query.isSuccess && rows.length > 0
  // Все записанные строки, включая кардио-отрезки: человек видит объём выгрузки.
  const setTotal = useMemo(() => rows.reduce((sum, row) => sum + row.sets.length, 0), [rows])

  const onCopy = async () => {
    setCopying(true)
    try {
      const copied = await copyText(content)
      toast.show(
        copied ? 'История скопирована' : 'Не вышло скопировать — выделите текст вручную',
        copied ? 'ok' : 'error',
      )
    } finally {
      setCopying(false)
    }
  }

  const onDownload = () => {
    const ext = format === 'csv' ? 'csv' : 'txt'
    // BOM обязателен: без него Excel открывает кириллицу в UTF-8 кракозябрами.
    const bom = String.fromCharCode(0xfeff)
    const payload = format === 'csv' ? bom + content : content
    const saved = downloadTextFile(
      historyExportFilename(fromKey || null, toKey || null, ext, detail),
      payload,
      format === 'csv' ? 'text/csv;charset=utf-8' : undefined,
    )
    if (!saved) toast.show('Не вышло сохранить файл', 'error')
  }

  const applyPreset = (days: number | null) => {
    if (days === null) {
      setFromKey('')
      setToKey('')
      return
    }
    setFromKey(daysAgoKey(days))
    setToKey(toDateKey())
  }

  return (
    <Sheet open={open} onClose={onClose} title="экспорт истории">
      <div className="flex flex-col gap-4">
        {/* Быстрые периоды — заполняют даты, а не заменяют их. */}
        <div className="flex gap-2">
          {PRESETS.map((preset) => (
            <Button
              key={preset.label}
              variant="outline"
              size="sm"
              className="flex-1"
              onClick={() => applyPreset(preset.days)}
            >
              {preset.label}
            </Button>
          ))}
        </div>

        <div className="grid grid-cols-2 gap-3">
          <Field label="с" error={rangeInvalid ? 'позже конца' : undefined}>
            <Input
              type="date"
              max={toDateKey()}
              aria-label="начало периода"
              value={fromKey}
              onChange={(event) => setFromKey(event.target.value)}
            />
          </Field>
          <Field label="по">
            <Input
              type="date"
              max={toDateKey()}
              aria-label="конец периода"
              value={toKey}
              onChange={(event) => setToKey(event.target.value)}
            />
          </Field>
        </div>

        <Segmented
          options={DETAIL_OPTIONS}
          value={detail}
          onChange={setDetail}
          aria-label="Подробность экспорта"
        />

        <Segmented
          options={FORMAT_OPTIONS}
          value={format}
          onChange={setFormat}
          aria-label="Формат экспорта"
        />

        {rangeInvalid ? null : query.isPending || query.isFetching ? (
          <Skeleton className="h-40 w-full" />
        ) : query.isError ? (
          <p className="text-xs text-stamp-lit">Не удалось загрузить историю. Проверьте сеть.</p>
        ) : rows.length === 0 ? (
          <p className="mark py-2 text-center text-ink-muted/60">
            за период тренировок нет
          </p>
        ) : (
          <div className="flex flex-col gap-2">
            <p className="mark text-ink-muted">
              {rows.length}{' '}
              {pluralRu(rows.length, 'тренировка', 'тренировки', 'тренировок')}
              {detail === 'sets' ? (
                <>
                  {' · '}
                  {setTotal} {pluralRu(setTotal, 'подход', 'подхода', 'подходов')}
                </>
              ) : null}{' '}
              за период
            </p>
            {/* Поле только для чтения: ровно то, что ляжет в буфер и в файл. */}
            <textarea
              readOnly
              value={content}
              rows={10}
              wrap="off"
              aria-label="Таблица истории"
              onFocus={(event) => event.currentTarget.select()}
              className="plate num w-full resize-none overflow-x-auto rounded-sm px-3 py-2.5 text-xs leading-relaxed whitespace-pre focus:outline-2 focus:outline-offset-2 focus:outline-stamp"
            />
          </div>
        )}

        <div className="flex gap-2">
          <Button fullWidth disabled={!ready} loading={copying} onClick={() => void onCopy()}>
            <Copy size={16} aria-hidden />
            Скопировать
          </Button>
          <Button variant="outline" fullWidth disabled={!ready} onClick={onDownload}>
            <Download size={16} aria-hidden />
            Файлом
          </Button>
        </div>
      </div>
    </Sheet>
  )
}
