export type PeriodPrecision = 'month' | 'year'

export function parsePeriodValue(value: string, precision: PeriodPrecision): string | null {
  if (precision !== 'month' && precision !== 'year') throw new RangeError('Unknown period precision')
  const text = value.trim()
  if (precision === 'year') return /^\d{4}$/.test(text) && Number(text) > 0 ? text : null
  if (/^\d{4}-(?:0[1-9]|1[0-2])$/.test(text) && Number(text.slice(0, 4)) > 0) return text
  const monthFirst = /^(0?[1-9]|1[0-2])[./](\d{4})$/.exec(text)
  return monthFirst && Number(monthFirst[2]) > 0 ? `${monthFirst[2]}-${monthFirst[1]!.padStart(2, '0')}` : null
}
