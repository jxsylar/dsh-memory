declare module '@deepseek-ai/dsh-agent' {
  export function installModelSelection(context: unknown, legacySelection?: {
    current: { provider: string; model: string } | undefined
    assembled: { provider: string; model: string } | undefined
  }): () => void
}

declare module '@deepseek-ai/dsh-llm' {
  export function createUserMessage(input: {
    content: Array<{ type: 'text'; text: string }>
    source: { kind: 'plugin:dsh-memory' }
  }): unknown
}

declare module '@deepseek-ai/dsh-session' {
  export type SessionId = string & { readonly __sessionId: unique symbol }
  export function SessionId(value: string): SessionId
}

declare module '@deepseek-ai/dsh-session-store' {
  export function foldSurface(events: readonly unknown[], projections?: readonly unknown[]): {
    readonly nodes: readonly number[]
    readonly projectedMessages: ReadonlyMap<number, unknown>
  }
}

declare module '@deepseek-ai/schemastery' {
  interface Schema {
    default(value: unknown): Schema
    min(value: number): Schema
    step(value: number): Schema
  }

  const z: {
    object(shape: Record<string, Schema>): Schema
    string(): Schema
    number(): Schema
  }

  export default z
}
