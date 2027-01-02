import { clamp } from './titlePhysics.ts';

export type Lane = { min:number; max:number; height:number };
export type Ball = {x:number;y:number;vx:number;vy:number;roll:number};
type Hit = (axis:'x'|'y', sign:number, speed:number)=>void;

// Project gravity onto the current screen axes, including landscape and upside down.
export function gravity(beta:number, gamma:number, rotation:number) {
  const rad = Math.PI / 180;
  const x = Math.cos(beta*rad)*Math.sin(gamma*rad), y = Math.sin(beta*rad);
  return screenGravity(x,y,rotation);
}

export function screenGravity(x:number,y:number,rotation:number) {
  const a = -rotation*Math.PI/180;
  const drive = (v:number) => Math.abs(v)<.035 ? 0 : v;
  return {x:drive(x*Math.cos(a)+y*Math.sin(a)),y:drive(y*Math.cos(a)-x*Math.sin(a))};
}

// The outgoing header stays attached to its own page, even when the
// selected tab changes at the start of the CSS transition.
export function departure(lane:Lane) {
  return {...lane,offset:0,speed:0,pressure:0,held:0,side:0,rolling:undefined as boolean|undefined,velocity:0};
}

// Use the rendered slots, not the selected tab. During one continuous
// drag the user can land and take off again without ever lifting a finger.
export function landing(x:number, slots:Lane[], width:number, radius:number, airborne:boolean) {
  let closest:Lane|undefined, distance=Infinity;
  for (const slot of slots) {
    const min=Math.max(radius,slot.min),max=Math.min(width-radius,slot.max);
    if (min>max) continue;
    const gap=Math.max(min-x,x-max,0);
    if(gap===0)return slot;
    if(gap<distance){closest=slot;distance=gap;}
  }
  // A reversal can leave the ball in a gap between two headers. Guide it
  // back in after the arc, without snapping its position to the next slot.
  return airborne ? undefined : closest;
}

export function carry(p:Ball, source:ReturnType<typeof departure>, delta:number, width:number,
  radius:number, dt:number, g:{x:number;y:number}, hit:Hit, airborne=false) {
  // Remember the approach, including a flick followed by stationary
  // compression frames. A reversal should not inherit the previous flick.
  if(source.speed*delta<0) source.speed=0;
  const speed=delta/Math.max(dt,1/144);
  source.speed*=Math.exp(-dt*6);
  if(Math.abs(speed)>Math.abs(source.speed))source.speed=clamp(speed,-3500,3500);
  source.offset+=delta;
  const left=source.min+source.offset, right=source.max+source.offset;
  const wall=width-radius;
  const side=left>wall ? 1 : right<radius ? -1 : 0;
  if(side!==source.side) source.held=0;
  source.side=side;
  if (!side) {
    source.held=source.pressure=0;
    // Keep velocity in screen coordinates. Only the floor and its end stops
    // move with the finger. A rolling or airborne pet retains its momentum.
    source.rolling??=Math.abs(p.vx)>20;
    source.velocity=dt>0 ? delta/dt : 0;
    stepPocket(p,{min:left,max:right,height:source.height},g,dt,hit,
      {source,radius,wall},airborne);
    return false;
  }
  p.x=side>0 ? wall : radius;
  source.velocity=p.vx=0;
  source.rolling=false;
  const excess=side>0 ? left-wall : radius-right;
  source.pressure=.22*clamp(excess/radius,0,1);
  // Render the pinch even if a fast flick crossed both stops in one frame.
  if(excess<radius){source.held=0;return false;}
  if(source.held<.032){source.held+=dt;return false;}
  p.vx=-side*clamp(540+Math.max(0,source.speed*side)*.14,540,840);
  p.vy=0;
  hit('x',side,Math.abs(p.vx));
  return true;
}

// A CSS page transition can run on the compositor through a missed paint.
// Advance BOTH the moving stops and the pet on the same clock. Otherwise a
// completed swipe can start a fresh pinch at the edge of an already still tab.
// Return the age of the take-off so the visible arc also catches up.
export function carryFrame(p:Ball, source:ReturnType<typeof departure>, delta:number,
  width:number,radius:number,seconds:number,g:{x:number;y:number},hit:Hit,
  airborne:boolean,settling:boolean,arrived?:Lane) {
  if(seconds<=.05)
    return carry(p,source,delta,width,radius,seconds,g,hit,airborne) ? 0 : undefined;

  // Bound catch-up to one deck transition. Interpolate between the two
  // measured offsets, easing only after release. A held drag stays linear.
  const elapsed=Math.min(seconds,.245);
  const count=Math.ceil(elapsed*60), dt=elapsed/count;
  let moved=0;
  for(let i=1;i<=count;i++){
    const t=i/count;
    const next=delta*(settling ? 1-(1-t)**4 : t);
    if(carry(p,source,next-moved,width,radius,dt,g,hit,airborne)){
      const age=(count-i)*dt;
      if(age) stepPocket(p,arrived??{min:radius,max:width-radius,height:source.height},
        g,age,hit,undefined,true);
      return age;
    }
    moved=next;
  }
}

export function arcHeight(phase:number,room:number) {
  return Math.min(23,Math.max(0,room))*4*phase*(1-phase);
}

export function stepPocket(p:Ball,lane:Lane,g:{x:number;y:number},seconds:number,hit:Hit,
  floor?:{source:ReturnType<typeof departure>;radius:number;wall:number}, airborne=false) {
  const count = Math.max(1,Math.ceil(seconds*144)), dt=seconds/count;
  const speed=floor?.source.velocity??0;
  const grip=Math.abs(speed-p.vx)<=5400*seconds;
  for (let i=0;i<count;i++) {
    const old=p.x;
    const air=airborne || p.vy*g.y < -38;
    const slip=speed-p.vx;
    if(floor) {
      if(air || g.x) floor.source.rolling=true;
      else if(Math.abs(slip)<20) floor.source.rolling=false;
    }
    if(air) p.vx+=g.x*1430*dt;
    else if(floor&&!floor.source.rolling) {
      // Static traction has a finite acceleration budget. Beyond it the
      // surface slips until kinetic friction catches up or a stop intervenes.
      p.vx=grip ? speed : p.vx+clamp(slip,-2900*dt,2900*dt);
    } else {
      p.vx=speed+(p.vx-speed+g.x*1430*dt)*Math.exp(-.95*dt);
    }
    p.vx=clamp(p.vx,-1200,1200);
    p.vy=(p.vy+g.y*870*dt)*Math.exp(-3*dt);
    if (!speed && !g.x && Math.abs(p.vx)<1) p.vx=0;
    if (!g.y && Math.abs(p.vy)<1) p.vy=0;
    // A new header can have a narrower slot. Enter it from outside with an
    // impulse, then let the usual rolling friction and opposite wall take over.
    if(!floor){
      if (p.x<lane.min) p.vx=Math.max(p.vx,150+3*(lane.min-p.x));
      if (p.x>lane.max) p.vx=Math.min(p.vx,-150-3*(p.x-lane.max));
    }
    p.x+=p.vx*dt; p.y+=p.vy*dt;
    const remaining=speed*dt*(count-i-1);
    // Whichever stop is inside the glass wins. Reflect relative to the
    // surface actually struck: the glass is stationary, the header is not.
    const left=lane.min-remaining,right=lane.max-remaining;
    const min=floor ? Math.max(left,floor.radius) : left;
    const max=floor ? Math.min(right,floor.wall) : right;
    const vl=floor && left<=floor.radius ? 0 : speed;
    const vr=floor && right>=floor.wall ? 0 : speed;
    if(min>max && floor){
      // Reversing out of a pinch; there is still no room to rebound.
      p.x=right<floor.radius ? floor.radius : floor.wall;
      p.vx=0;
    }else if((p.x<=min+1e-7 && p.vx<vl) || (p.x>=max-1e-7 && p.vx>vr)){
      const atLeft=p.x<=min+1e-7 && p.vx<vl;
      const wallSpeed=atLeft ? vl : vr;
      const relative=p.vx-wallSpeed;
      const rebound=Math.abs(relative)>38;
      p.x=atLeft ? min : max;
      if(rebound)hit('x',atLeft ? -1 : 1,Math.abs(relative));
      p.vx=clamp(wallSpeed-(rebound ? relative*.53 : 0),-1200,1200);
      if(floor) floor.source.rolling=rebound;
    }
    if (Math.abs(p.y)>=lane.height && p.vy*p.y>0) {
      p.y=clamp(p.y,-lane.height,lane.height);
      hit('y',Math.sign(p.vy),Math.abs(p.vy));
      p.vy=Math.abs(p.vy)>38 ? -p.vy*.42 : 0;
    }
    p.roll=clamp(p.roll+(p.x-old-(air?0:speed*dt))*.95,-42,42)*Math.exp(-4.5*dt);
  }
}
