import { test } from 'node:test';
import assert from 'node:assert/strict';
import {gravity,carry,stepPocket} from '../src/pocketPhysics.ts';

test('phone pet crosses tabs with retained momentum, never a centre target',()=>{
  const p={x:112,y:0,vx:-100,vy:0,roll:0};
  const lane={min:74,max:300,height:9};
  const contacts:number[]=[];
  const hit=(_:string,sign:number)=>contacts.push(sign);
  assert.equal(carry(p,-80,390,11,.05,hit),false);
  assert.equal(carry(p,-40,390,11,.05,hit),true);
  assert.deepEqual(contacts,[-1]);
  const fast={...p};
  const down={x:0,y:1};
  for(let i=0;i<60;i++)stepPocket(p,lane,down,1/60,hit);
  for(let i=0;i<120;i++)stepPocket(fast,lane,down,1/120,()=>{});
  assert.ok(p.x>lane.min && p.x<lane.max && p.vx>0);
  assert.ok(Math.abs(p.x-fast.x)<3);
  assert.ok(Math.abs(p.x-(lane.max+lane.min)/2)>5);
  assert.ok(carry(p,390,390,11,.02,hit));
  assert.ok(p.vx<0);
  p.vx=p.vy=0;p.x=89;
  stepPocket(p,lane,down,1,hit);
  assert.equal(p.x,89);
});
test('tilt rotates with the display and ignores tiny resting fluctuations',()=>{
  assert.deepEqual(gravity(0,0,0),{x:0,y:0});
  assert.deepEqual(gravity(0,.2,0),{x:0,y:0});
  assert.equal(gravity(90,0,0).y,1);
  assert.equal(gravity(90,0,90).x,-1);
  assert.equal(gravity(0,90,180).x,-1);
  assert.equal(gravity(-90,0,270).x,-1);
  assert.equal(gravity(0,90,360).x,1);
});
