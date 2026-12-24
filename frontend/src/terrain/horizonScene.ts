import * as T from 'three';
import { isSoftwareWebGL } from '../perf';
import { sky } from './sky';
import { parcelSurface } from './parcelSurface';

import type { Plot } from './farmland';
import type { TownPlan } from './town';

export function mountHorizon(
  host: HTMLDivElement,
  plan: TownPlan,
  plots: Plot[],
  onContextLost?: () => void,
) {
  const q = plan.quality;
  const canvas = document.createElement('canvas');
  canvas.setAttribute('aria-hidden','true');
  const gl = canvas.getContext('webgl2',{
    alpha:false,
    antialias:q.antialias,
    powerPreference:q.tier==='high' ? 'default' : 'low-power',
  });
  if (!gl || isSoftwareWebGL(gl)) {
    gl?.getExtension('WEBGL_lose_context')?.loseContext();
    return;
  }
  const renderer = new T.WebGLRenderer({canvas, context:gl, alpha:false, antialias:q.antialias});
  renderer.setClearColor(plan.night ? 0x0c1730 : 0xbfdfef, 1);
  host.prepend(canvas);
  const scene = new T.Scene();
  const camera = new T.PerspectiveCamera(43,1,1,360);
  const night = plan.night;
  const sun = new T.DirectionalLight(night ? 0xb4d2ff : 0xffe3ac, night ? 1.95 : 3.25);
  sun.target.position.set(4,0,-55);
  sun.position.set(-84,74,-48);
  // The fixed landscape casts into one cached shadow map. Camera motion and
  // the crop animations do not need another depth pass.
  renderer.shadowMap.enabled=true;
  renderer.shadowMap.type=T.PCFShadowMap;
  renderer.shadowMap.autoUpdate=false;
  renderer.shadowMap.needsUpdate=true;
  sun.castShadow=true;
  sun.shadow.mapSize.set(q.shadowSize,q.shadowSize);
  const closePhone=plan.compact && plan.phone;
  const radius=closePhone ? 52 : plan.compact ? 33 : 69;
  Object.assign(sun.shadow.camera,{left:-radius,right:radius,bottom:-radius,top:radius,near:10,far:212});
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.normalBias=.035;
  sun.shadow.bias=-.00016;
  scene.add(sun.target);
  // The mobile city is compressed around the gates. Keep the foreground
  // clear and lose the far end of Dacia in the same haze at either scale.
  const fogColor=night ? 0x111f3d : 0xffefde;
  scene.fog = closePhone ? new T.Fog(fogColor,night ? 48 : 48,night ? 156 : 154)
    : plan.compact ? new T.Fog(fogColor,night ? 52 : 53,106) : new T.Fog(fogColor,night ? 50 : 46,night ? 194 : 194);
  scene.add(sun,new T.HemisphereLight(night ? 0x6288c4 : 0xe4edff,night ? 0x35435e : 0x957355,night ? 1.32 : 1.27));
  const world = new T.Group();
  scene.add(world);
  const land = parcelSurface(world,plan,plots);
  // Anchor radial fog on Dacia Blvd's screen axis so the elevated western
  // hillside and the lower eastern Botanica valley dissolve into the horizon
  // evenly at the same visual depth instead of the right side fading earlier.
  const fogCenter = plan.world(0, 0)[0];
  const leftW = plan.compact ? '.65' : '.92';
  const rightW = plan.compact ? '.65' : '.35';
  world.traverse(o=>{
    if(!(o instanceof T.Mesh || o instanceof T.Line))return;
    const mats=Array.isArray(o.material)?o.material:[o.material];
    for(const m of mats){
      if(!m || m.userData.radialFog)continue;
      m.userData.radialFog=true;
      const prev=m.onBeforeCompile;
      const prevKey=m.customProgramCacheKey;
      m.customProgramCacheKey=()=>`${prevKey?prevKey.call(m):''}|rf2|${plan.compact?1:0}`;
      m.onBeforeCompile=(shader:T.WebGLProgramParametersWithUniforms,r:T.WebGLRenderer)=>{
        prev.call(m,shader,r);
        shader.vertexShader=shader.vertexShader.replace(
          '#include <fog_vertex>',
          `#ifdef USE_FOG
            float fogDx = mvPosition.x - ${fogCenter.toFixed(2)};
            float fogWx = fogDx < 0. ? ${leftW} : ${rightW};
            vFogDepth = length(vec3(fogDx * fogWx, mvPosition.y * .40, mvPosition.z));
          #endif`,
        );
      };
    }
  });
  scene.add(sky(land.time,night,plan.compact));
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');

  const targets=host.querySelectorAll<HTMLButtonElement>('.field-plot');
  const markers=host.querySelectorAll<HTMLElement>('.plot-marker');
  const prevKeys=Array.from({length:targets.length},()=>'');
  const prevMarkerKeys=Array.from({length:targets.length},()=>'');
  let prevLabel='';
  let hostTop=0;
  let listingLinks:{left:number;right:number;bottom:number}[]=[];
  function measureOverlay() {
    hostTop=host.getBoundingClientRect().top;
    listingLinks=[];
    host.parentElement?.querySelectorAll<HTMLAnchorElement>('a[href="/listings"]').forEach(link=>{
      const b=link.getBoundingClientRect();
      if(b.width) listingLinks.push({left:b.left,right:b.right,bottom:b.bottom});
    });
  }
  const projected=new T.Vector3();
  let width=0, height=0, pitch=.266, x=0, y=0, selected=-1;
  let dprScale=1;
  function applyPixelRatio(resizeCanvas=true) {
    if (!width || !height) return;
    const ratio = Math.max(0.75, Math.min(devicePixelRatio, q.maxDpr, Math.sqrt(q.maxPixels/(width*height))) * dprScale);
    if (Math.abs(renderer.getPixelRatio() - ratio) > 0.02) {
      renderer.setPixelRatio(ratio);
      if (resizeCanvas) renderer.setSize(width,height,false);
    }
  }
  function poseCamera(still:boolean) {
    const drift = plan.compact ? .25 : .84;
    // Limit vertical travel to keep the near edge of the terrain offscreen.
    const vertical=plan.compact ? y*.32 : y;
    const baseY=closePhone ? 22.8 : plan.compact ? 20.75 : 26;
    camera.position.set(x*drift,baseY+vertical,still ? 0 : Math.sin(travel*.19)*1.45*drift);
    camera.rotation.set(-pitch-vertical*.009,-x*.007*drift,0);
    camera.updateMatrixWorld();
  }
  function frameLandscape(w:number,h:number) {
    width=w;
    height=h;
    if (closePhone) {
      camera.aspect=T.MathUtils.clamp(w/h,.42,.9);
      camera.fov=T.MathUtils.clamp(T.MathUtils.radToDeg(2*Math.atan(.278/camera.aspect)),42,56);
      pitch=T.MathUtils.degToRad(camera.fov)*.228;
    } else {
      camera.aspect=plan.compact ? T.MathUtils.clamp(w/h,.63,.9) : T.MathUtils.clamp(w/h,1.52,1.97);
      camera.fov=plan.compact ? 44 : 43;
      pitch=T.MathUtils.degToRad(camera.fov)*(plan.compact ? .22 : .328);
    }
    camera.updateProjectionMatrix();
  }

  // Project the near edge at ground level and the far edge at crop height,
  // keeping the original field reachable for the entire lift.
  function placePlots() {
    targets.forEach((button,i)=>{
      const {footprint,anchor,top}=land.parcels[i];
      let left=Infinity, right=-Infinity, high=Infinity, low=-Infinity;
      const site=plots[i].use==='housing';
      const points=footprint.map((p,k)=>{
        projected.copy(p);
        if (k>=4 && k<=12){
          projected.y+=top.position.y*1.5;
          // Keep the upper floors and crane inside the hit area while
          // retaining the original, unraised front boundary.
          if(site){
            const size=(plan.right-plan.left)*plan.scale/7.8;
            projected.y+=size*(i===selected?6.82:4.65);
          }
        }
        projected.project(camera);
        const x=Math.round((1+projected.x)*width/2);
        const y=Math.round((1-projected.y)*height/2);
        left=Math.min(left,x);
        right=Math.max(right,x);
        high=Math.min(high,y);
        low=Math.max(low,y);
        return [x,y];
      });
      const visibleWidth=Math.min(right,width)-Math.max(0,left);
      const visibleHeight=Math.min(low,height)-Math.max(0,high);
      const hidden=visibleWidth<Math.max(24,(right-left)*.55) ||
        visibleHeight<Math.max(20,(low-high)*.6);
      if(button.hidden!==hidden) button.hidden=hidden;
      const marker=markers[i];
      if(marker && marker.hidden!==hidden) marker.hidden=hidden;
      if(hidden) return;
      if(marker) {
        projected.copy(anchor);
        projected.y+=top.position.y;
        projected.project(camera);
        const mx=((1+projected.x)*width/2).toFixed(2);
        const my=((1-projected.y)*height/2).toFixed(2);
        const mKey=`${mx},${my}`;
        if(mKey!==prevMarkerKeys[i]){
          prevMarkerKeys[i]=mKey;
          marker.style.transform=`translate3d(${mx}px,${my}px,0)`;
        }
      }
      if(i===selected) {
        const anchor=site && plan.compact ? right+51 : (left+right)/2;
        const x=T.MathUtils.clamp(anchor,96,width-96);
        // Keep the completed tower and the city gates visible together.
        // Keep the water visible when the desktop search sits above it.
        const below=site || (plots[i].use==='waterfront' && !plan.compact);
        let y=below ? Math.min(height-10,low+35) : high-10;
        // When headroom is tight keep the label on its own field, clear
        // of the search and the all-listings link.
        for(const b of listingLinks){
          if(!below && b.left-102<x && b.right+102>x && b.bottom-hostTop>y-42)
            y=Math.min(low-3,(high+low)/2+16);
        }
        const lx=Math.round(x), ly=Math.round(T.MathUtils.clamp(y,40,height-6));
        const lKey=`${lx},${ly}`;
        if(lKey!==prevLabel){
          prevLabel=lKey;
          host.style.setProperty('--plot-x',lx+'px');
          host.style.setProperty('--plot-y',ly+'px');
        }
      }
      const key=`${left},${high},${right},${low},${points[0][0]},${points[0][1]},${points[4]?.[0]??0},${points[4]?.[1]??0}`;
      if(key===prevKeys[i]) return;
      prevKeys[i]=key;
      const path=points.map(([x,y])=>(x-left)+'px '+(y-high)+'px');
      // Give the smallest phone plots a forgiving tap area without
      // changing the projected boundary or moving its centre.
      const tap=plan.phone ? ` scale(${Math.max(1,44/(right-left))},${Math.max(1,44/(low-high))})` : '';
      button.style.transform=`translate3d(${left}px,${high}px,0)${tap}`;
      button.style.width=(right-left)+'px';
      button.style.height=(low-high)+'px';
      button.style.clipPath='polygon('+path.join(',')+')';
    });
  }
  let travel=0;
  let active=true, lost=false, sized=false, frame=0, prev=0, elapsed=0, tx=0, ty=0;
  let resizeTimer:number | undefined;
  let perfStep=0, sampleFrames=0, sampleDt=0, lastRender=0;
  function request() {
    if (active && !lost && !document.hidden && width && !frame && !host.hidden)
      frame=requestAnimationFrame(draw);
  }
  function draw(now:number) {
    frame=0;
    if (!active || lost || document.hidden || host.hidden) return;
    if (perfStep>=2 && now-lastRender<32) {
      request();
      return;
    }
    const still=reduced.matches;
    const rawDt=prev ? (now-prev)/1000 : 0.016;
    const dt=Math.min(.05,Math.max(0,rawDt));
    prev=now;
    lastRender=now;
    // Adaptive FPS watchdog: if live frame times stay under ~22 fps, first
    // scale down pixel ratio, then pace to 30 fps so weak GPUs stay responsive.
    if (!still && perfStep<2 && rawDt>0 && rawDt<0.5) {
      sampleFrames++;
      sampleDt+=rawDt;
      if (sampleFrames>=45) {
        if (sampleDt/sampleFrames>0.044) {
          perfStep++;
          if (perfStep===1) {
            dprScale=0.78;
            applyPixelRatio();
          }
        }
        sampleFrames=0;
        sampleDt=0;
      }
    }
    elapsed+=dt;
    const t=still ? 0 : elapsed;
    const ease=still ? 1 : selected>=0 ? 0 : 1-Math.exp(-dt*4);
    if(selected<0 && !still) travel+=dt;
    x += ((still ? 0 : tx*2.3 + Math.sin(travel*.14)*1.66)-x)*ease;
    y += ((still ? 0 : ty*1.6 + Math.sin(travel*.22)*.54)-y)*ease;
    poseCamera(still);
    land.animate(t,selected,dt,still);
    placePlots();
    renderer.render(scene,camera);
    if (!still) request();
  }
  function commitCanvasSize() {
    if (!width || !height || lost) return;
    applyPixelRatio(false);
    renderer.setSize(width,height,false);
    if (active && !document.hidden && !host.hidden) {
      poseCamera(reduced.matches);
      placePlots();
      renderer.render(scene,camera);
    }
  }
  const resize=new ResizeObserver(()=>{
    const w=host.clientWidth, h=host.clientHeight;
    if (!w || !h || (w===width && h===height)) return;
    frameLandscape(w,h);
    measureOverlay();
    prevKeys.fill('');
    prevMarkerKeys.fill('');
    prevLabel='';
    if (!sized) {
      sized=true;
      applyPixelRatio(false);
      renderer.setSize(w,h,false);
      request();
      return;
    }
    // Keep the existing GPU buffer live while dragging so the window never
    // flashes or stalls on repeated MSAA allocations, then sharpen once settled.
    window.clearTimeout(resizeTimer);
    resizeTimer=window.setTimeout(commitCanvasSize,140);
    request();
  });
  const visibility=new IntersectionObserver(([entry])=>{
    active=entry.isIntersecting;
    if (active) { prev=0; request(); }
  });
  const onDocVis=()=>{
    if (document.hidden) {
      cancelAnimationFrame(frame);
      frame=0;
    } else {
      prev=0;
      request();
    }
  };
  const onLost=(e:Event)=>{
    e.preventDefault();
    lost=true;
    cancelAnimationFrame(frame);
    frame=0;
    onContextLost?.();
  };
  const pointer=new T.Vector2(),raycaster=new T.Raycaster();
  type Pointer={clientX:number;clientY:number};
  function ripple(at:Pointer | undefined,entering:boolean) {
    const disturb=land.parcels[selected]?.disturb;
    if(!disturb || reduced.matches || !width || !height)return;
    if(at){
      const rect=host.getBoundingClientRect();
      pointer.set((at.clientX-rect.left)*2/width-1,1-(at.clientY-rect.top)*2/height);
      raycaster.setFromCamera(pointer,camera);
    }
    disturb(at ? raycaster.ray : undefined,entering);
  }
  const move=(e:PointerEvent)=>{
    if (!active || e.pointerType!=='mouse' || reduced.matches) return;
    if(e.target===targets[selected])ripple(e,false);
    tx=e.clientX/innerWidth-.5;
    ty=e.clientY/innerHeight-.5;
  };
  resize.observe(host);
  visibility.observe(host);
  window.addEventListener('pointermove',move,{passive:true});
  document.addEventListener('visibilitychange',onDocVis);
  canvas.addEventListener('webglcontextlost',onLost);
  reduced.addEventListener('change',request);
  function dispose(){
    cancelAnimationFrame(frame);
    window.clearTimeout(resizeTimer);
    window.removeEventListener('pointermove',move);
    document.removeEventListener('visibilitychange',onDocVis);
    canvas.removeEventListener('webglcontextlost',onLost);
    reduced.removeEventListener('change',request);
    visibility.disconnect();
    resize.disconnect();
    scene.traverse(o=>{
      if (o instanceof T.Mesh || o instanceof T.Points || o instanceof T.Line) {
        if(o instanceof T.InstancedMesh) o.dispose();
        o.geometry.dispose();
        o.material.dispose();
      }
    });
    land.dispose();
    sun.shadow.dispose();
    renderer.dispose();
    canvas.remove();
  }
  return { dispose, select(index:number,at?:Pointer) {
    if(index===selected)return;
    selected=index;
    if(index>=0)ripple(at,true);
    request();
  } };
}
