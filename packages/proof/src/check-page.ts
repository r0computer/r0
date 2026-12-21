import { Reader } from './chain.ts';
import { mountCheck } from './check.ts';
mountCheck(document.getElementById('check')!, new Reader());
