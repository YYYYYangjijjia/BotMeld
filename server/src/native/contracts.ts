import type { NativeEngine, NativeFeatures, NativeMessage } from './provider.ts';

export type NativeSource = { sessionId: string; messageId: string; version: number };
export type NativeRun = {
  id: string;
  commandId: string;
  // Opaque per-turn handle, never a process id.
  turnId?: string;
  control: number;
  at: number;
  endedAt?: number;
  external?: boolean;
  botId?: string;
  source?: NativeSource;
  phase:
    | 'opening'
    | 'submitted'
    | 'running'
    | 'paused'
    | 'interrupting'
    | 'completed'
    | 'interrupted'
    | 'released'
    | 'failed'
    | 'uncertain'
    | 'rejected';
  reason?: string;
  received: boolean;
  text?: string;
  tools?: { id: string; name: string; state: string }[];
  approval?: { id: string; description: string };
};
export type NativeRow = {
  key: string;
  engine: NativeEngine;
  title: string;
  model?: string;
  updatedAt: number;
  state: 'idle' | 'busy' | 'unknown';
  version: string;
  features: NativeFeatures;
  reason?: string;
  linked: boolean;
  controller: 'none' | 'mine' | 'other';
  // Project read follows membership. Relay and control always require explicit grants.
  projectRead?: boolean;
  writable: boolean;
  canBindReadOnly?: boolean;
  readOnlySource?: string;
  allowedBots: string[];
  following: boolean;
  followers: string[];
  run?: NativeRun;
  managed?: { sessionId: string; name: string; command?: string };
};
export type NativePage = {
  items: NativeRow[]; // single row on detail, status and mutation
  issues?: { engine: NativeEngine; reason: string }[];
  messages?: NativeMessage[];
  more?: boolean;
  receipts?: NativeRun[];
  convertedSession?: string;
};

export type NativeCommand = { projectId: string } & (
  | { kind: 'list' }
  | { kind: 'locate'; engine: NativeEngine; id: string }
  | { kind: 'read' | 'status'; key: string; before?: string }
  | ({ key: string; version: string; commandId: string } & (
      | { kind: 'link'; confirm?: true }
      | { kind: 'claim' | 'release' | 'review' }
      | { kind: 'bindReadOnly'; botId: string; confirm: true; proposalId?: string }
      | { kind: 'unlink'; abandon?: true }
      | { kind: 'follow'; enabled: boolean; botId?: string }
      | { kind: 'grant'; writable: boolean; projectRead?: true; allowedBots: string[] }
      | { kind: 'send'; text: string; botId?: string; source?: NativeSource; attachments?: string[] }
      | { kind: 'interrupt' | 'pause' | 'resume'; runId: string; turnId: string; control: number }
      | { kind: 'approval'; runId: string; turnId: string; control: number; id: string; approve: boolean }
      | { kind: 'convert'; name: string; confirm: true }
    ))
);
