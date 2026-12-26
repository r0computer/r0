// U-tools: tool calls (OpenAI's format). Definitions, calls and results travel inside the sealed body like any other
// text, so r0 sees none of them. The program runs its tools itself: nothing here runs, fetches or signs anything.
import { canonical } from './receipt.ts';

export interface ToolCall { id: string; type: 'function'; function: { name: string; /** JSON text, as the model wrote it: check it before use */ arguments: string } }
export interface Tool { type: 'function'; function: { name: string; description?: string; parameters?: Record<string, unknown>; strict?: boolean } }
export type ToolChoice = 'none' | 'auto' | 'required' | { type: 'function'; function: { name: string } };
/** One piece of a call in a stream: `index` says which call it belongs to. */
export interface ToolCallDelta { index: number; id?: string; type?: 'function'; function?: { name?: string; arguments?: string } }

const NAME = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_CALLS = 128, MAX_ARGS = 1_000_000;
const obj = (x: unknown): x is Record<string, any> => !!x && typeof x === 'object' && !Array.isArray(x);

/** The tools of a request, or why they cannot be used. */
export function readTools(x: unknown): Tool[] | string {
  if (!Array.isArray(x)) return 'tools must be an array';
  if (x.length > MAX_CALLS) return `at most ${MAX_CALLS} tools`;
  const seen = new Set<string>();
  for (const [i, t] of x.entries()) {
    if (!obj(t) || t.type !== 'function' || !obj(t.function) || typeof t.function.name !== 'string' || !NAME.test(t.function.name)) {
      // NIGHT-4z: the forms of other APIs, named, with the form wanted here
      const form = `{ "type": "function", "function": { "name": "${obj(t) && typeof (t.name ?? t.function?.name) === 'string' && NAME.test(t.name ?? t.function.name) ? t.name ?? t.function.name : 'get_weather'}", "description": "...", "parameters": { "type": "object", "properties": { ... } } } }`;
      if (obj(t) && !obj(t.function) && typeof t.name === 'string' && (t.input_schema !== undefined || t.type === undefined)) return `tools[${i}] is in the Anthropic API's form (name and input_schema at the top); here each tool is ${form}`;
      if (obj(t) && !obj(t.function) && typeof t.name === 'string') return `tools[${i}] has its name outside "function" (the form of OpenAI's Responses API); chat completions take ${form}`;
      if (obj(t) && obj(t.function) && typeof t.function.name === 'string' && !NAME.test(t.function.name)) return `tools[${i}]: the name ${JSON.stringify(t.function.name).slice(0, 70)} may have only letters, digits, _ and - (at most 64)`;
      return `tools[${i}] needs type "function" and a function with a name (letters, digits, _ and -, at most 64), such as ${form}`;
    }
    if (t.function.description !== undefined && typeof t.function.description !== 'string') return `tool ${t.function.name}: description must be a text`;
    if (t.function.parameters !== undefined && !obj(t.function.parameters)) return `tool ${t.function.name}: parameters must be a JSON schema object`;
    if (seen.has(t.function.name)) return `two tools are called ${t.function.name}`;
    seen.add(t.function.name);
  }
  return x as Tool[];
}
export function readToolChoice(x: unknown, tools: Tool[]): ToolChoice | undefined {
  if (x === 'none' || x === 'auto' || x === 'required') return x;
  if (obj(x) && x.type === 'function' && tools.some((t) => t.function.name === x.function?.name)) return { type: 'function', function: { name: x.function.name } };
  return undefined;
}
/** The calls of an earlier answer, as a program sends them back. */
export function readToolCalls(x: unknown): ToolCall[] | undefined {
  if (!Array.isArray(x) || !x.length || x.length > MAX_CALLS) return undefined;
  const out: ToolCall[] = [];
  for (const c of x) {
    if (!obj(c) || typeof c.id !== 'string' || !c.id || !obj(c.function) || typeof c.function.name !== 'string' || typeof c.function.arguments !== 'string') return undefined;
    out.push({ id: c.id, type: 'function', function: { name: c.function.name, arguments: c.function.arguments } });
  }
  return out;
}

/** Puts the pieces of a streamed answer's calls together. */
export class ToolCallReader {
  private at = new Map<number, ToolCall>();
  private size = 0;
  /** Takes `delta.tool_calls` of one event and returns the usable pieces of it. */
  push(x: unknown): ToolCallDelta[] {
    if (!Array.isArray(x)) return [];
    const out: ToolCallDelta[] = [];
    x.forEach((d, k) => {
      if (!obj(d)) return;
      const index = Number.isInteger(d.index) && d.index >= 0 ? d.index as number : k;
      const f = obj(d.function) ? d.function : {};
      const name = typeof f.name === 'string' ? f.name : '', args = typeof f.arguments === 'string' ? f.arguments : '';
      let c = this.at.get(index);
      const fresh = !c;
      if (!c) {
        if (this.at.size >= MAX_CALLS) return;
        c = { id: '', type: 'function', function: { name: '', arguments: '' } };
        this.at.set(index, c);
      }
      this.size += args.length;
      if (this.size > MAX_ARGS) throw Object.assign(new Error('the tool calls of this answer are too long'), { started: true });
      const id = c.id ? undefined : typeof d.id === 'string' && d.id ? d.id : fresh ? `call_${index}` : undefined; // some servers send no id
      if (id) c.id = id;
      const named = !!name && !c.function.name; // sent once; some servers repeat it with every piece
      if (named) c.function.name = name;
      c.function.arguments += args;
      out.push({ index, ...(id ? { id, type: 'function' as const } : {}), function: { ...(named ? { name } : {}), arguments: args } });
    });
    return out;
  }
  calls(): ToolCall[] { return [...this.at.entries()].sort((a, b) => a[0] - b[0]).map(([, c]) => c).filter((c) => c.function.name); }
}

type Msg = { role: string; content: unknown; tool_calls?: ToolCall[]; tool_call_id?: string };
/** A receipt holds texts only. Tools, calls and results are written into it as text in one fixed form, so it covers what
 *  the model was offered, what it asked for and what it was told. */
export function receiptMessages(messages: Msg[], tools?: Tool[]): { role: string; content: string }[] {
  const out = messages.map((m) => ({ role: m.role === 'tool' ? 'user' : m.role, content: m.role === 'tool' ? `[tool result ${m.tool_call_id}] ${m.content}` : withCalls(String(m.content ?? ''), m.tool_calls) }));
  return tools?.length ? [{ role: 'system', content: `[tools] ${canonical(tools)}` }, ...out] : out;
}
export const withCalls = (text: string, calls?: ToolCall[]): string => (calls?.length ? `${text}${text ? '\n' : ''}[tool calls] ${canonical(calls)}` : text);
