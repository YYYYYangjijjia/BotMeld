import {useLayoutEffect,useRef,type RefObject} from 'react';
import {tr} from './locale.ts';
import {PetBody,PetHeart,PetTether,stretchTether} from './TitlePet.tsx';
import {clamp,elastic,grab,rebound,releaseSpeed} from './titlePhysics.ts';
import {impact,clearImpacts,petFlash} from './petImpact.ts';
import {arcHeight,carryFrame,departure,landing,gravity,screenGravity,stepPocket,type Ball} from './pocketPhysics.ts';
import {onPhoneBackground} from './usePhoneSwipe.ts';
import './pocketPet.css';

export function PocketPet({deck,size,tilt,paused}:{deck:RefObject<HTMLDivElement|null>;size:number;tilt:boolean;paused:boolean}) {
  const layer=useRef<HTMLDivElement>(null);
  const ball=useRef<Ball>({x:NaN,y:0,vx:0,vy:0,roll:0});
  useLayoutEffect(()=>{
    return attach(deck.current!,layer.current!,ball.current,size,tilt,paused);
  },[deck,size,tilt,paused]);
  return <div className="pocket-pet" ref={layer}>
    <button type="button" className="pocket-touch" disabled={paused}
      aria-label={tr('顶栏陪伴小宠')} aria-description={tr('点一下唤醒，拖动后松手甩出')}>
      <PetTether/>
      <PetBody/>
      <span className="pocket-heart" aria-hidden="true"><PetHeart/></span>
    </button>
  </div>;
}

function attach(deck:HTMLElement, layer:HTMLElement,p:Ball,size:number,tilt:boolean,paused:boolean) {
  const home=deck.parentElement!;
  const slots=[...deck.querySelectorAll<HTMLElement>('.mobile-page > header > .fill')];
  const button=layer.querySelector('button')!;
  const skin=button.querySelector<SVGElement>('.pet-body')!;
  const tether=button.querySelector<SVGPathElement>('.pet-tether path')!;
  const pupils=skin.querySelector<SVGGElement>('.pet-pupils')!;
  const heart=button.querySelector<HTMLElement>('.pocket-heart')!;
  let stopGravity:(()=>void)|undefined;
  let flash:Animation|undefined;
  const reduce=matchMedia('(prefers-reduced-motion: reduce)');
  const radius=size/2;
  skin.style.width=skin.style.height=size*108/82+'px';
  let raf=0, time=0, until=0, idle=0, lastHit=-Infinity, pressed=0, horizontal=true;
  let stopped=document.hidden, disposed=false, detached=false, previous=0;
  let width=0,cy=0, moving=false, measureUntil=0, fits=false;
  let advanced=false;
  let source:ReturnType<typeof departure>|undefined;
  let receiving:typeof lane|undefined;
  let bounceAt=-Infinity, direction=0;
  let lane={min:0,max:0,height:8},g={x:0,y:1};
  let drag:(ReturnType<typeof grab> & {pointerType:string})|undefined;
  let snap:{dx:number;dy:number;start:number}|undefined;
  let dx=0,dy=0;
  function wake() {
    if (!paused&&!stopped&&!disposed&&!raf) raf=requestAnimationFrame(frame);
  }
  function measure(){
    const now=performance.now();
    // Time asleep before the gesture is not part of its trajectory.
    if(!raf&&!moving&&time)time=Math.max(time,now-1000/60);
    measureUntil=now+340;
    wake();
  }
  function alert(){
    until=performance.now()+5200;
    button.dataset.awake='';
    clearTimeout(idle);
    idle=window.setTimeout(()=>{if(!drag)delete button.dataset.awake;},5250);
    wake();
  }
  function strike(axis:'x'|'y',sign:number,speed:number){
    if (reduce.matches || speed<54 || time-lastHit<92) return;
    lastHit=time;
    horizontal=axis==='x';
    pressed=Math.min(.33,.09+speed/1550);
    impact(layer,p.x+(horizontal?sign*radius:0),cy+p.y+(horizontal?0:sign*radius),radius,axis,sign);
    alert();
  }
  function bounds(dt:number) {
    const slot=slots.find(s=>!s.parentElement!.parentElement!.hasAttribute('inert'));
    if(!slot) {button.hidden=true;fits=false;return;}
    const box=slot.getBoundingClientRect(), origin=layer.getBoundingClientRect();
    const strip=deck.getBoundingClientRect();
    const index=slots.indexOf(slot);
    const offset=strip.left-origin.left;
    // A swipe can complete between paints. Only transport by actual deck
    // displacement, never by the selected tab or its new slot position.
    const resize=width!==strip.width;
    const delta=resize ? 0 : offset-previous;
    if(resize||reduce.matches){source=undefined;detached=false;}
    if(!resize&&!reduce.matches&&!drag&&!detached&&!source&&(delta||Math.abs(offset+index*strip.width)>.35)&&fits)
      source=departure(lane);
    const travelling=Math.abs(offset+index*strip.width)>.35;
    const center=box.left-strip.left-index*strip.width;
    width=strip.width;
    cy=box.top+box.height/2-origin.top;
    const inset=Math.max(radius+3,Math.min(21,box.width/2));
    lane={min:center+inset,max:center+box.width-inset,height:Math.max(2,Math.min(9,slot.parentElement!.offsetHeight/2-radius-4))};
    fits=box.width>=size+6 && width>0;
    button.hidden=!fits;
    if (!fits) {previous=offset;source=undefined;detached=false;return;}
    let contact=false;
    if(!Number.isFinite(p.x)){
      // Start in contact. Spawning above the floor creates an unsolicited
      // bounce and briefly removes static traction on the first swipe.
      p.x=(lane.min+lane.max)/2;
      p.y=reduce.matches ? 0 : Math.sign(g.y)*lane.height;
    }
    if(source){
      advanced=true;
      const age=carryFrame(p,source,delta,width,radius,dt,g,strike,time-bounceAt<330,
        dt>.05&&!home.closest('[data-drag]'),travelling?undefined:lane);
      if(age!==undefined){
        bounceAt=time-age*1000;
        direction=-source.side;
        contact=true;
        source=undefined;
        detached=true;
      }
      else if(!travelling && !delta && (source.pressure<.22 || Math.abs(source.offset)<.5))source=undefined;
    }else if(reduce.matches || (!moving&&!travelling&&!detached&&!p.vx&&!drag)){
      p.x=clamp(p.x,lane.min,lane.max);
    }
    receiving=undefined;
    if(detached&&travelling&&!contact){
      const target=landing(p.x,slots.map(s=>{
        const r=s.getBoundingClientRect();
        return {min:r.left-origin.left+inset,max:r.right-origin.left-inset,height:lane.height};
      }),width,radius,time-bounceAt<330);
      if(target){
        receiving={...target,min:Math.max(radius,target.min),max:Math.min(width-radius,target.max)};
        if(p.x>=receiving.min&&p.x<=receiving.max){
          source=departure(target);
          detached=false;
        }
      }
    }
    moving=travelling||!!source;
    if (!moving) detached=false;
    previous=offset;
    return contact;
  }
  function frame(now:number) {
    raf=0;
    const elapsed=time?Math.max(0,(now-time)/1000):0;
    const dt=Math.min(.05,elapsed);
    time=now;
    advanced=false;
    const contact=(now<=measureUntil || moving || !width) && bounds(elapsed);
    if(!fits)return;
    if(!drag&&!reduce.matches&&!contact){
      if(!moving&&!advanced) stepPocket(p,lane,g,dt,strike,undefined,time-bounceAt<330);
      else if(detached||receiving) stepPocket(p,receiving??{...lane,min:radius,max:width-radius},g,dt,strike,undefined,time-bounceAt<330);
      if(snap){
        const k=rebound(Math.max(0,now-snap.start)/1000);
        dx=snap.dx*k;dy=snap.dy*k;
        if(now-snap.start>=400)snap=undefined;
      }
    }
    const flight=moving || p.x<lane.min-1 || p.x>lane.max+1;
    // The arc is visual only. The rolling body keeps its horizontal speed
    // and can hit the opposite wall before the arc has finished.
    const phase=reduce.matches ? 1 : clamp((now-bounceAt)/330,0,1);
    const lift=arcHeight(phase,cy+p.y-radius-2);
    const tilt=p.roll*phase+direction*25*Math.sin(2*Math.PI*phase);
    const length=Math.hypot(dx,dy),stretch=Math.min(.45,length*.018);
    const angle=Math.atan2(dy,dx);
    button.toggleAttribute('data-pulled',length>.1);
    if(length>.1)stretchTether(tether,length,angle);
    const pressure=source?.pressure??0;
    const sx=pressure ? 1-pressure : horizontal?1-pressed:1+pressed*.6;
    button.style.pointerEvents=flight&&!drag?'none':'';
    button.style.transform='translate3d('+(p.x-21+(source?.side??0)*pressure*radius)+'px,'+(cy+p.y-21-lift)+'px,0)';
    skin.style.transform='translate('+dx+'px,'+dy+'px) rotate('+angle+'rad) scale('+(1+stretch)+','+(1-.42*stretch)+') rotate('+(-angle)+'rad) scale('+sx+','+(1/Math.sqrt(sx))+') rotate('+tilt+'deg)';
    pupils.style.transform='translate('+clamp(p.vx/55+dx*.2,-6,6)+'px,'+clamp(p.vy/40+dy*.2,-4,4)+'px)';
    button.toggleAttribute('data-squeeze',pressure>.06 || pressed>.06 || stretch>.25);
    pressed=Math.max(0,pressed-1.65*dt);
    if (moving || now<measureUntil || (!drag&&!reduce.matches&&(p.vx||p.vy||pressed||Math.abs(p.roll)>.04||snap||flight||phase<1))) wake();
  }
  function down(e:PointerEvent){
    if(stopped||!fits||drag||!e.isPrimary||e.button!==0||moving)return;
    bounceAt=-Infinity;
    alert();
    button.setPointerCapture(e.pointerId);
    button.dataset.held='';
    drag={...grab(e,p.x,p.y),pointerType:e.pointerType};
    snap=undefined;
    p.vx=p.vy=dx=dy=pressed=0;
  }
  function move(e:PointerEvent){
    if(!drag||e.pointerId!==drag.id)return;
    const {x,y,vx,vy}=drag.sample(e);
    if(!drag.moved||reduce.matches)return;
    p.x=clamp(x,lane.min,lane.max);
    p.y=clamp(y,-lane.height,lane.height);
    // Keep the face on screen while the tether can reach over the page.
    const margin=radius*1.45,limit=82;
    const nextX=elastic(x-p.x,limit,x<p.x?p.x-margin:width-p.x-margin);
    const nextY=elastic(y-p.y,limit,y<p.y?cy+p.y-margin:Infinity);
    if(Math.abs(nextX)>=6&&Math.abs(dx)<6)strike('x',Math.sign(nextX),Math.abs(vx));
    if(Math.abs(nextY)>=6&&Math.abs(dy)<6)strike('y',Math.sign(nextY),Math.abs(vy));
    dx=nextX;dy=nextY;
    wake();
    return {vx,vy};
  }
  function release(e?:PointerEvent){
    if(!drag||(e&&e.pointerId!==drag.id))return;
    const speed=e?.type==='pointerup'?move(e):undefined;
    const tap=e?.type==='pointerup'&&!drag.moved;
    const id=drag.id;
    drag=undefined;
    delete button.dataset.held;
    if(!e&&button.hasPointerCapture(id))button.releasePointerCapture(id);
    if(speed){
      p.vx=releaseSpeed(dx,speed.vx,15,900);
      p.vy=releaseSpeed(dy,speed.vy,3.4,270);
    }
    if(dx||dy)snap={dx,dy,start:performance.now()};
    if(tap)hop();
    else alert();
  }
  function endTouch(e:TouchEvent){
    if(drag?.pointerType!=='touch'||e.touches.length)return;
    // Let pointerup supply the throw velocity first. A later grab owns its own release.
    const current=drag;
    requestAnimationFrame(()=>{if(drag===current)release()});
  }
  function hop(){
    flash?.cancel();
    heart.toggleAttribute('data-left',p.x<=(lane.min+lane.max)/2);
    flash=petFlash(heart,reduce.matches);
    if(!reduce.matches){p.vx=p.x>(lane.min+lane.max)/2?-300:300;p.vy=-198;}
    alert();
  }
  function click(e:MouseEvent){
    if(!e.detail)hop();
    const orientation=window.DeviceOrientationEvent as typeof DeviceOrientationEvent & {requestPermission?:()=>Promise<string>};
    if(tilt&&!stopGravity&&!reduce.matches&&orientation?.requestPermission&&!asked){
      asked=true;
      void orientation.requestPermission().catch(()=>{asked=false;});
    }
  }
  function sensor(e:DeviceOrientationEvent){
    if(stopped||reduce.matches||e.beta==null||e.gamma==null||!Number.isFinite(e.beta+e.gamma))return;
    steer(gravity(e.beta,e.gamma,rotation()));
  }
  function rotation(){return screen.orientation?.angle??window.orientation??0;}
  function steer(next:typeof g){
    if(stopped||reduce.matches||!Number.isFinite(next.x+next.y))return;
    if(Math.abs(g.x-next.x)<.015&&Math.abs(g.y-next.y)<.015&&!!g.x===!!next.x&&!!g.y===!!next.y)return;
    g=next;
    if(Math.abs(g.x)>.06&&performance.now()>until)alert();
    wake();
  }
  function cancel(){
    stopped=true;
    if(drag&&button.hasPointerCapture(drag.id))button.releasePointerCapture(drag.id);
    drag=snap=undefined;
    delete button.dataset.held;
    delete button.dataset.pulled;
    delete button.dataset.squeeze;
    skin.style.transform=pupils.style.transform='';
    cancelAnimationFrame(raf);
    clearTimeout(idle);
    delete button.dataset.awake;
    flash?.cancel();
    clearImpacts(layer);
    p.vx=p.vy=p.roll=dx=dy=raf=time=pressed=0;
    width=previous=0;moving=detached=false;source=undefined;bounceAt=-Infinity;
    stopGravity?.();
    stopGravity=undefined;
    window.removeEventListener('deviceorientation',sensor);
  }
  function start(){
    if(document.hidden)return;
    stopped=false;
    if(reduce.matches) {
      stopGravity?.();
      stopGravity=undefined;
      window.removeEventListener('deviceorientation',sensor);
    } else if(tilt&&!stopGravity){
      const web=()=>window.addEventListener('deviceorientation',sensor);
      if(window.botmeld?.petGravity){
        stopGravity=window.botmeld.petGravity((x,y)=>steer(screenGravity(x,y,rotation())),()=>{
          stopGravity?.();
          stopGravity=undefined;
          web();
        });
      }else web();
    }
    if(reduce.matches){snap=undefined;dx=dy=p.vx=p.vy=p.y=p.roll=0;clearImpacts(layer);}
    measure();
  }
  // Keep the sleeping drawing in the home layer throughout interactive
  // back/cancel. The parent owns parallax. No sensors, timers or gestures.
  if(paused){
    const place=()=>{
      width=time=0;
      frame(performance.now());
    };
    place();
    const observer=new ResizeObserver(place);
    observer.observe(deck);
    for(const slot of slots)observer.observe(slot);
    return ()=>observer.disconnect();
  }
  const resize=new ResizeObserver(measure);
  resize.observe(deck);
  const change=new MutationObserver(measure);
  change.observe(home,{attributes:true,attributeFilter:['style','data-page']});
  change.observe(deck,{attributes:true,attributeFilter:['style']});
  for(const s of slots){
    resize.observe(s);
    change.observe(s.parentElement!.parentElement!,{attributes:true,attributeFilter:['style','data-pull']});
  }
  const unbind=onPhoneBackground(cancel);
  const events=new AbortController();
  const options={signal:events.signal};
  document.addEventListener('visibilitychange',start,options);
  document.addEventListener('resume',start,options);
  window.addEventListener('pageshow',start,options);
  reduce.addEventListener('change',start,options);
  button.addEventListener('contextmenu',e=>e.preventDefault(),options);
  button.addEventListener('pointerdown',down,options);
  button.addEventListener('pointermove',move,options);
  button.addEventListener('lostpointercapture',release,options);
  // Web views can redirect the end of a gesture away from the captured button.
  const capture={...options,capture:true,passive:true};
  for(const name of ['pointerup','pointercancel'] as const)window.addEventListener(name,release,capture);
  for(const name of ['touchend','touchcancel'] as const)window.addEventListener(name,endTouch,capture);
  window.addEventListener('blur',()=>release(),options);
  window.addEventListener('pointerdown',e=>{
    if(e.isPrimary&&drag?.pointerType===e.pointerType)release();
  },capture);
  button.addEventListener('click',click,options);
  start();
  return ()=>{disposed=true;cancel();unbind();resize.disconnect();change.disconnect();events.abort();};
}
let asked=false;
