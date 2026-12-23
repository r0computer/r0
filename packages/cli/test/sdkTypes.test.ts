// X3f: the hand-written types of @r0computer/sdk must fit the source. The assignments below are checked by tsc (build).
import { it, expect } from 'vitest';
import type * as pkg from '../sdk/index.d.ts';
import * as src from '../src/browser.ts';
type Make<T> = new (o: pkg.R0Options) => T;
const cls: Make<Pick<pkg.R0, 'models'>> = src.R0;
const err: new (m: string, t: string, s?: number) => pkg.R0Error = src.R0Error;
// every option of the package exists in the source with a fitting type, and the results fit what the package promises
const opts = (o: pkg.R0Options): src.R0Options => o;
type Create = src.R0['chat']['completions']['create'];
const plain = async (c: Create, p: pkg.CompletionParams & { stream?: false }): Promise<pkg.Completion> => c(p);
const streamed = async (c: Create, p: pkg.CompletionParams & { stream: true }): Promise<AsyncIterable<pkg.Chunk>> => c(p);
const check = async (r: src.R0, x: pkg.Receipt): ReturnType<pkg.R0['receipts']['verify']> => r.receipts.verify(x as any);
const share = async (r: src.R0, x: string): ReturnType<pkg.R0['receipts']['verifyShare']> => r.receipts.verifyShare(x);
it('exports what the types say', () => { expect(Object.keys(src).sort()).toEqual(['R0', 'R0Error']); expect([cls, err, opts, plain, streamed, check, share].every((x) => typeof x === 'function')).toBe(true); });
