/**
 * JSONL envelope parsers for the generic CLI adapters.
 *
 * Every family reduces to one interface: a line (already parsed JSON) in, and
 * the same normalized calls out (`text`, `thinking`, `toolUse`, `toolResult`,
 * `result`, `error`). The adapter owns the state (accumulated text, the
 * per-message text map, the turn counters) and simply forwards these calls to
 * its sink, so `wiring.ts` and the pet surfaces keep working unchanged.
 *
 * Rules shared by every parser:
 *   - an unknown JSON object is ignored, never thrown on;
 *   - non-JSON stdout is kept by the adapter as a raw fallback, not here;
 *   - tools are emitted in one normalized shape (`id`, `name`, `input`);
 *   - a family may finish the turn itself (`result`) or leave it to the process
 *     exit (`exit-finished`), which is the only honest end for a CLI that
 *     prints no terminal event.
 */
import type { ParserId } from './specs'

export interface NormalizedToolUse {
  id: string
  name: string
  input: Record<string, unknown>
}

export interface NormalizedToolResult {
  tool_use_id: string
  content: unknown
  is_error: boolean
}

/**
 * What a parser hands back per line. `undefined` text/thinking means "nothing
 * on this line"; `result` and `error` are how the turn may end.
 */
export interface ParseOutput {
  text?: string
  /** When set, the text is a delta (append); when false, it is a full body. */
  textIsDelta?: boolean
  /** Key grouping incremental bodies of the same assistant message. */
  textKey?: string
  thinking?: string
  toolUse?: NormalizedToolUse
  toolResult?: NormalizedToolResult
  /**
   * A single line may carry several blocks (Gemini's `message` content array).
   * These carry all of them; the adapter emits each in order.
   */
  toolUses?: NormalizedToolUse[]
  toolResults?: NormalizedToolResult[]
  /** The engine reported a terminal result: finish the turn with this. */
  result?: { subtype: 'success' | 'error'; text?: string; usage?: unknown; error?: string; durationMs?: number }
  /** An in-band error sentence; the adapter decides when it ends the turn. */
  error?: string
  /** The envelope's own type, for the Gemini `init`/`tool_*` legacy path. */
  init?: { model?: string; cwd?: string; tools?: unknown[] }
}

export interface ParserContext {
  /** A monotonically increasing synthetic id for events that lack one. */
  nextId: () => string
}

function asRecord(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

function str(value: unknown): string {
  return typeof value === 'string' ? value : ''
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** A tool-result body in whatever shape a family prints it. */
function toolResultOf(record: Record<string, unknown>): NormalizedToolResult {
  const id = str(record.tool_use_id) || str(record.tool_id) || str(record.id) || str(record.toolUseId)
  const content = record.content ?? record.output ?? record.result ?? record.output_text ?? ''
  const isError = record.is_error === true
    || record.isError === true
    || record.status === 'error'
    || record.status === 'failed'
  return { tool_use_id: id, content, is_error: isError }
}

function toolUseOf(
  ctx: ParserContext,
  name: unknown,
  input: unknown,
  id?: unknown,
): NormalizedToolUse {
  return {
    id: str(id) || ctx.nextId(),
    name: str(name) || 'tool',
    input: asRecord(input) ?? {},
  }
}

// ── Gemini / Qwen ───────────────────────────────────────────────────────
// Preserved byte-for-byte from the pre-roster adapter's event switch.
function parseGemini(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  switch (type) {
    case 'init':
      return {
        init: {
          model: str(event.model),
          cwd: str(event.cwd),
          tools: Array.isArray(event.tools) ? event.tools : [],
        },
      }
    case 'message':
    case 'assistant': {
      const message = asRecord(event.message)
      const role = str(event.role) || str(message?.role)
      if (role === 'user' || role === 'tool') return undefined
      const key = str(event.id) || str(event.message_id) || 'assistant'
      const delta = event.delta === true
      const content = event.content ?? message?.content ?? event.text
      if (typeof content === 'string') return content ? { text: content, textIsDelta: delta, textKey: key } : undefined
      if (!Array.isArray(content)) return undefined
      const out: ParseOutput = {}
      const toolUses: NormalizedToolUse[] = []
      const toolResults: NormalizedToolResult[] = []
      for (const block of content) {
        const b = asRecord(block)
        if (!b) continue
        if (b.type === 'text' && typeof b.text === 'string') {
          out.text = (out.text ? `${out.text}${b.text}` : b.text)
          out.textIsDelta = delta
          out.textKey = key
        } else if (b.type === 'tool_use' && typeof b.id === 'string') {
          toolUses.push({ id: b.id, name: str(b.name) || 'tool', input: asRecord(b.input) ?? {} })
        } else if (b.type === 'tool_result') {
          toolResults.push({
            tool_use_id: str(b.tool_use_id),
            content: b.content,
            is_error: b.is_error === true,
          })
        }
      }
      if (toolUses.length) out.toolUses = toolUses
      if (toolResults.length) out.toolResults = toolResults
      return out.text || out.toolUses || out.toolResults ? out : undefined
    }
    case 'content_block_delta': {
      const delta = asRecord(event.delta)
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
        return { text: delta.text, textIsDelta: true, textKey: 'assistant' }
      }
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        return { thinking: delta.thinking }
      }
      return undefined
    }
    case 'tool_use':
    case 'tool_call': {
      const name = event.tool_name ?? event.name
      const id = event.tool_id ?? event.id
      const input = event.parameters ?? event.input ?? event.args ?? {}
      return { toolUse: toolUseOf(ctx, name, input, id) }
    }
    case 'tool_result':
      return { toolResult: toolResultOf(event) }
    case 'thought':
    case 'thinking':
    case 'thought_summary': {
      const text = str(event.content) || str(event.text)
      return text ? { thinking: text } : undefined
    }
    case 'error': {
      const message = str(event.message)
        || (asRecord(event.error) ? str((event.error as Record<string, unknown>).message) : '')
        || str(event.error)
        || 'Engine error'
      return { error: message }
    }
    case 'result': {
      const status = str(event.status) || str(event.subtype) || 'success'
      const finalText = str(event.result) || str(event.response) || undefined
      const durationMs = num(event.duration_ms)
        ?? num(asRecord(event.stats)?.duration_ms)
      return {
        result: {
          subtype: status === 'success' ? 'success' : 'error',
          ...(finalText !== undefined ? { text: finalText } : {}),
          usage: event.stats ?? event.usage,
          ...(status === 'success' ? {} : { error: str(event.error) || 'Engine error' }),
          ...(durationMs !== undefined ? { durationMs } : {}),
        },
      }
    }
    default:
      return undefined
  }
}

// ── claude-compatible (CodeBuddy, Qoder) ────────────────────────────────
// `system/init`, `assistant` with Anthropic content blocks, `result`.
function parseClaudeCompatible(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  switch (type) {
    case 'system': {
      if (str(event.subtype) === 'init') {
        return {
          init: {
            model: str(event.model),
            cwd: str(event.cwd),
            tools: Array.isArray(event.tools) ? event.tools : [],
          },
        }
      }
      return undefined
    }
    case 'assistant':
    case 'message': {
      const message = asRecord(event.message) ?? event
      const role = str(message.role)
      if (role === 'user' || role === 'tool') return undefined
      const key = str(message.id) || str(event.id) || 'assistant'
      const content = message.content
      if (typeof content === 'string') {
        return content ? { text: content, textIsDelta: false, textKey: key } : undefined
      }
      if (!Array.isArray(content)) return undefined
      const out: ParseOutput = {}
      for (const block of content) {
        const b = asRecord(block)
        if (!b) continue
        if (b.type === 'text' && typeof b.text === 'string') {
          out.text = out.text ? `${out.text}${b.text}` : b.text
          out.textIsDelta = false
          out.textKey = key
        } else if (b.type === 'tool_use') {
          out.toolUse = toolUseOf(ctx, b.name, b.input, b.id)
        } else if (b.type === 'tool_result') {
          out.toolResult = toolResultOf(b)
        } else if (b.type === 'thinking' && typeof b.thinking === 'string') {
          out.thinking = b.thinking
        }
      }
      return out.text || out.toolUse || out.toolResult || out.thinking ? out : undefined
    }
    case 'content_block_delta': {
      const delta = asRecord(event.delta)
      if (delta?.type === 'text_delta' && typeof delta.text === 'string') {
        return { text: delta.text, textIsDelta: true, textKey: 'assistant' }
      }
      if (delta?.type === 'thinking_delta' && typeof delta.thinking === 'string') {
        return { thinking: delta.thinking }
      }
      return undefined
    }
    case 'result': {
      const status = str(event.subtype) || str(event.status) || 'success'
      const finalText = str(event.result) || str(event.response) || undefined
      return {
        result: {
          subtype: status === 'success' ? 'success' : 'error',
          ...(finalText !== undefined ? { text: finalText } : {}),
          usage: event.usage ?? event.stats,
          ...(status === 'success' ? {} : { error: str(event.error) || str(event.result) || `Turn ended with ${status}` }),
        },
      }
    }
    default:
      return undefined
  }
}

// ── opencode (OpenCode, MiMo) ───────────────────────────────────────────
// `part`-wrapped `text`/`tool_use`, `step_finish` usage. No final result:
// the turn ends on process exit after the text is accumulated.
function parseOpencode(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  if (type === 'part' || type === 'message.part.updated') {
    const part = asRecord(event.part) ?? asRecord(event.properties) ?? event
    const kind = str(part.type) || str(part.kind)
    const id = str(part.id) || str(part.callID) || ctx.nextId()
    if (kind === 'text') {
      const text = str(part.text) || str(part.content)
      return text ? { text, textIsDelta: false, textKey: id } : undefined
    }
    if (kind === 'reasoning' || kind === 'thinking') {
      const text = str(part.text) || str(part.content)
      return text ? { thinking: text } : undefined
    }
    if (kind === 'tool' || kind === 'tool_use' || kind === 'tool-call') {
      const state = asRecord(part.state)
      const status = str(state?.status) || str(part.status)
      if (status === 'completed' || status === 'error' || status === 'failed') {
        const output = state?.output ?? part.output ?? part.result ?? ''
        return {
          toolResult: {
            tool_use_id: str(part.callID) || str(part.id),
            content: output,
            is_error: status === 'error' || status === 'failed',
          },
        }
      }
      return {
        toolUse: {
          id: str(part.callID) || str(part.id) || ctx.nextId(),
          name: str(part.tool) || str(part.name) || 'tool',
          input: asRecord(state?.input) ?? asRecord(part.input) ?? {},
        },
      }
    }
    return undefined
  }
  if (type === 'step_finish' || type === 'step-finish') {
    // Usage only; the turn is not over (a session may run several steps).
    return undefined
  }
  if (type === 'error') {
    return { error: str(event.message) || str(asRecord(event.error)?.message) || 'Engine error' }
  }
  return undefined
}

// ── cursor ──────────────────────────────────────────────────────────────
// `system`, `assistant.message.content[]`, `tool_call` started/completed,
// `result`.
function parseCursor(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  if (type === 'system' || type === 'init') {
    return { init: { model: str(event.model), cwd: str(event.cwd), tools: [] } }
  }
  if (type === 'assistant' || type === 'assistant.message' || type === 'message') {
    const message = asRecord(event.message) ?? event
    const key = str(message.id) || str(event.id) || 'assistant'
    const content = message.content ?? event.content
    if (typeof content === 'string') {
      return content ? { text: content, textIsDelta: false, textKey: key } : undefined
    }
    if (Array.isArray(content)) {
      const out: ParseOutput = {}
      for (const block of content) {
        const b = asRecord(block)
        if (!b) continue
        if (b.type === 'text' && typeof b.text === 'string') {
          out.text = out.text ? `${out.text}${b.text}` : b.text
          out.textIsDelta = false
          out.textKey = key
        }
      }
      return out.text ? out : undefined
    }
    return undefined
  }
  if (type === 'tool_call' || type === 'tool_use') {
    const status = str(event.status)
    const id = str(event.call_id) || str(event.tool_id) || str(event.id)
    if (status === 'completed' || status === 'failed' || status === 'error' || event.result !== undefined) {
      return {
        toolResult: {
          tool_use_id: id,
          content: event.result ?? event.output ?? '',
          is_error: status === 'failed' || status === 'error',
        },
      }
    }
    return { toolUse: toolUseOf(ctx, event.name ?? event.tool_name, event.args ?? event.input ?? event.arguments, id) }
  }
  if (type === 'result') {
    const status = str(event.subtype) || str(event.status) || 'success'
    return {
      result: {
        subtype: status === 'success' ? 'success' : 'error',
        ...(str(event.result) ? { text: str(event.result) } : {}),
        usage: event.usage ?? event.stats,
        ...(status === 'success' ? {} : { error: str(event.error) || `Turn ended with ${status}` }),
      },
    }
  }
  if (type === 'error') return { error: str(event.message) || 'Engine error' }
  return undefined
}

// ── copilot ────────────────────���────────────────────────────────────────
// `assistant.message` → `data.content`, `tool.execution_start/complete`,
// `result`.
function parseCopilot(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  const data = asRecord(event.data) ?? event
  switch (type) {
    case 'assistant.message':
    case 'assistant.message_delta': {
      const key = str(data.messageId) || str(data.id) || 'assistant'
      const isDelta = type === 'assistant.message_delta' || data.delta === true
      const content = data.content ?? data.text ?? data.deltaContent
      if (typeof content === 'string') return content ? { text: content, textIsDelta: isDelta, textKey: key } : undefined
      if (Array.isArray(content)) {
        let text = ''
        for (const block of content) {
          const b = asRecord(block)
          if (b?.type === 'text' && typeof b.text === 'string') text += b.text
        }
        return text ? { text, textIsDelta: isDelta, textKey: key } : undefined
      }
      return undefined
    }
    case 'assistant.reasoning':
    case 'assistant.thinking': {
      const text = str(data.content) || str(data.text)
      return text ? { thinking: text } : undefined
    }
    case 'tool.execution_start': {
      return { toolUse: toolUseOf(ctx, data.toolName ?? data.name, data.arguments ?? data.input, data.toolCallId ?? data.id) }
    }
    case 'tool.execution_complete':
    case 'tool.execution_end': {
      const result = asRecord(data.result)
      return {
        toolResult: {
          tool_use_id: str(data.toolCallId) || str(data.id),
          content: result?.content ?? data.result ?? data.output ?? '',
          is_error: data.success === false || str(data.status) === 'error',
        },
      }
    }
    case 'result': {
      const status = str(data.exitCode !== undefined ? (data.exitCode === 0 ? 'success' : 'error') : data.subtype)
      const finalText = str(data.result) || str(event.result) || undefined
      return {
        result: {
          subtype: status === 'success' ? 'success' : 'error',
          ...(finalText !== undefined ? { text: finalText } : {}),
          usage: data.usage ?? event.usage,
          ...(status === 'success' ? {} : { error: str(data.error) || 'Turn ended with an error' }),
        },
      }
    }
    case 'error':
      return { error: str(data.message) || 'Engine error' }
    default:
      return undefined
  }
}

// ── kimi ────────────────────────────────────────────────────────────────
// Rows keyed by `role`: assistant content + `tool_calls`; tool rows.
function parseKimi(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const role = str(event.role) || str(asRecord(event.message)?.role)
  const message = asRecord(event.message) ?? event
  if (role === 'tool' || role === 'tool_result') {
    const id = str(event.tool_call_id) || str(event.id) || str(message.tool_call_id)
    return { toolResult: { tool_use_id: id, content: message.content ?? event.content ?? '', is_error: false } }
  }
  if (role === 'assistant') {
    const key = str(event.id) || 'assistant'
    const out: ParseOutput = {}
    const content = message.content ?? event.content
    if (typeof content === 'string') {
      if (content) { out.text = content; out.textIsDelta = false; out.textKey = key }
    } else if (Array.isArray(content)) {
      for (const block of content) {
        const b = asRecord(block)
        if (b?.type === 'text' && typeof b.text === 'string') {
          out.text = out.text ? `${out.text}${b.text}` : b.text
          out.textIsDelta = false
          out.textKey = key
        }
      }
    }
    const calls = event.tool_calls ?? message.tool_calls
    if (Array.isArray(calls) && calls.length > 0) {
      const call = asRecord(calls[0])
      const fn = asRecord(call?.function)
      if (call) {
        let input = call.function && typeof call.function === 'object' ? fn?.arguments : call.arguments
        if (typeof input === 'string') {
          try { input = JSON.parse(input) } catch { input = { raw: input } }
        }
        out.toolUse = toolUseOf(ctx, fn?.name ?? call.name, input, call.id)
      }
    }
    return out.text || out.toolUse ? out : undefined
  }
  if (str(event.type) === 'result') {
    const status = str(event.subtype) || str(event.status) || 'success'
    return {
      result: {
        subtype: status === 'success' ? 'success' : 'error',
        ...(str(event.result) ? { text: str(event.result) } : {}),
        usage: event.usage,
        ...(status === 'success' ? {} : { error: str(event.error) || `Turn ended with ${status}` }),
      },
    }
  }
  if (str(event.type) === 'error') return { error: str(event.message) || 'Engine error' }
  return undefined
}

// ── grok ────────────────────────────────────────────────────────────────
// `thought`/`text`/`tool_call`/`tool_call_update`/`end`. Also accepts the
// `stream-json` spelling: a line may wrap the payload in `{type, ...}` directly
// or in `{event, data}`; both are handled by reading `event` as the type and
// `data` as the body when present.
function parseGrok(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  const data = asRecord(event.data) ?? event
  switch (type) {
    case 'thought':
    case 'thinking': {
      const text = str(data.text) || str(data.content) || str(data.thought)
      return text ? { thinking: text } : undefined
    }
    case 'text':
    case 'message':
    case 'assistant': {
      const key = str(data.id) || str(data.messageId) || 'assistant'
      const text = str(data.text) ?? ''
      const content = data.content ?? data.text
      if (typeof content === 'string') {
        return content ? { text: content, textIsDelta: data.delta === true, textKey: key } : undefined
      }
      const body = str(data.content) || text
      return body ? { text: body, textIsDelta: data.delta === true, textKey: key } : undefined
    }
    case 'tool_call': {
      return { toolUse: toolUseOf(ctx, data.name ?? data.toolName, data.arguments ?? data.input, data.id ?? data.callId) }
    }
    case 'tool_call_update':
    case 'tool_result': {
      return {
        toolResult: {
          tool_use_id: str(data.id) || str(data.callId) || str(data.tool_call_id),
          content: data.output ?? data.result ?? data.content ?? '',
          is_error: str(data.status) === 'error' || data.is_error === true,
        },
      }
    }
    case 'end':
    case 'result':
    case 'done': {
      const status = str(data.subtype) || str(data.status) || (data.error ? 'error' : 'success')
      return {
        result: {
          subtype: status === 'success' ? 'success' : 'error',
          ...(str(data.result) ? { text: str(data.result) } : {}),
          usage: data.usage ?? data.stats,
          ...(status === 'success' ? {} : { error: str(data.error) || `Turn ended with ${status}` }),
        },
      }
    }
    case 'error':
      return { error: str(data.message) || 'Engine error' }
    default:
      return undefined
  }
}

// ── codewhale ───────────────────────────────────────────────────────────
// `content`/`tool_use`/`tool_result`/`done`/`error`.
function parseCodewhale(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  switch (type) {
    case 'content':
    case 'text':
    case 'message': {
      const key = str(event.id) || 'assistant'
      const content = event.content ?? event.text
      if (typeof content === 'string') return content ? { text: content, textIsDelta: event.delta === true, textKey: key } : undefined
      return undefined
    }
    case 'thinking':
    case 'reasoning': {
      const text = str(event.content) || str(event.text)
      return text ? { thinking: text } : undefined
    }
    case 'tool_use':
    case 'tool_call': {
      return { toolUse: toolUseOf(ctx, event.name ?? event.tool_name, event.input ?? event.arguments, event.id ?? event.tool_id) }
    }
    case 'tool_result': {
      return { toolResult: toolResultOf(event) }
    }
    case 'done':
    case 'result': {
      const status = str(event.subtype) || str(event.status) || 'success'
      return {
        result: {
          subtype: status === 'success' ? 'success' : 'error',
          ...(str(event.result) ? { text: str(event.result) } : {}),
          usage: event.usage,
          ...(status === 'success' ? {} : { error: str(event.error) || `Turn ended with ${status}` }),
        },
      }
    }
    case 'error':
      return { error: str(event.message) || str(asRecord(event.error)?.message) || 'Engine error' }
    default:
      return undefined
  }
}

// ── minimax ─────────────────────────────────────────────────────────────
// `item.completed` with `item.type` agent_message/reasoning/tool_call/
// command_execution/file_change/mcp_tool_call, `turn.completed`, `exec.completed`,
// `turn.failed`.
function parseMinimax(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  if (type === 'item.completed' || type === 'item.started' || type === 'item.updated') {
    const item = asRecord(event.item) ?? event
    const itemType = str(item.type) || str(item.item_type)
    const id = str(item.id) || ctx.nextId()
    if (itemType === 'agent_message' || itemType === 'assistant_message') {
      const text = str(item.text) || str(item.content) || str(item.message)
      if (!text) return undefined
      // `completed` is the full body; `updated` is a delta.
      return { text, textIsDelta: type === 'item.updated', textKey: str(item.id) || 'assistant' }
    }
    if (itemType === 'reasoning' || itemType === 'thinking') {
      const text = str(item.text) || str(item.content)
      return text ? { thinking: text } : undefined
    }
    if (itemType === 'tool_call' || itemType === 'mcp_tool_call' || itemType === 'command_execution' || itemType === 'file_change') {
      const name = str(item.name) || str(item.tool_name) || str(item.command) || itemType
      const input = asRecord(item.arguments) ?? asRecord(item.input) ?? { ...item }
      if (type === 'item.completed') {
        return {
          toolResult: {
            tool_use_id: id,
            content: item.output ?? item.result ?? item.content ?? '',
            is_error: str(item.status) === 'error' || str(item.status) === 'failed',
          },
        }
      }
      return { toolUse: { id, name: name || 'tool', input } }
    }
    return undefined
  }
  if (type === 'turn.completed' || type === 'exec.completed' || type === 'result') {
    const failed = str(event.status) === 'error' || str(event.status) === 'failed'
    return {
      result: {
        subtype: failed ? 'error' : 'success',
        ...(str(event.result) ? { text: str(event.result) } : {}),
        usage: event.usage,
        ...(failed ? { error: str(event.error) || str(event.message) || 'Turn failed' } : {}),
      },
    }
  }
  if (type === 'turn.failed' || type === 'error') {
    return {
      result: {
        subtype: 'error',
        error: str(event.error) || str(event.message) || 'Turn failed',
        usage: event.usage,
      },
    }
  }
  return undefined
}

// ── generic (Kiro, Antigravity, TraeCode, ZCode) ────────────────────────
// Defensive: recognize text/content/result/tool_use/tool_result/error fields
// and always let the process exit finish the turn.
function parseGeneric(event: Record<string, unknown>, ctx: ParserContext): ParseOutput | undefined {
  const type = str(event.type) || str(event.event)
  const data = asRecord(event.data) ?? event

  if (type === 'tool_use' || type === 'tool_call' || type === 'function_call') {
    return { toolUse: toolUseOf(ctx, data.name ?? data.tool_name, data.input ?? data.arguments ?? data.parameters, data.id ?? data.tool_id) }
  }
  if (type === 'tool_result' || type === 'function_result') {
    return { toolResult: toolResultOf(data) }
  }
  if (type === 'error' || data.is_error === true) {
    return { error: str(data.message) || str(data.error) || 'Engine error' }
  }
  if (type === 'result' || type === 'done' || type === 'end') {
    const status = str(data.subtype) || str(data.status) || 'success'
    return {
      result: {
        subtype: status === 'success' ? 'success' : 'error',
        ...(str(data.result) ? { text: str(data.result) } : {}),
        usage: data.usage ?? data.stats,
        ...(status === 'success' ? {} : { error: str(data.error) || `Turn ended with ${status}` }),
      },
    }
  }
  if (type === 'thinking' || type === 'thought' || type === 'reasoning') {
    const text = str(data.text) || str(data.content)
    return text ? { thinking: text } : undefined
  }
  // Any assistant-ish text event. Kept broad because these CLIs are provisional.
  if (type === 'text' || type === 'content' || type === 'message' || type === 'assistant' || type === 'delta') {
    const key = str(data.id) || 'assistant'
    const content = data.content ?? data.text ?? data.delta
    if (typeof content === 'string') {
      return content ? { text: content, textIsDelta: data.delta !== undefined || type === 'delta', textKey: key } : undefined
    }
    return undefined
  }
  return undefined
}

const PARSERS: Record<ParserId, (event: Record<string, unknown>, ctx: ParserContext) => ParseOutput | undefined> = {
  gemini: parseGemini,
  'claude-compatible': parseClaudeCompatible,
  opencode: parseOpencode,
  cursor: parseCursor,
  copilot: parseCopilot,
  kimi: parseKimi,
  grok: parseGrok,
  codewhale: parseCodewhale,
  minimax: parseMinimax,
  generic: parseGeneric,
}

/** Route one parsed JSON object through the family's parser. */
export function parseEngineLine(
  parser: ParserId,
  event: Record<string, unknown>,
  ctx: ParserContext,
): ParseOutput | undefined {
  const fn = PARSERS[parser]
  try {
    return fn(event, ctx)
  } catch {
    // A malformed line for a given family is ignored, never thrown. The
    // adapter keeps the raw stdout as a fallback.
    return undefined
  }
}

export { toolUseOf, toolResultOf }