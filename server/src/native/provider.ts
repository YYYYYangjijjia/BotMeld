// Personal engine sessions stay outside the managed Runtime. The service retains
// opaque bindings and receipts only. Native histories never become Bot messages.
export type NativeEngine = 'codex' | 'claude' | 'antigravity';
export type NativeIdentity = {
  engine: NativeEngine;
  id: string;
  cwd: string;
  // Digests, never credentials, account names or raw configuration.
  account: string;
  profile: string;
  fileIdentity?: string;
  // Private evidence for verified read-only profile changes, never a write grant.
  readIdentity?: string;
  // Server-only proof that a Codex rollout changed storage format.
  rollout?: { compressed: boolean; pin: string };
  beforeGit?: string;
  // Server-only. A verified alternate cwd permits history reads only.
  readLocation?: { cwd: string; pin: string };
};
// Only a format transition may use this evidence instead of the pinned inode.
// Grant and execution checks remain the responsibility of the link owner.
export function repacked(a: NativeIdentity, b: NativeIdentity) {
  return a.engine === 'codex' && b.engine === 'codex' && a.id === b.id && a.cwd === b.cwd &&
    a.account === b.account && !!a.rollout && !!b.rollout &&
    a.rollout.compressed !== b.rollout.compressed && a.rollout.pin === b.rollout.pin;
}
export type NativeFeatures = {
  read: boolean;
  send: boolean;
  observe: boolean;
  interrupt: boolean;
  // Taking over another client's live turn and pausing in place are separate
  // capabilities. No inference from send, history or successful cancellation.
  takeover: boolean;
  pause: boolean;
  convert: boolean;
  images?: boolean;
};
export type NativeThread = NativeIdentity & {
  // Verified live turn on an explicitly configured shared host. Never returned raw to clients.
  externalTurn?: string;
  title: string;
  updatedAt: number; // ms
  model?: string;
  state: 'idle' | 'busy' | 'unknown';
  version: string; // changes if the observed tail or runtime binding changes
  features: NativeFeatures;
  reason?: string;
};
export type NativeMessage = {
  id: string;
  turnId?: string;
  role: 'user' | 'assistant' | 'tool';
  text: string;
  at?: number;
  status?: string;
};
export type NativeHistory = {
  thread: NativeThread;
  messages: NativeMessage[];
  more?: boolean;
};
export type NativeTurn = {
  id: string;
  interrupt?: () => Promise<void>;
  pause?: () => Promise<void>;
  resume?: () => Promise<void>;
};
export type NativeOutput =
  | { kind: 'delta'; text: string }
  | { kind: 'tool'; id: string; name: string; state: 'running' | 'completed' | 'failed' | 'unknown' };
export type NativeExecution = {
  thread: NativeThread;
  detach?: AbortSignal; // release a borrowed external turn, do not stop it
  text: string; // exact user input, including leading/trailing whitespace
  images?: string[]; // verified local image paths selected by the user
  // Revalidate device, grant, source and expected revision immediately
  // before the one irreversible send. An exception means do not send.
  commit: () => void;
  started: (turn: NativeTurn) => void;
  output: (event: NativeOutput) => void;
  approval?: (id: string, description: string) => Promise<boolean>;
};
export type NativeResult = {
  status: 'completed' | 'interrupted' | 'failed' | 'uncertain';
  reason?: string;
};
export type NativeProvider = {
  engine: NativeEngine;
  // Identify a managed session by exact binding. Never expose it as a candidate.
  inspectManaged?(cwd: string, id: string): Promise<NativeThread>;
  inspectReadOnly?(key: NativeThread, pin: (cwd: string) => string): Promise<NativeThread>;
  locate?(cwd: string, id: string, allow: (cwd: string) => void): Promise<NativeThread>;
  scan(cwd: string): Promise<NativeThread[]>;
  read(key: NativeIdentity, before?: string): Promise<NativeHistory>;
  takeover?(input: NativeExecution): Promise<NativeResult>;
  run?(input: NativeExecution): Promise<NativeResult>;
};
