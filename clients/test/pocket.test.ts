import { test } from 'node:test';
import assert from 'node:assert/strict';
import {arcHeight,departure,landing,gravity,carry,carryFrame,stepPocket} from '../src/pocketPhysics.ts';

test('phone pet crosses tabs with retained momentum, never a centre target',()=>{
  const p={x:112,y:0,vx:-100,vy:0,roll:0};
  const lane={min:74,max:300,height:9};
  const contacts:number[]=[];
  const hit=(_:string,sign:number)=>contacts.push(sign);
  const source=departure(lane);
  const move=(dx:number)=>carry(p,source,dx,390,11,.05,{x:0,y:1},hit);
  assert.equal(move(-80),false);
  assert.equal(move(-40),false);
  assert.equal(move(-200),false);
  assert.equal(move(-70),true);
  assert.deepEqual(contacts,[-1]);
  assert.ok(p.vx>0);
  const fast={...p};
  const down={x:0,y:1};
  for(let i=0;i<60;i++)stepPocket(p,lane,down,1/60,hit);
  for(let i=0;i<120;i++)stepPocket(fast,lane,down,1/120,()=>{});
  // The stronger transfer reaches the opposite stop within a second.
  assert.ok(p.x>lane.min && p.x<lane.max && p.vx<0);
  assert.ok(fast.vx<0);
  assert.ok(Math.abs(p.x-fast.x)<3);
  assert.ok(Math.abs(p.x-(lane.max+lane.min)/2)>5);
  const back=departure(lane);
  assert.equal(carry(p,back,390,390,11,.04,down,hit),false);
  assert.ok(carry(p,back,0,390,11,.02,down,hit));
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

test('screen contact alone never transfers the pet, both header stops can squeeze and release',()=>{
  for(const sign of [-1,1]){
    const p={x:180,y:0,vx:0,vy:0,roll:0};
    const source=departure({min:80,max:280,height:8});
    const hits:number[]=[];
    const move=(delta:number)=>carry(p,source,sign*delta,360,11,1/60,{x:0,y:0},(_,d)=>hits.push(d));
    const slow=(delta:number)=>{
      for(let i=0;i<2*Math.abs(delta);i++)assert.equal(move(Math.sign(delta)*.5),false);
      assert.equal(move(0),false);
    };
    for(const delta of [56,-23,-33]) slow(delta);
    assert.ok(Math.abs(p.x-180)<.001);
    slow(168);
    assert.ok(Math.abs(p.x-180-sign*168)<.001);
    // Bring the pet to rest against the screen with a gentle push.
    assert.equal(move(.5),false);
    assert.equal(move(.5),false);
    for(const dx of [20,40,40,...Array(20).fill(0)]){
      assert.equal(move(dx),false);
      assert.equal(p.x,180+sign*169);
      assert.equal(source.pressure,0);
    }
    assert.equal(move(5),false);
    assert.ok(source.pressure>0 && source.pressure<.22);
    slow(-60);
    assert.equal(source.pressure,0);
    slow(61);
    assert.equal(move(5),false);
    assert.equal(move(0),false);
    assert.deepEqual(hits,[]);
    assert.equal(move(0),true);
    assert.deepEqual(hits,[sign]);
    assert.equal(Math.sign(p.vx),-sign);
  }
  assert.deepEqual([0,.25,.5,.75,1].map(t=>arcHeight(t,24)),[0,17.25,23,17.25,0]);
});

test('interrupted page travel and gravity always return to a valid slot',()=>{
  let seed=17;
  const rand=()=>((seed=(Math.imul(seed,1664525)+1013904223)>>>0)/4294967296);
  for(const width of [320,375,393,430]) for(const hz of [30,60,90,120]) for(const radius of [11,13,15]){
    const dt=1/hz;
    const p={x:width/2,y:0,vx:0,vy:0,roll:0};
    let lane={min:84,max:width-60,height:8};
    const hit=()=>{};
    for(let i=0;i<60;i++){
      const source=departure(lane), sign=i%2?1:-1;
      const next={min:80+rand()*100,max:width-50-rand()*60,height:8};
      let launched=false;
      for(let n=0;n<24;n++){
        const g=gravity(rand()*360-180,rand()*180-90,90*(i%4));
        const x=sign*width*(n<16?rand():1);
        if(!launched) launched=carry(p,source,x-source.offset,width,radius,dt,g,hit);
        else stepPocket(p,{min:radius,max:width-radius,height:8},g,dt,hit);
        assert.ok(p.x>=radius-.001 && p.x<=width-radius+.001);
      }
      assert.ok(launched);
      lane=next;
      for(let n=0;n<hz*2;n++) stepPocket(p,lane,{x:sign,y:0},dt,hit);
      assert.ok(p.x>=lane.min && p.x<=lane.max && Math.abs(p.y)<=8);
      assert.ok(Number.isFinite(p.roll));
    }
  }
});

test('a faster swipe keeps a larger impulse through the pressure hold',()=>{
  function impulse(px:number){
    const p={x:230,y:0,vx:0,vy:0,roll:0};
    const origin=departure({min:90,max:300,height:8});
    for(let i=0;i<150;i++){
      const dx=Math.min(px,300-origin.offset);
      if(carry(p,origin,dx,390,11,1/60,{x:0,y:0},()=>{})) return -p.vx;
    }
    throw Error('no release');
  }
  assert.ok(impulse(3)>=540);
  assert.ok(impulse(25)>impulse(3)+80);
  assert.ok(impulse(150)<=840);
});

test('landing keeps horizontal velocity through page motion until the opposite header stop',()=>{
  const lane={min:110,max:220,height:8};
  const flat={x:0,y:0};
  for(const sign of [-1,1]){
    const p={x:sign>0?111:219,y:0,vx:sign*580,vy:0,roll:0};
    const target=landing(p.x,[lane],375,11,true);
    assert.equal(target,lane);
    const source=departure(target!);
    const hits:number[]=[];
    const tick=(dx:number)=>carry(p,source,dx,375,11,1/60,flat,(_,side)=>hits.push(side),true);
    const start=p.x;
    tick(6*sign);
    assert.ok(Math.abs((p.x-start)*sign-580/60)<.001);
    assert.equal(p.vx,sign*580);
    for(let i=0;i<18;i++) tick(0);
    assert.deepEqual(hits,[sign]);
    assert.ok(p.vx*sign<0 && p.x>120 && p.x<230);
  }
});

test('static grip, slip, braking and airborne motion use screen velocity',()=>{
  for(const hz of [30,60,90,120])for(const sign of [-1,1]){
    const p={x:195,y:8,vx:0,vy:0,roll:0};
    const floor=departure({min:55,max:335,height:8});
    const tick=(v:number,air=false)=>carry(p,floor,sign*v/hz,390,11,1/hz,{x:0,y:1},()=>{},air);
    for(let i=0;i<6;i++)tick(i*30);
    assert.ok(Math.abs(p.x-195-floor.offset)<.001);
    tick(900);
    assert.ok((195+floor.offset-p.x)*sign>1);
    assert.ok(p.vx*sign>150 && p.vx*sign<300);
    const before=p.x;
    tick(0);
    assert.ok((p.x-before)*sign>0);
    tick(-450);
    assert.ok(p.vx*sign>0 && p.vx*sign<150);
    const velocity=p.vx;
    tick(-550,true);
    assert.equal(p.vx,velocity);
  }
});

test('a moving pet rebounds off the exposed screen edge on its return from the opposite stop',()=>{
  for(const sign of [-1,1])for(const hz of [30,60,90,120]){
    const p={x:180,y:8,vx:sign*740,vy:0,roll:0};
    // Dragged part-way. One header stop is outside the glass, the other is visible.
    const source=departure({min:sign>0?-40:140,max:sign>0?220:400,height:8});
    const hits:number[]=[];
    for(let i=0;i<hz*2 && hits.length<2;i++){
      assert.equal(carry(p,source,0,360,11,1/hz,{x:0,y:1},
        (axis,side)=>{if(axis==='x')hits.push(side);},i/hz<.33),false);
      assert.ok(p.x>=11 && p.x<=349 && !source.pressure);
    }
    assert.deepEqual(hits,[sign,-sign]);
    assert.ok(p.vx*sign>80);
    const edge=p.x;
    for(let i=0;i<hz/5;i++)carry(p,source,0,360,11,1/hz,{x:0,y:1},()=>{});
    assert.ok((p.x-edge)*sign>12);
  }
});

test('a deck transition completed between paints already includes the squeeze and return flight',()=>{
  for(const sign of [-1,1]){
    const p={x:195,y:8,vx:0,vy:0,roll:0};
    const lane={min:130,max:260,height:8};
    const source=departure(lane);
    const hits:number[]=[];
    const age=carryFrame(p,source,sign*390,390,11,.245,{x:0,y:1},
      (axis,side)=>{if(axis==='x')hits.push(side);},false,true,lane);
    assert.ok(age!==undefined && age>.06);
    assert.ok(arcHeight(age/.33,24)>10);
    assert.ok(p.x>60 && p.x<330 && p.vx*sign<0);
    assert.ok(hits.includes(sign));
  }
});

test('delayed drag samples preserve a partial squeeze and allow reversal before release',()=>{
  const source=departure({min:100,max:290,height:8});
  const p={x:195,y:8,vx:0,vy:0,roll:0};
  const tick=(dx:number)=>carryFrame(p,source,dx,390,11,.15,{x:0,y:1},()=>{},false,false);
  assert.equal(tick(-285),undefined);
  assert.ok(source.pressure>0 && source.pressure<.22);
  assert.equal(tick(50),undefined);
  assert.equal(source.pressure,0);
  assert.ok(p.x>=11 && p.x<=55);
});
