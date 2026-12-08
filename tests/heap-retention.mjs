// Heap snapshot inspection with a positive control. Count actual object nodes,
// not strings, constructors, or closures that merely contain a class name.
export const markerNames = [
  'PickerLifetimeInstanceMarker', 'PickerLifetimeElementMarker', 'PickerLifetimeCallbackMarker',
]
const widgetNames = [
  'DatePicker', 'CalendarDatePicker', 'TimePicker', 'PeriodPicker', 'PeriodWheelPicker',
  'WheelColumn', 'WheelMotion', 'DatePickerController', 'CalendarSelectionController',
]
export async function inspectHeap(session) {
  const chunks = []
  const receive = event => chunks.push(event.chunk)
  session.on('HeapProfiler.addHeapSnapshotChunk', receive)
  try {
    await session.send('HeapProfiler.collectGarbage')
    await session.send('HeapProfiler.collectGarbage')
    await session.send('HeapProfiler.takeHeapSnapshot', { reportProgress: false })
  } finally { session.off('HeapProfiler.addHeapSnapshotChunk', receive) }
  const heap = JSON.parse(chunks.join(''))
  const { node_fields: fields, node_types: types } = heap.snapshot.meta
  const typeIndex = fields.indexOf('type'), nameIndex = fields.indexOf('name'), sizeIndex = fields.indexOf('self_size')
  if (typeIndex < 0 || nameIndex < 0 || sizeIndex < 0) throw new Error('Unsupported heap snapshot schema')
  const objectType = types[typeIndex].indexOf('object')
  if (objectType < 0) throw new Error('Heap snapshot does not contain object node type')
  const counts = Object.fromEntries([...markerNames, ...widgetNames].map(name => [name, 0]))
  let objectBytes = 0
  for (let i = 0; i < heap.nodes.length; i += fields.length) {
    if (heap.nodes[i + typeIndex] !== objectType) continue
    const name = heap.strings[heap.nodes[i + nameIndex]]
    if (Object.hasOwn(counts, name)) counts[name]++
    objectBytes += heap.nodes[i + sizeIndex]
  }
  return { counts, objectBytes }
}
export async function retentionAudit(page, session, families, cycles) {
  async function settle() {
    // Separate browser tasks; do not retain page evaluation handles.
    await page.waitForTimeout(100)
    return inspectHeap(session)
  }
  const baseline = await settle()
  await page.evaluate(families => {
    const changes = { count: 0 }
    window.retentionControl = families.map(family => window.exercisePicker(family, null, changes))
  }, families)
  const live = await settle()
  await page.evaluate(() => {
    for (const binding of window.retentionControl) binding.finish()
    delete window.retentionControl
  })
  const released = await settle()
  const batches = []
  for (let batch = 0; batch < 2; batch++) {
    await page.evaluate(({ families, cycles }) => {
      const changes = { count: 0 }
      for (let i = 0; i < cycles; i++) {
        window.exercisePicker(families[i % families.length], [null, 'open', 'closed'][i % 3], changes).finish()
      }
    }, { families, cycles })
    batches.push(await settle())
  }
  return { baseline, live, released, batches, cycles: cycles * 2 + families.length }
}
