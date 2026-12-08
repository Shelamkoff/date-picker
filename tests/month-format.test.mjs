import test from 'node:test'
import assert from 'node:assert/strict'
import { createMonthFormatter, formatDatePickerValue } from '../dist/core/index.js'

test('month formatter supports textual and numeric displays', () => {
  assert.equal(createMonthFormatter('en-US', 'long')(1), 'January')
  assert.equal(createMonthFormatter('en-US', 'short')(1), 'Jan')
  assert.equal(createMonthFormatter('en-US', 'narrow')(1), 'J')
  assert.equal(createMonthFormatter('en-US', 'numeric')(1), '1')
  assert.equal(createMonthFormatter('en-US', '2-digit')(1), '01')
})

test('month formatter keeps locale-specific labels', () => {
  assert.equal(createMonthFormatter('ru-RU', 'long')(1), 'Январь')
  assert.equal(createMonthFormatter('ru-RU', '2-digit')(12), '12')
})

test('cached date labels follow changes to the host time zone', () => {
  const prior = process.env.TZ
  const date = new Date('2024-01-01T01:00:00Z')
  try {
    process.env.TZ = 'UTC'
    assert.equal(formatDatePickerValue(date, true), '01/01/2024, 01:00')
    process.env.TZ = 'America/New_York'
    assert.equal(formatDatePickerValue(date, true), '12/31/2023, 20:00')
    assert.equal(formatDatePickerValue(date, false), '12/31/2023')
    assert.equal(createMonthFormatter('en-US', 'long')(1), 'January')
    process.env.TZ = 'UTC'
    assert.equal(formatDatePickerValue(date, true), '01/01/2024, 01:00')
  } finally {
    if (prior === undefined) delete process.env.TZ
    else process.env.TZ = prior
  }
})

test('civil date formatting equals native Gregorian formatting across historical offsets and Date limits', () => {
  const prior = process.env.TZ
  try {
    for (const zone of ['UTC','America/New_York','Asia/Kathmandu','Pacific/Apia','Australia/Lord_Howe']) {
      process.env.TZ = zone
      for (const date of [new Date('1900-01-01T00:00:00Z'), new Date('2024-11-03T06:30:00Z'), new Date('0000-01-01T00:00:00Z'), new Date(-8640000000000000), new Date(8640000000000000)]) {
        for (const time of [false,true]) {
          const options = {calendar:'gregory',day:'2-digit',month:'2-digit',year:'numeric',
            ...(date.getFullYear()<=0?{era:'short'}:{}),
            ...(time?{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:{})}
          for (const locale of ['en-US','ru-RU','ar-EG','th-TH']) {
            assert.equal(formatDatePickerValue(date,time,locale),new Intl.DateTimeFormat(locale,options).format(date),zone+' '+locale+' '+date.toISOString())
          }
        }
      }
    }
  } finally {
    if (prior === undefined) delete process.env.TZ
    else process.env.TZ = prior
  }
})
