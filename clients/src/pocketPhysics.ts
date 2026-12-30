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

// Once the moving strip pushes the pet into a screen edge it detaches.
// Transfer momentum at contact. There is no target at the centre of a tab.
export function carry(p:Ball, delta:number, width:number, radius:number, dt:number, hit:Hit) {
  p.x += delta;
  const sign = delta<0 && p.x<=radius ? -1 : delta>0 && p.x>=width-radius ? 1 : 0;
  if (!sign) return false;
  p.x=sign<0 ? radius : width-radius;
  const speed = clamp(Math.abs(delta)/Math.max(dt,1/120)*.33+Math.abs(p.vx)*.53,260,840);
  p.vx = -sign*speed;
  p.vy = -116;
  hit('x',sign,speed);
  return true;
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
