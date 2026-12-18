import type { Member } from './api.ts';
export type Choice = { model?: string; effort?: string };
export type Spec = Choice & { name: string; title: string; instructions: string; pet: Member['pet'] };
export type Role = { name: string; title: string; instructions: string };
export type Template = { name: string; icon: string; color: string; team: Spec[] };
export type Presets = { roles: Role[]; templates: Template[] };
export function blankPresets(): Presets {
  return { roles: [], templates: [] };
}
