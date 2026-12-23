// Project board. Optional on legacy posts. Decision is reserved for human confirmations.
export type Attributes = {
  category?:
    | 'message'
    | 'progress'
    | 'result'
    | 'exception'
    | 'risk'
    | 'change'
    | 'request'
    | 'handoff'
    | 'discussion'
    | 'decision';
  importance?: 'normal' | 'important' | 'critical';
  urgency?: 'normal' | 'soon' | 'urgent';
  needs?: ('inform' | 'feedback' | 'help' | 'execute' | 'review' | 'decide' | 'user')[];
  condition?: 'normal' | 'blocked' | 'waiting' | 'restored' | 'resolved';
  tags?: string[];
  taskId?: string;
};
export type BoardTag = {
  name: string;
  count: number;
  lastAt: number;
  description?: string;
  aliases?: string[];
  archived?: boolean;
};
export type Rule = {
  id: string;
  memberId: string;
  projectId: string;
  owner: 'user' | 'agent';
  mode: 'always' | 'once' | 'off';
  types: string[];
  author?: string;
  wake: boolean;
  tags?: string[];
  needs?: string[];
  importance?: string;
  urgency?: string;
  condition?: string;
  role?: 'lead' | 'assist' | 'backup' | 'watch';
  priority?: 'high' | 'normal' | 'low';
  purpose?: string;
  instructions?: string;
  until?: string;
  expiresAt?: number;
  taskIds?: string[];
  endOn?: 'any' | 'all';
  eventId?: string;
  claimed?: string;
  epoch?: number;
  active?: boolean;
  reason?: string;
  legacy?: boolean;
};
export type Incident = {
  id: string;
  projectId: string;
  title: string;
  version: number;
  at: number;
  updatedAt: number;
  reporterId: string;
  leadId?: string;
  helpers: string[];
  taskId?: string;
  state: 'open' | 'handling' | 'restored' | 'resolved';
  note?: string;
  history: { at: number; memberId: string; action: string; note?: string }[];
};
