import { describe, it, expect } from 'vitest';
import { randomBytes } from 'node:crypto';
import { simQuote, bootLog, replay, simEvent } from '../../relay/src/dstackSim.ts';
import { verifyMailMachine, MAIL_APP } from '../src/mailMachine.ts';

// The stand-in quote has no Intel signature, so only that one step (dcap) is replaced; Base is replaced by eth.
const APP = '0x' + 'a1'.repeat(20), COMPOSE = randomBytes(32).toString('hex'), RD = randomBytes(64).toString('hex');
const tee = (allow = true) => ({ app: { contract: APP, rpc: 'x' }, dcap: async () => ({ ok: true, status: 'UpToDate' }),
  eth: async (_to: string, data: string) => '0x' + (data.endsWith(COMPOSE) && allow ? '1' : '0').padStart(64, '0') });
function doc(o: { debug?: boolean; appId?: string; compose?: string; log?: any[]; rd?: string } = {}) {
  const log = o.log ?? bootLog({ compose: COMPOSE, appId: o.appId ?? APP });
  return { tee: 'tdx', quote: simQuote(o.rd ?? RD, replay(log), { debug: o.debug }).toString('hex'), eventLog: log, build: { compose: o.compose ?? COMPOSE } };
}
const why = async (d: any, o: any = tee(), rd = RD) => (await verifyMailMachine(d, 'n', rd, o)).why ?? 'ok';

describe('verifyMailMachine', () => {
  it('passes a machine that is r0 mail on Base with an allowed code hash', async () => {
    const r = await verifyMailMachine(doc(), 'n', RD, tee());
    expect(r.ok).toBe(true); expect(r.steps.length).toBe(9);
  });
  it('names r0 mail\'s app contract on Base and refuses a malformed one', async () => {
    expect(MAIL_APP.contract).toBe('0x738b7c176e08AC927780fDC6533ce651265Bb940');
    expect(await why(doc(), { ...tee(), app: { contract: '', rpc: MAIL_APP.rpc } })).toMatch(/app contract is known/);
  });
  it('refuses each fault at its own step', async () => {
    expect(await why({ ...doc(), tee: 'simulated' })).toMatch(/hardware quote/);
    expect(await why(doc(), { ...tee(), dcap: async () => ({ ok: false, error: 'not Intel' }) })).toMatch(/Intel signed.*not Intel/);
    expect(await why(doc({ debug: true }))).toMatch(/debug/);
    expect(await why(doc({ rd: randomBytes(64).toString('hex') }))).toMatch(/this question/);
    const log = bootLog({ compose: COMPOSE, appId: APP }), d = doc({ log });
    expect(await why({ ...d, eventLog: [...log, simEvent('extra', 'ee')] })).toMatch(/boot log replays/);
    expect(await why(doc({ compose: COMPOSE.replace(/^./, (c) => c === 'a' ? 'b' : 'a') }))).toMatch(/code hash was measured/);
    expect(await why(doc({ appId: '0x' + 'b2'.repeat(20) }))).toMatch(/r0 mail's app on Base/);
    expect(await why(doc(), tee(false))).toMatch(/allows this code hash/);
    expect(await why(doc(), { ...tee(), eth: async () => { throw new Error('down'); } })).toMatch(/Base can be read.*down/);
  });
});
