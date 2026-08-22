/**
 * Копирование текста в буфер обмена.
 *
 * `navigator.clipboard` есть не везде: в незащищённом контексте (приложение,
 * открытое по http с телефона в зале) его просто нет, а в части браузеров
 * запись отклоняется без жеста пользователя. Поэтому запасной путь —
 * устаревший `execCommand('copy')`: он некрасивый, но работает там, где нового
 * API нет.
 *
 * Возвращает false, если не вышло ни одним способом. Вызывающий код обязан
 * показать текст сам: молча сделать вид, что скопировали, — худший исход.
 */
export async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text)
      return true
    }
  } catch {
    // Отказ в правах или незащищённый контекст — пробуем старый путь.
  }
  return legacyCopy(text)
}

function legacyCopy(text: string): boolean {
  if (typeof document === 'undefined') return false

  const area = document.createElement('textarea')
  area.value = text
  area.setAttribute('readonly', '')
  // Поле должно быть в потоке документа: у display:none нельзя выделить текст.
  // Прячем его за экраном и без прокрутки страницы.
  area.style.position = 'fixed'
  area.style.top = '0'
  area.style.left = '-9999px'
  area.style.opacity = '0'
  document.body.appendChild(area)

  try {
    area.select()
    area.setSelectionRange(0, text.length)
    return document.execCommand('copy')
  } catch {
    return false
  } finally {
    area.remove()
  }
}
