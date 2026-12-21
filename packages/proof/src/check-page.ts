import { NETS, Reader } from './chain.ts';
import { mountCheck } from './check.ts';
mountCheck(document.getElementById('check')!, { [NETS.base.id]: new Reader(NETS.base), [NETS.sepolia.id]: new Reader(NETS.sepolia) });
