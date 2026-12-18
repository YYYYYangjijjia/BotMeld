// Public recovery state. No account, native identifiers, command arguments,
// filesystem paths or provider messages may cross this boundary.
export type Diagnostic = {
  stage: 'launch' | 'initialize' | 'login' | 'open' | 'resume' | 'tools' | 'dispatch' | 'running' | 'reconcile';
  category: 'transient' | 'busy' | 'login' | 'quota' | 'configuration' | 'permission' | 'missing' | 'unknown';
  reason: string;
  method?: string;
  rpcCode?: number;
  retries: number;
};

export type Recovery = Diagnostic & {
  id: string;
  status: 'retrying' | 'waiting' | 'failed' | 'checking' | 'running';
  nextAt?: number;
};
