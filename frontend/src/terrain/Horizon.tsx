import { useEffect, useMemo, useRef, useState } from 'react';
import { fetchMapBounds } from '../api';
import { usePageNavigate } from '../navigation';
import { defaultFilters, useFilters } from '../filterContext';
import { getQualityProfile } from '../perf';
import { makePlots, type Plot } from './farmland';
import { townPlan } from './town';
import { mountHorizon } from './horizonScene';

const uses = {
  housing: {type:'construction', title:'Construction land'},
  orchard: {type:'garden', title:'Gardens & orchards'},
  waterfront: {type:'forest_water', title:'Forest & waterfront'},
  wheat: {type:'agricultural', title:'Agricultural land'},
} as const;
const portrait = '(max-aspect-ratio: 9/10)';
const phoneLayout = '(max-width: 767px), (pointer: coarse) and (max-height: 540px)';
const darkScheme = '(prefers-color-scheme: dark)';

function useLayout(query:string) {
  const [matches,setMatches] = useState(()=>matchMedia(query).matches);
  useEffect(()=>{
    const layout=matchMedia(query);
    const update=()=>setMatches(layout.matches);
    layout.addEventListener('change',update);
    return ()=>layout.removeEventListener('change',update);
  },[query]);
  return matches;
}

export default function Horizon({visible}:{visible:boolean}) {
  const compact=useLayout(portrait);
  const phone=useLayout(phoneLayout);
  const night=useLayout(darkScheme);
  return <Landscape key={`${compact}-${phone}-${night}`} compact={compact} phone={phone} night={night} visible={visible}/>;
}

function Landscape({compact,phone,night,visible}:{compact:boolean;phone:boolean;night:boolean;visible:boolean}) {
  const host = useRef<HTMLDivElement>(null);
  const scene = useRef<ReturnType<typeof mountHorizon>>(undefined);
  const quality = useMemo(()=>getQualityProfile(phone),[phone]);
  const [fallback, setFallback] = useState(()=>quality.tier==='fallback');
  const timer=useRef<number | undefined>(undefined);
  const lastPointer=useRef('');
  const [active, setActive] = useState(-1);
  const {filters,setFilters} = useFilters();
  const navigate = usePageNavigate();
  const plan=useMemo(()=>townPlan(compact,phone,night,quality),[compact,phone,night,quality]);
  const plots=useMemo(()=>makePlots(plan),[plan]);
  const chosen=plots[active] && uses[plots[active].use];
  const [counts,setCounts]=useState<Record<string,number>>({});
  const count=chosen && counts[chosen.type];

  // Facets also include listings without coordinates. Use the same extent
  // query as Explore, once per category that the visitor previews.
  useEffect(()=>{
    if(!chosen || count!=null) return;
    const ctrl=new AbortController();
    const {type}=chosen;
    fetchMapBounds({...defaultFilters(),terrainTypes:[type]},{signal:ctrl.signal})
      .then(result=>{
        if(!ctrl.signal.aborted) setCounts(old=>({...old,[type]:result.count}));
      })
      .catch(()=>{}); // Keep the category link available if the count is unavailable.
    return ()=>ctrl.abort();
  },[chosen,count]);

  function select(index:number,at?:{clientX:number;clientY:number}) {
    window.clearTimeout(timer.current);
    scene.current?.select(index,at);
    setActive(index);
  }
  function leave() {
    window.clearTimeout(timer.current);
    timer.current=window.setTimeout(()=>select(-1),230);
  }
  function explore(plot:Plot) {
    setFilters({...defaultFilters(),currency:filters.currency, areaUnit:filters.areaUnit,
      terrainTypes:[uses[plot.use].type]});
    navigate('/explore');
  }
  useEffect(() => {
    return () => {
      scene.current?.dispose();
      scene.current=undefined;
    };
  }, [plan,plots]);
  useEffect(() => {
    select(-1);
    if (!visible) {
      if (!quality.releaseHiddenScene || !scene.current) return;
      // On phones & low-memory devices, release the hidden 3D WebGL context
      // shortly after navigating away so MapLibre on /explore gets full VRAM.
      const release = window.setTimeout(() => {
        scene.current?.dispose();
        scene.current = undefined;
      }, 1200);
      return () => window.clearTimeout(release);
    }
    if (fallback) return;
    // Schedule only the first build. A cancelled mount (including the
    // development StrictMode check) never constructs a second city.
    const frame = requestAnimationFrame(() => {
      if (!host.current) return;
      scene.current ??= mountHorizon(host.current,plan,plots,() => {
        scene.current?.dispose();
        scene.current = undefined;
        setFallback(true);
      });
      if (!scene.current) setFallback(true);
    });
    const outside = (event:Event) => {
      if (!(event.target as Element).closest('.field-plot, .plot-marker, .plot-caption')) select(-1);
    };
    const escape = (event:KeyboardEvent) => {
      if(event.key==='Escape') select(-1);
    };
    document.addEventListener('pointerdown',outside);
    document.addEventListener('keydown',escape);
    return () => {
      cancelAnimationFrame(frame);
      document.removeEventListener('pointerdown',outside);
      document.removeEventListener('keydown',escape);
      window.clearTimeout(timer.current);
    };
  }, [plan,plots,visible,phone,fallback,quality.releaseHiddenScene]);

  return (
    <div className="horizon-scene" ref={host} hidden={!visible}>
      {fallback ? <div className="horizon-fallback" aria-hidden="true" /> : plots.map((plot,i)=>(
        <button key={plot.use} className="field-plot" type="button"
          aria-label={`Explore ${uses[plot.use].title.toLowerCase()} (${plot.use})`}
          onPointerDown={e=>{lastPointer.current=e.pointerType;}}
          onPointerEnter={e=>{if(e.pointerType==='mouse') select(i,e);}}
          onPointerLeave={e=>{if(e.pointerType==='mouse' && active===i) leave();}}
          onFocus={e=>{if(e.currentTarget.matches(':focus-visible')) select(i);}}
          onBlur={e=>{if(active===i && !e.relatedTarget?.closest('.plot-caption')) select(-1);}}
          onClick={e=>{
            if (e.detail && lastPointer.current==='touch' && active!==i) select(i,e);
            else explore(plot);
          }} />
      ))}
      {!fallback && plots.map((plot,i)=>(
        <button
          key={`m-${plot.use}`}
          type="button"
          tabIndex={-1}
          aria-hidden="true"
          data-active={active === i || undefined}
          className="plot-marker"
          style={{ ['--pin-delay' as string]: `${(i * 1.1).toFixed(2)}s` }}
          onPointerDown={e=>{lastPointer.current=e.pointerType;}}
          onPointerEnter={e=>{if(e.pointerType==='mouse') select(i,e);}}
          onPointerLeave={e=>{if(e.pointerType==='mouse' && active===i) leave();}}
          onClick={e=>{
            if (e.detail && lastPointer.current==='touch' && active!==i) select(i,e);
            else explore(plot);
          }}
        >
          <span className="plot-pin"><span /></span>
        </button>
      ))}
      {chosen && (
        <button type="button" tabIndex={-1} className="plot-caption"
          onPointerEnter={()=>window.clearTimeout(timer.current)}
          onPointerLeave={e=>{if(e.pointerType==='mouse') leave();}}
          onClick={()=>explore(plots[active])}>
          {chosen.title} {count!=null && <span>· {count}</span>} ↗
        </button>
      )}
    </div>
  );
}
