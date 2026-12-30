import { clamp } from './titlePhysics.ts';

export type Lane = { min:number; max:number; height:number };
export type Ball = {x:number;y:number;vx:number;vy:number;roll:number};
type Hit = (axis:'x'|'y', sign:number, speed:number)=>void;

// Project gravity onto the current screen axes, including landscape and upside down.
export function gravity(beta:number, gamma:number, rotation:number) {
  const rad = Math.PI / 180;
  const x = Math.cos(beta*rad)*Math.sin(gamma*rad), y = Math.sin(beta*rad);
  const a = -rotation*rad;
  const drive = (v:number) => Math.abs(v)<.035 ? 0 : v;
  return {x:drive(x*Math.cos(a)+y*Math.sin(a)),y:drive(y*Math.cos(a)-x*Math.sin(a))};
}

// The outgoing header stays attached to its own page, even when the
// selected tab changes at the start of the CSS transition.
export function departure(lane:Lane) {
  return {...lane,offset:0,speed:0,pressure:0,held:0,side:0};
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
  radius:number, dt:number, g:{x:number;y:number}, hit:Hit) {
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
    const min=Math.max(radius,left),max=Math.min(wall,right);
    p.x=clamp(p.x+delta,min,max);
    if ((p.x===radius && p.vx<0) || (p.x===wall && p.vx>0)) p.vx=0;
    // While the strip slides under a stationary ball the screen wall
    // constrains its motion, but does not act like a spring.
    stepPocket(p,{min,max,height:source.height},g,dt,(axis,sign,speed)=>{
      if(axis==='x' && (sign<0 ? min===radius : max===wall)) return;
      hit(axis,sign,speed);
    });
    if((min===radius && p.x===min && g.x<0)||(max===wall && p.x===max && g.x>0))p.vx=0;
    return false;
  }
  p.x=side>0 ? wall : radius;
  const excess=side>0 ? left-wall : radius-right;
  source.pressure=.22*clamp(excess/radius,0,1);
  // Render the pinch even if a fast flick crossed both stops in one frame.
  if(excess<radius){source.held=0;return false;}
  if(source.held<.032){source.held+=dt;return false;}
  p.vx=-side*clamp(540+Math.max(0,source.speed*side)*.14+Math.abs(p.vx)*.3,540,840);
  p.vy=0;
  hit('x',side,Math.abs(p.vx));
  return true;
}

export function arcHeight(phase:number,room:number) {
  return Math.min(23,Math.max(0,room))*4*phase*(1-phase);
}

export function stepPocket(p:Ball,lane:Lane,g:{x:number;y:number},seconds:number,hit:Hit) {
  const count = Math.max(1,Math.ceil(seconds*144)), dt=seconds/count;
  for (let i=0;i<count;i++) {
    const old=p.x;
    p.vx=clamp((p.vx+g.x*1430*dt)*Math.exp(-.95*dt),-950,950);
    p.vy=(p.vy+g.y*870*dt)*Math.exp(-3*dt);
    if (!g.x && Math.abs(p.vx)<1) p.vx=0;
    if (!g.y && Math.abs(p.vy)<1) p.vy=0;
    // A new header can have a narrower slot. Enter it from outside with an
    // impulse, then let the usual rolling friction and opposite wall take over.
    if (p.x<lane.min) p.vx=Math.max(p.vx,150+3*(lane.min-p.x));
    if (p.x>lane.max) p.vx=Math.min(p.vx,-150-3*(p.x-lane.max));
    p.x+=p.vx*dt; p.y+=p.vy*dt;
    if ((p.x<=lane.min && p.vx<0) || (p.x>=lane.max && p.vx>0)) {
      p.x=clamp(p.x,lane.min,lane.max);
      hit('x',Math.sign(p.vx),Math.abs(p.vx));
      p.vx=Math.abs(p.vx)>38 ? -p.vx*.53 : 0;
    }
    if (Math.abs(p.y)>=lane.height && p.vy*p.y>0) {
      p.y=clamp(p.y,-lane.height,lane.height);
      hit('y',Math.sign(p.vy),Math.abs(p.vy));
      p.vy=Math.abs(p.vy)>38 ? -p.vy*.42 : 0;
    }
    p.roll=clamp(p.roll+(p.x-old)*.95,-42,42)*Math.exp(-4.5*dt);
  }
}
