/**
 * Сохранение текста файлом.
 *
 * Ни сервера, ни библиотеки: Blob и ссылка с download. Кодировку задаём явно —
 * без charset=utf-8 кириллица открывается кракозябрами в части редакторов.
 */
export function downloadTextFile(
  filename: string,
  text: string,
  mime = 'text/plain;charset=utf-8',
): boolean {
  if (typeof document === 'undefined' || typeof URL.createObjectURL !== 'function') return false

  const url = URL.createObjectURL(new Blob([text], { type: mime }))
  const link = document.createElement('a')
  link.href = url
  link.download = filename
  link.rel = 'noopener'
  document.body.appendChild(link)
  link.click()
  link.remove()

  // Ссылку отзываем позже: если сделать это сразу, Safari отменяет скачивание.
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000)
  return true
}
