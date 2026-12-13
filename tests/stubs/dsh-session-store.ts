export function foldSurface(events: readonly unknown[]) {
  const nodes: number[] = []
  for (const candidate of events) {
    const event = candidate as { seq: number; type: string; surfaceOp?: 'append' | { op: 'replace'; startSeq: number; endSeq: number } }
    if (event.type !== 'system/message' && event.type !== 'developer/message'
      && event.type !== 'user/message' && event.type !== 'assistant/message' && event.type !== 'tool/result') continue
    if (event.surfaceOp === 'append') nodes.push(event.seq)
    else if (event.surfaceOp !== undefined) {
      const start = nodes.indexOf(event.surfaceOp.startSeq)
      const end = nodes.indexOf(event.surfaceOp.endSeq)
      if (start < 0 || end < start) throw new Error('invalid surface replacement')
      nodes.splice(start, end - start + 1, event.seq)
    } else {
      throw new Error('surface event is missing surfaceOp')
    }
  }
  return { nodes, projectedMessages: new Map<number, unknown>() }
}
