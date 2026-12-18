import { tr } from './locale.ts';
import type { Member } from './api.ts';
export type Choice = { provider?: Member['provider']; model?: string; effort?: string };
export type Spec = Choice & { delegation?: string; name: string; title: string; instructions: string; pet: Member['pet'] };
export type Role = { name: string; title: string; instructions: string };
export type Template = { name: string; icon: string; color: string; team: Spec[] };
export type PetPreset = Member['pet'] & { name: string };
export type Presets = { roles: Role[]; templates: Template[]; pets?: PetPreset[]; serverVersion?: number };
export function presetLocation(server?: boolean, persistent?: boolean) {
  return server ? tr('服务器') : persistent ? tr('本机') : tr('本次连接');
}
export function blankPresets(): Presets {
  return { roles: [], templates: [] };
}
