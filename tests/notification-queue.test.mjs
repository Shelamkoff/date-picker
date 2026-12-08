import test from 'node:test'
import assert from 'node:assert/strict'
import { NotificationQueue } from '../dist/core/notification-queue.js'

test('a long reentrant chain delivers one hundred thousand events without recursion or loss', () => {
  const count = 100_000
  let expected = 0
  const queue = new NotificationQueue(value => {
    assert.equal(value, expected++)
    if (value + 1 < count) queue.publish(value + 1)
  })
  queue.publish(0)
  assert.equal(expected, count)
})

test('queued siblings precede new publications from the next subscriber', () => {
  const seen = []
  const queue = new NotificationQueue(value => {
    seen.push(value)
    if (value === 1) {
      queue.publish(2)
      queue.publish(3)
    }
    if (value === 2) {
      queue.publish(4)
      queue.publish(5)
    }
  })
  queue.publish(1)
  assert.deepEqual(seen, [1, 2, 3, 4, 5])
  queue.publish(6)
  assert.deepEqual(seen, [1, 2, 3, 4, 5, 6])
})

test('exceptions discard remaining publications without corrupting subsequent delivery', () => {
  const seen = []
  const queue = new NotificationQueue(value => {
    seen.push(value)
    if (value === 1) {
      queue.publish(2)
      queue.publish(3)
    }
    if (value === 2) throw new Error('subscriber failure')
  })
  assert.throws(() => queue.publish(1), /subscriber failure/)
  queue.publish(4)
  assert.deepEqual(seen, [1, 2, 4])
})
