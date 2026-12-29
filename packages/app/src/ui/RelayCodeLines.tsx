// PHALA-relay2: what r0's delay contract on Base shows about the enclave relay's code, next to the relay choice and in
// each answer's panel that went through it.
import { relayChangedLine, relayWaitingLines, baseTxLink, type RelayCheck } from '../../../attest/src/relayWords.ts';

/** PHALA-relay2: "Relay code last changed 3 January 2027" and, while something waits, "New relay code is waiting. It
 *  can start on 5 January, 14:00 UTC" with the transaction and the compose diff. Read from r0's delay contract on Base. */
export function RelayCodeLines({ check }: { check: RelayCheck | undefined }) {
  const changed = relayChangedLine(check?.delay);
  const waiting = relayWaitingLines(check?.delay);
  if (!changed && !waiting.length) return null;
  return (<div class="relay-code">
    {changed && <p class="small">{changed}.</p>}
    {waiting.map((w) => <p class="small relay-waiting" role="status">{w.text}.{w.tx && <> <a href={baseTxLink(w.tx)} target="_blank" rel="noopener noreferrer">Transaction</a></>}{w.source && <> <a href={w.source} target="_blank" rel="noopener noreferrer">Compose diff</a></>}</p>)}
  </div>);
}
