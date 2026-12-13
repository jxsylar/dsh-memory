/** 仅模型回答和 RPC 传输使用本地替身。 */
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { createRequire } from 'node:module'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'

const harness = resolve(process.argv[2] ?? '.')
const mockAdapter = join(harness, 'packages/core/agent-loop/tests/mock-adapter.ts')
const tsconfig = join(harness, 'tsconfig.json')
assert(existsSync(mockAdapter) && existsSync(tsconfig), 'Pass the DSH 0.3.0-rc.1 source checkout path')

// 在加载测试依赖和插件之前注册同一份 Harness 路径映射，避免加载两份 Cordis。
const { register } = createRequire(join(harness, 'package.json'))('tsx/esm/api')
register({ tsconfig })
const { Context } = await import('@deepseek-ai/cordis')
const { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } = await import('@deepseek-ai/dsh-agent-loop-testkit')
const imageOffload = await import('@deepseek-ai/dsh-compaction-image-offload')
const { createUserMessage } = await import('@deepseek-ai/dsh-llm')
const jsonl = await import('@deepseek-ai/dsh-session-persistence-jsonl')
const { adaptSessionPersistence } = await import('../src/session-persistence-adapter.ts')
const memory = await import('../lib/index.mjs')
const { MockAdapter, textResponse, toolCallResponse } = await import(pathToFileURL(mockAdapter).href)

const home = mkdtempSync(join(tmpdir(), 'dsh-memory-worker-'))
process.env.DSH_HOME = home
const ctx = new Context()
try {
  await ctx.plugin(jsonl, { root: join(home, 'sessions'), compression: 'none' })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(imageOffload)
  const responses = [textResponse('Superseded answer')]
  const adapter = new MockAdapter(responses)
  ctx.llm.registerAdapter(['mock'], adapter)
  await mountAgentLoopTestHarness(ctx)
  let rpc
  ctx.provide('webServer', { host: '127.0.0.1' })
  ctx.provide('connection', {
    allowsRemoteAuthorities: false,
    rpc: { handle(channel, handler) {
      assert.equal(channel, '/memory')
      rpc = (method, payload) => handler(method, payload, new AbortController().signal, { principal: { kind: 'owner' } })
      return async () => { rpc = undefined }
    } },
  })
  const route = { provider: 'mock', model: 'offline' }
  await ctx.plugin(memory, { consolidator: route })
  const sessionId = 'session-test-source'
  const handle = await ctx.agents.create({ sessionId, meta: { cwd: home }, agentOptions: route })
  const { agent } = handle
  agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: 'Superseded question' }] }))
  await agent.whenIdle()
  const session = agent.session
  const nodes = session.snapshotEvents().filter(e => e.type === 'user/message' || e.type === 'assistant/message')
  const startSeq = nodes.find(e => e.data.source?.kind === 'user').seq
  const endSeq = nodes.find(e => e.type === 'assistant/message').seq
  const summary = 'The user chose focused verification.'
  const shadowedSeqs = session.surface.nodes.filter(seq => seq >= startSeq && seq <= endSeq)
  const lifecycle = { compactionId: 'test', turn: null }
  const start = session.append('compaction/start', lifecycle)
  const checkpoint = session.append('compaction/summary', {
    compactionId: lifecycle.compactionId, summary, ...route, shadowedTokenCount: 10,
    shadowedRange: { start: startSeq, end: endSeq }, shadowedSeqs,
  })
  const replacement = session.append('user/message', createUserMessage({
    source: { kind: 'compact-checkpoint', compactionId: 'test' },
    content: [{ type: 'text', text: summary }],
  }), {
    surfaceOp: { op: 'replace', startSeq, endSeq },
    sourceEventSeqs: [start.seq, checkpoint.seq, ...shadowedSeqs],
  })
  session.append('compaction/end', lifecycle)
  const image = session.append('user/message', createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'image', attachment: {
      attachmentId: 'sha256:' + 'a'.repeat(64), mediaType: 'image/png', bytes: 1, width: 1, height: 1,
    } }],
  }), { surfaceOp: 'append' })
  session.append('image/offload', { targets: [{ seq: image.seq, imageIndexes: [0] }] })
  await ctx.sessions.flush(session)
  await handle.dispose()

  const persistence = adaptSessionPersistence(ctx.sessionPersistence)
  const consolidator = new memory.SessionConsolidator(ctx.memoryStore, persistence, ctx.agents,
    undefined, undefined, undefined, () => ctx.sessions.messageProjections)
  const input = await consolidator.prepare(sessionId)
  assert.equal(input.source.evidence.length, 2)
  assert.deepEqual(input.source.evidence[1].user, ['[omitted non-text content: image]'])
  assert.deepEqual(input.source.evidence[0].summaries, [summary])
  const record = {
    name: 'focused-verification', type: 'feedback', description: 'Verification preference', content: summary,
  }
  responses.push(toolCallResponse('submit', 'memory_review_propose', {
    final: true, outcome: 'changes',
    changes: [{ action: 'put', record, evidence: [{ fromSeq: replacement.seq, toSeq: replacement.seq }] }],
  }))
  const result = await rpc('sessions/consolidate', { sessionId })
  assert.equal(result.value?.status, 'committed', JSON.stringify(result))
  assert.equal((await rpc('sessions/consolidate', { sessionId })).value?.status, 'committed')
  const workspace = await ctx.memoryStore.readWorkspace(input.workspace.scope)
  assert.equal(workspace.records[0]?.name, record.name)
  assert.equal(adapter.requests.length, 2)
  const request = adapter.requests[1]
  assert.match(JSON.stringify(request.messages), /The user chose focused verification/)
  assert.doesNotMatch(JSON.stringify(request.messages), /Superseded|attachmentId/)
  assert.deepEqual(request.tools.map(tool => tool.name), ['memory_review_propose'])
  const workers = (await persistence.listSnapshots()).filter(item => item.header.id !== sessionId)
  assert.equal(workers.length, 1)
  const worker = await persistence.inspect(workers[0].header.id)
  assert.notEqual(worker.meta.cwd, home)
  const header = worker.events.find(e => e.type === 'request/header').data.header
  assert.equal(header.config.provider, request.provider)
  assert.equal(header.config.model, request.model)
  assert.deepEqual(header.tools, request.tools)
  const replayedMessages = worker.events.flatMap(event => {
    if (event.type === 'system/message') return [event.data.message]
    if (event.type === 'user/message') return [event.data]
    return []
  })
  assert.deepEqual(replayedMessages, request.messages)
  assert(worker.events.some(e => e.type === 'system/message' && JSON.stringify(e.data).includes('You consolidate durable memory')))
  assert(worker.events.some(e => e.type === 'tool/result' && e.data.message.isError !== true))
  await consolidator.assertSourceStable(input)
  const replay = new memory.WorkerSessionPlanReplay(persistence, consolidator)
  const plan = await replay.loadPlan(workers[0].header.id, input)
  assert.equal(plan.proposal.outcome, 'changes')
  assert.equal(plan.preview.revision, workspace.revision)
  console.log('Session compaction, worker tool isolation, persisted proposal and replay: passed')
} finally {
  try {
    await ctx.fiber.dispose()
  } finally {
    rmSync(home, { recursive: true, force: true })
  }
}
