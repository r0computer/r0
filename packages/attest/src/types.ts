export type CheckStatus = 'pass' | 'fail' | 'warn' | 'skip';

export interface Check {
  id: string;
  label: string;          // plain-language description shown in the details sheet
  status: CheckStatus;
  detail?: string;
  by: string;             // who performed the check, e.g. "your browser", "NVIDIA NRAS"
  links?: { text: string; href: string }[]; // vendor pages the detail refers to (for example Intel advisories)
}

export type VerifyState = 'verified' | 'degraded' | 'failed' | 'demo';

export interface EnclaveIdentity {
  provider: string;            // e.g. "near-ai"
  model: string;
  teeType: string;             // "Intel TDX + NVIDIA H100/H200 CC"
  mrTd?: string;
  rtmr: string[];
  composeHash?: string;
  appId?: string;
  osImageHash?: string;
  /** single value summarising the measured identity (sha256 over mrTd||rtmr0..2||composeHash) */
  measurement: string;
  signingKey?: string;          // ed25519 / secp256k1 key bound in report_data
  signingAddress?: string;
  e2eeKey?: string;             // key (hex) messages are encrypted to; set only if bound in the quote
  /** How e2eeKey is used: NEAR E2EE (ed25519, default) or EHBP over HPKE (x25519 / xwing). */
  e2eeKem?: 'xwing' | 'x25519';
  /** Enclave host the gateway forwards to (providers with several routers). */
  host?: string;
  /** P6c: the one model instance whose key was checked (providers that route by instance). */
  instanceId?: string;
  /** When the provider's endorsements stop being fresh. */
  freshUntil?: string;
  ohttpKeyConfig?: string;      // hex, enclave OHTTP key config (informational)
  quoteHash?: string;           // sha256 of the raw model quote
  gpuCount?: number;
  /** Per-GPU driver and VBIOS versions from NVIDIA's signed result (NEAR only). */
  gpuFirmware?: { gpu: string; model?: string; driver?: string; vbios?: string }[];
  snpPlatform?: { cpu: string; firmware: string; tcb: { fmc?: number; bootloader: number; tee: number; snp: number; microcode: number }; reportedTcb: string; family?: 'Milan' | 'Genoa' | 'Turin'; mitVector?: number; launchMitVector?: number; launchSnp?: number; committedSnp?: number; ciphertextHiding?: boolean; amdOpen?: string[] };
  /** Intel's verdict on the platform: TCB status, the TCB evaluation data it is based on, and the advisories that apply. */
  intelTcb?: IntelTcb;
  tdxModule?: { id: string; svn: number; teeTcbSvn: string; mrSeam: string; updated?: { id: string; svn: number; teeTcbSvn2: string } };
  codeRefs?: { commit: string; file: string; fileSha256: string; services: string[] }[];
  /** Item 144: the attested deploy log of this enclave instance (only when its quote checked out). */
  deployLog?: import('./deployLog.ts').DeployLog;
  /** Inference engines named in the attested data (see enginePolicy.ts). */
  engines?: { kind: string; source: string; image?: string; digest?: string; service?: string; commit?: string; fileSha256?: string }[];
}

export interface VerificationResult {
  state: VerifyState;
  provider: string;
  model: string;
  nonce: string;
  verifiedAt: string;           // ISO time
  checks: Check[];
  identity?: EnclaveIdentity;
  summary: string;              // one line for the badge
}

export class AttestationError extends Error {
  constructor(public code: string, message: string) { super(message); }
}

export function summarize(checks: Check[], demo = false): VerifyState {
  if (demo) return 'demo';
  if (checks.some((c) => c.status === 'fail')) return 'failed';
  if (checks.some((c) => c.status === 'warn')) return 'degraded';
  return 'verified';
}

export interface IntelTcb { status: string; advisories: string[]; evaluation?: number }
