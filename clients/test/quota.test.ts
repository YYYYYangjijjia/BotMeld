import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { Engine } from '../src/api.ts';
import { remaining, quotaGroup } from '../src/quota.ts';

const gemini = { label:'Gemini Models', primary:{remainingPercent:97.42}, secondary:{remainingPercent:42.45} };
const partners = { label:'Claude and GPT models', primary:{remainingPercent:81}, secondary:null };
const agy: Engine = {
  signedIn:true, quota:null, quotaError:undefined,
  groups:[partners, gemini],
  models:[
    {id:'gemini-4-neon-high',name:'Gemini Neon (High)',isDefault:true,efforts:[]},
    {id:'gemini-pro-orchestrator',name:'Orchestrator (Carbon)',isDefault:false,efforts:[]},
    {id:'alias',name:'Claude Opus 5.5',isDefault:false,efforts:[]},
  ],
};

test('mobile quota resolves the actual ACP default, IDs and unique group, regardless of pool order', () => {
  assert.equal(remaining(agy), 97.42);
  assert.equal(remaining(agy,'gemini-pro-orchestrator'), 97.42);
  assert.equal(remaining(agy,'claude-sonnet-5-5-low'),81);
  assert.equal(remaining(agy,'alias'),81);
  assert.equal(remaining(agy,'gpt-5'),81);
  assert.equal(remaining(agy,'unrelated'),undefined);
  assert.equal(remaining({...agy,groups:[partners]}, 'gemini-4-neon-high'),undefined);
  assert.equal(remaining({...agy,groups:[gemini, {...gemini}]}, 'gemini-4-neon-high'),undefined);
  assert.equal(quotaGroup({...agy,models:[]}),undefined);
  assert.equal(remaining({...agy,groups:[{...partners,label:'Shared'}]}),81);
});

test('quota never treats an expired or unknown meter as exhausted and respects weekly limits', () => {
  const primary = {remainingPercent:57,resetsAt:12};
  const secondary = {remainingPercent:0,resetsAt:10};
  const engine = {...agy, groups:undefined, quota:{primary, secondary}};
  assert.equal(remaining(engine,undefined,9999),0);
  assert.equal(remaining(engine,undefined,10000),57);
  assert.equal(remaining(engine,undefined,12000),undefined);
  assert.equal(remaining({...agy,signedIn:false}),undefined);
  assert.equal(remaining({...agy,groups:[{...gemini,primary:null}]}),42.45);
  assert.equal(remaining({...agy,groups:[{...gemini,secondary}]},undefined,9999),0);
  assert.equal(remaining({...agy,groups:[],quota:null}),undefined);
});
