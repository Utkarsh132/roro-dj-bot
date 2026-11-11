import { describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { instructionText, PrivateDraftMemory, SteeringQueue, type InstructionResult } from './steering'
import type { ChatResponse, TurnInstruction } from './types'

function deferred<T>() {
  let resolve!: (value: T) => void
  let reject!: (reason: unknown) => void
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no })
  return { promise, resolve, reject }
}
const tick = async () => { for (let count = 0; count < 8; count++) await Promise.resolve() }
const accepted = (instructions: TurnInstruction[] = []) => ({ reply: 'Final accepted answer', instructions, original_request: 'Plan a set.' }) as ChatResponse
function fixture(send: (instruction: TurnInstruction, sequence: number, signal: AbortSignal) => Promise<InstructionResult>, initial: TurnInstruction[] = []) {
  const callbacks = { send: vi.fn(send), change: vi.fn(), acknowledged: vi.fn(), failure: vi.fn(), completed: vi.fn() }
  const queue = new SteeringQueue('Plan a set.', initial, callbacks)
  return { queue, callbacks }
}

describe('active answer instruction delivery', () => {
  it('recovers drafts only for the same immutable account and bounds retained entries', () => {
    const memory = new PrivateDraftMemory<{ text: string; instructions: string[] }>(2)
    memory.put('owner-a', 'same-session', { text: 'Original', instructions: ['Avoid vocals.'] })
    expect(memory.get('owner-b', 'same-session')).toBeUndefined()
    expect(memory.latest('owner-b')).toBeNull()
    expect(memory.get('owner-a', 'same-session')).toEqual({ text: 'Original', instructions: ['Avoid vocals.'] })
    memory.put('owner-b', 'b-session', { text: 'Different owner', instructions: [] })
    memory.put('owner-a', 'new-session', { text: 'Unsent text', instructions: [] })
    expect(memory.has('owner-a', 'same-session')).toBe(false)
    expect(memory.latest('owner-a')).toBe('new-session')
    memory.put('owner-a', 'new-session', null)
    expect(memory.latest('owner-a')).toBeNull()
  })

  it('clears private drafts at logout and refuses a late unmount from the old epoch', () => {
    const memory = new PrivateDraftMemory<{ text: string; file: object | null }>(3)
    memory.useOwner('owner-a'); const epoch = memory.epoch
    const file = { synthetic: 'audio reference' }
    memory.put('owner-a', 'session-a', { text: 'Unsent synthetic text', file }, epoch)
    memory.clear()
    expect(memory.get('owner-a', 'session-a')).toBeUndefined()
    memory.put('owner-a', 'session-a', { text: 'Late cleanup', file }, epoch)
    expect(memory.latest('owner-a')).toBeNull()
  })

  it('retires old-account recovery when the verified immutable owner changes', () => {
    const memory = new PrivateDraftMemory<string>(3)
    memory.useOwner('owner-a'); const oldPanel = memory.epoch
    memory.put('owner-a', 'session-a', 'Private A draft', oldPanel)
    memory.useOwner('owner-b')
    expect(memory.latest('owner-a')).toBeNull()
    memory.put('owner-a', 'session-a', 'Late A cleanup', oldPanel)
    expect(memory.latest('owner-a')).toBeNull()
    memory.put('owner-b', 'session-b', 'Private B draft', memory.epoch)
    expect(memory.get('owner-b', 'session-b')).toBe('Private B draft')
  })

  it('keeps same-owner draft recovery through a temporary unavailable check', () => {
    const memory = new PrivateDraftMemory<string>(3)
    memory.useOwner('owner-a'); const epoch = memory.epoch
    memory.put('owner-a', 'session-a', 'Recoverable request', epoch)
    // Authority-unavailable pauses transport; the existing verified identity
    // is not invalidated. Reverification of the same owner keeps this epoch.
    memory.useOwner('owner-a')
    expect(memory.epoch).toBe(epoch)
    expect(memory.get('owner-a', 'session-a')).toBe('Recoverable request')
  })

  it('queues before the turn handshake and sends rapid instructions serially in order', async () => {
    const one = deferred<InstructionResult>(); const two = deferred<InstructionResult>()
    const { queue, callbacks } = fixture((_, index) => index ? two.promise : one.promise)
    queue.add('Start gently.', 'one'); queue.add('Avoid vocals.', 'two')
    expect(callbacks.send).not.toHaveBeenCalled()
    queue.receive({ revision: 0, instructions: [] })
    expect(callbacks.send.mock.calls.map(call => [call[0].id, call[1]])).toEqual([['one', 0]])
    one.resolve({ status: 'updating', revision: 1, instructions: [{ id: 'one', text: 'Start gently.' }] }); await tick()
    expect(callbacks.send.mock.calls.map(call => [call[0].id, call[1]])).toEqual([['one', 0], ['two', 1]])
    two.resolve({ status: 'updating', revision: 2, instructions: [...queue.acknowledged, { id: 'two', text: 'Avoid vocals.' }] }); await tick()
    expect(queue.pending).toEqual([])
    expect(queue.acknowledged.map(item => item.text)).toEqual(['Start gently.', 'Avoid vocals.'])
  })

  it('retries with the same ID and retains later queued updates after a verification outage', async () => {
    const { queue, callbacks } = fixture(async () => { throw new Error('Temporary unavailable verification') })
    queue.receive({ revision: 0, instructions: [] }); queue.add('Avoid vocals.', 'one'); queue.add('Use five sections.', 'two'); await tick()
    expect(queue.failed).toBe(true); expect(queue.pending.map(item => item.id)).toEqual(['one', 'two'])
    callbacks.send.mockImplementation(async (instruction, index) => ({ status: 'updating', revision: index + 1, instructions: [...queue.acknowledged, instruction] }))
    queue.retry(); await tick()
    expect(callbacks.send.mock.calls.map(call => call[0].id)).toEqual(['one', 'one', 'two'])
    expect(queue.pending).toEqual([])
  })

  it('deduplicates identical IDs and rejects reusing an ID for different text', async () => {
    const wait = deferred<InstructionResult>(); const { queue, callbacks } = fixture(() => wait.promise)
    queue.receive({ revision: 0, instructions: [] }); queue.add('Avoid vocals.', 'one'); queue.add('Avoid vocals.', 'one')
    expect(callbacks.send).toHaveBeenCalledTimes(1)
    expect(() => queue.add('Use vocals.', 'one')).toThrow('different text')
    wait.resolve({ status: 'updating', revision: 1, instructions: queue.submitted }); await tick()
  })

  it('does not roll a newer streaming reset back when an older HTTP acknowledgement arrives', async () => {
    const wait = deferred<InstructionResult>(); const { queue } = fixture(() => wait.promise)
    queue.receive({ revision: 0, instructions: [] }); queue.add('Avoid vocals.', 'one'); queue.add('Start gently.', 'two')
    queue.receive({ revision: 2, instructions: queue.submitted })
    wait.resolve({ status: 'updating', revision: 1, instructions: [queue.submitted[0]] }); await tick()
    expect(queue.revision).toBe(2); expect(queue.pending).toEqual([])
    expect(queue.receive({ revision: 0, instructions: [] })).toBe(false)
  })

  it('returns unaccepted instructions as ordered follow-ups when completion wins', async () => {
    const response = accepted()
    const { queue, callbacks } = fixture(async () => ({ status: 'completed', revision: 0, instructions: [], response }))
    queue.receive({ revision: 0, instructions: [] }); queue.add('Avoid vocals.', 'one'); queue.add('Start gently.', 'two'); await tick()
    expect(callbacks.completed).toHaveBeenCalledWith(response); expect(callbacks.send).toHaveBeenCalledTimes(1)
    expect(queue.finish(response).map(item => item.id)).toEqual(['one', 'two'])
  })

  it('does not repeat an instruction already included in the accepted answer', () => {
    const initial = [{ id: 'one', text: 'Avoid vocals.' }]
    const { queue } = fixture(async () => { throw new Error('unused') }, initial)
    expect(queue.finish(accepted(initial))).toEqual([])
  })

  it('Stop aborts the update and forbids delayed acknowledgements from restarting work', async () => {
    const wait = deferred<InstructionResult>(); const { queue, callbacks } = fixture(() => wait.promise)
    queue.receive({ revision: 0, instructions: [] }); queue.add('Avoid vocals.', 'one'); queue.add('Start gently.', 'two')
    const signal = callbacks.send.mock.calls[0][2]; queue.stop(); expect(signal.aborted).toBe(true)
    wait.resolve({ status: 'updating', revision: 1, instructions: [queue.submitted[0]] }); await tick()
    expect(callbacks.send).toHaveBeenCalledTimes(1); expect(callbacks.acknowledged).not.toHaveBeenCalled()
    expect(queue.submitted).toHaveLength(2)
  })

  it('completion aborts a pending update and trusts the final saved instruction IDs', async () => {
    const wait = deferred<InstructionResult>(); const { queue, callbacks } = fixture(() => wait.promise)
    queue.receive({ revision: 0, instructions: [] }); queue.add('Avoid vocals.', 'one')
    expect(queue.finish(accepted()).map(item => item.id)).toEqual(['one'])
    expect(callbacks.send.mock.calls[0][2].aborted).toBe(true)
    wait.reject(new DOMException('Cancelled', 'AbortError')); await tick()
    expect(callbacks.failure).not.toHaveBeenCalled()
  })

  it('bounds the original plus all instructions without consuming rejected text', () => {
    const { queue } = fixture(async () => { throw new Error('unused') })
    expect(() => queue.add('x'.repeat(8000), 'one')).toThrow('8,000'); expect(queue.submitted).toEqual([])
    for (let index = 0; index < 16; index++) queue.add('x', String(index))
    expect(() => queue.add('last', 'seventeen')).toThrow('16 additional')
  })

  it('keeps effective text and delivery code identical in all maintained sources', () => {
    const original = 'Plan a 60-minute house set.'
    expect(instructionText(original, [{ id: 'one', text: 'Start gently.' }, { id: 'two', text: 'Avoid vocals.' }]))
      .toBe(original + '\n\nAdditional instruction 1:\nStart gently.\n\nAdditional instruction 2:\nAvoid vocals.')
    const native = readFileSync(resolve(process.cwd(), 'src/components/lyrics/copilot/steering.ts'), 'utf8')
    expect(readFileSync(resolve(process.cwd(), '../frontend/src/steering.ts'), 'utf8')).toBe(native)
    expect(readFileSync(resolve(process.cwd(), 'integrations/dj-bot/src/steering.ts'), 'utf8')).toBe(native)
  })
})
