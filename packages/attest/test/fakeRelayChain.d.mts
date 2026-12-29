export const DELAY_CODE: string;
export const DELAY_ADDR: string;
export const OWNER: string;
export const TOPIC_ANNOUNCED: string;
export interface FakeRelayChainOpts {
  app: string; compose: string; owner?: string; appOwner?: string; code?: string; delaySeconds?: number;
  announcedAt?: number; allowedAt?: number; allowed?: boolean;
  waiting?: { hash: string; readyAt: number; block?: number; tx?: string; source?: string }[];
  changes?: { data: string; readyAt: number }[];
}
export function fakeRelayChain(o: FakeRelayChainOpts): {
  call(to: string, data: string): string;
  read(method: string, params: any[]): any;
  rpc(method: string, params: any[]): any;
  calls: string[];
};
