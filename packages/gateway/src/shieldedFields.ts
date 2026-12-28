// Shielded request fields (PHALA-shield: shared by the gateway and the forwarder enclave, so both rebuild a request by
// exactly the same rules). Pure functions, no imports: the forwarder's measured code stays small.

/** What the rules need to know about a model. */
export interface FieldModel { name: string; maxOutput: number; /** takes tools (programs only) */ tools?: boolean }

/** Text messages only, at most one leading system message. */
export function cleanMessages(x: unknown): { role: 'system' | 'user' | 'assistant'; content: string }[] | undefined {
  if (!Array.isArray(x) || !x.length || x.length > 2000) return undefined;
  const out: { role: 'system' | 'user' | 'assistant'; content: string }[] = [];
  for (const [i, m] of x.entries()) {
    if (!m || typeof m !== 'object' || typeof m.content !== 'string' || !['system', 'user', 'assistant'].includes(m.role)) return undefined;
    if (m.role === 'system' && i > 0) return undefined;
    out.push({ role: m.role, content: m.content });
  }
  return out[out.length - 1].role === 'user' ? out : undefined;
}

/** S1-dev: a program request rebuilt from fixed fields, or the reason it is refused. Tools only as functions with a
 *  plain name, a description and a JSON schema; their calls and results only as the OpenAI shape. No other option of
 *  the body (provider, route, models, transforms, plugins, user, temperature, ...) is read. */
export function programRequest(b: any, m: FieldModel): { messages: unknown[]; maxTokens: number; tools?: unknown[]; toolChoice?: 'auto' | 'none' | 'required' } | string {
  const maxTokens = Number.isSafeInteger(b?.max_tokens) && b.max_tokens > 0 ? Math.min(b.max_tokens, m.maxOutput) : m.maxOutput;
  let tools: unknown[] | undefined;
  if (b?.tools !== undefined) {
    if (!m.tools) return `${m.name} does not take tools in Shielded mode`;
    tools = cleanTools(b.tools);
    if (!tools) return 'tools must be up to 64 functions with a name (letters, digits, _ and -), a description and a JSON schema';
  }
  const tc = b?.tool_choice;
  if (tc !== undefined && !(tools && ['auto', 'none', 'required'].includes(tc))) return 'tool_choice must be auto, none or required, with tools';
  const messages = cleanProgramMessages(b?.messages, !!tools);
  if (!messages) return tools ? 'messages must be text with roles system, user, assistant and tool (tool calls as functions)' : 'messages must be text with roles system, user and assistant';
  return { messages, maxTokens, ...(tools ? { tools, toolChoice: tc ?? 'auto' } : {}) };
}
const TOOL_NAME = /^[A-Za-z0-9_-]{1,64}$/;
export function cleanTools(x: unknown): unknown[] | undefined {
  if (!Array.isArray(x) || !x.length || x.length > 64) return undefined;
  const out: unknown[] = [];
  for (const t of x) {
    const f = t?.type === 'function' ? t.function : undefined;
    if (!f || typeof f.name !== 'string' || !TOOL_NAME.test(f.name)) return undefined;
    if (f.description !== undefined && (typeof f.description !== 'string' || f.description.length > 4000)) return undefined;
    if (f.parameters !== undefined && (!f.parameters || typeof f.parameters !== 'object' || Array.isArray(f.parameters) || JSON.stringify(f.parameters).length > 16_000)) return undefined;
    out.push({ type: 'function', function: { name: f.name, ...(f.description !== undefined ? { description: f.description } : {}), ...(f.parameters !== undefined ? { parameters: JSON.parse(JSON.stringify(f.parameters)) } : {}) } });
  }
  return out;
}
/** Text messages; with tools also assistant tool calls and tool results. At most one leading system message. */
export function cleanProgramMessages(x: unknown, tools: boolean): unknown[] | undefined {
  if (!tools) return cleanMessages(x);
  if (!Array.isArray(x) || !x.length || x.length > 2000) return undefined;
  const out: unknown[] = [];
  for (const [i, m] of x.entries()) {
    if (!m || typeof m !== 'object') return undefined;
    if (m.role === 'system' && i > 0) return undefined;
    if (m.role === 'tool') {
      if (typeof m.tool_call_id !== 'string' || m.tool_call_id.length > 128 || typeof m.content !== 'string') return undefined;
      out.push({ role: 'tool', tool_call_id: m.tool_call_id, content: m.content }); continue;
    }
    if (m.role === 'assistant' && m.tool_calls !== undefined) {
      if (!Array.isArray(m.tool_calls) || !m.tool_calls.length || m.tool_calls.length > 64 || !(m.content === null || m.content === undefined || typeof m.content === 'string')) return undefined;
      const calls = [];
      for (const c of m.tool_calls) {
        if (typeof c?.id !== 'string' || c.id.length > 128 || c.type !== 'function' || typeof c.function?.name !== 'string' || !TOOL_NAME.test(c.function.name) || typeof c.function.arguments !== 'string') return undefined;
        calls.push({ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } });
      }
      out.push({ role: 'assistant', content: typeof m.content === 'string' ? m.content : null, tool_calls: calls }); continue;
    }
    if (typeof m.content !== 'string' || !['system', 'user', 'assistant'].includes(m.role)) return undefined;
    out.push({ role: m.role, content: m.content });
  }
  const last: any = out[out.length - 1];
  return last.role === 'user' || last.role === 'tool' ? out : undefined;
}
/** Pieces of streamed tool calls, only index, id, type and the function's name and arguments. */
export function toolCallDeltas(x: unknown): unknown[] | undefined {
  if (!Array.isArray(x) || !x.length) return undefined;
  const out = x.filter((c) => c && Number.isSafeInteger(c.index)).map((c) => ({ index: c.index, ...(typeof c.id === 'string' ? { id: c.id } : {}), ...(c.type === 'function' ? { type: 'function' } : {}),
    ...(c.function && typeof c.function === 'object' ? { function: { ...(typeof c.function.name === 'string' ? { name: c.function.name } : {}), ...(typeof c.function.arguments === 'string' ? { arguments: c.function.arguments } : {}) } } : {}) }));
  return out.length ? out : undefined;
}

