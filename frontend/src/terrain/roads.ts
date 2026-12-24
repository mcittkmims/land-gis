import map from './botanica.json';

type XY=[number,number];
type Street={path:XY[];width:number;driveway?:boolean};
const unit=.106;

// Local coordinates go across and then along Dacia. Keep each carriageway
// independent through the central island and the bend past Burebista.
const alignment:XY[]=[[-126,0],[-38,0],[-26,-.12],[-14,-.05],[0,-.09],
  [18,-.17],[34,-.14],[42,0],[95,3.2],[158,6.8],[185,8.4]];
const laneWidth=.39;
const center=.956;
export function axis(v:number) {
  const i=alignment.findIndex(([depth])=>depth>=v);
  if(i<=0)return 0;
  // Smooth Catmull-Rom interpolation across the boulevard control points so
  // lanes, curbs and median lines curve continuously without polygonal kinks.
  const [v0,x0]=alignment[Math.max(0,i-2)];
  const [v1,x1]=alignment[i-1];
  const [v2,x2]=alignment[i];
  const [v3,x3]=alignment[Math.min(alignment.length-1,i+1)];
  const dv=v2-v1;
  const t=(v-v1)/dv;
  const m1=i>1 ? (x2-x0)/(v2-v0)*dv : x2-x1;
  const m2=i+1<alignment.length ? (x3-x1)/(v3-v1)*dv : x2-x1;
  const t2=t*t,t3=t2*t;
  return (2*t3-3*t2+1)*x1+(t3-2*t2+t)*m1+(-2*t3+3*t2)*x2+(t3-t2)*m2;
}
export function lane(side:number,index:number,v:number) {
  return axis(v)+side*(center+index*laneWidth);
}

export function roadNetwork(left:number,front:number,rear:number) {
  const roads:Street[]=map.roads.map(row=>{
    const path:XY[]=[];
    for(let j=1;j<row.length;j+=2)path.push([row[j]*unit,row[j+1]*unit]);
    return {path,width:row[0]*unit};
  }).filter(({path,width})=>{
    // Omit the short service branches into the woods above the pond.
    // Use the same network for paving and the tree clearance checks.
    return width>.5 || !path.every(([u,v])=>u>-30 && u<-26 && v>-19 && v<-7);
  });
  const middle=(front+rear)/2;
  // Allow clearance for the waiting trolley alongside the wider illustrated
  // traffic lane. Taper the platform back into Dacia at the merge.
  const terminal:XY[]=map.terminal.map(([u,v])=>{
    const clearance=u<30 ? .26*Math.min(1,Math.max(0,(-v-341)/13)) : 0;
    return [u*unit+clearance,v*unit];
  });
  // Join the opening in the west fence to the bend on Valea Crucii.
  const access:XY[]=[[left+.08,middle],[left-.67,middle],[left-1.06,middle-.21],
    [left-1.34,middle-.8],[-17.45,-18.31]];
  roads.push({path:terminal,width:.71},
    {path:access,width:.6,driveway:true},
    {path:[[12.54,-10.2],[16.8,-10.2],[17.39,-10.35]],width:.54,driveway:true});
  const sampledV:number[]=[];
  for(let v=-126;v<=185;v+=2.5)sampledV.push(v);
  const avenues:Street[]=[-1,1].map(side=>({
    path:sampledV.map(v=>[axis(v)+side*center,v]),width:3*laneWidth
  }));
  // Shared spatial index for trees, lamp posts and the breaks in painted
  // lines where another street crosses or merges with the avenue.
  type Segment={x:number;z:number;dx:number;dz:number;lengthSq:number;radius:number;main:boolean};
  const sections=new Map<number,Segment[]>();
  const key=(x:number,z:number)=>Math.floor(x/4)+Math.floor(z/4)*4096;
  for(const road of [...roads,...avenues]){
    const {path,width}=road;
    for(let i=1;i<path.length;i++){
      const [x,z]=path[i-1],[a,b]=path[i];
      const dx=a-x,dz=b-z,lengthSq=dx*dx+dz*dz;
      if(!lengthSq)continue;
      const segment={x,z,dx,dz,lengthSq,radius:width/2,main:avenues.includes(road)};
      const steps=Math.ceil(Math.sqrt(lengthSq));
      const visited=new Set<number>();
      for(let k=0;k<=steps;k++){
        const origin=key(x+dx*k/steps,z+dz*k/steps);
        if(visited.has(origin))continue;
        visited.add(origin);
        for(let u=-1;u<=1;u++)for(let v=-1;v<=1;v++){
          const cell=origin+u+v*4096;
          if(!sections.has(cell))sections.set(cell,[]);
          sections.get(cell)!.push(segment);
        }
      }
    }
  }
  function close(u:number,v:number,margin:number,ignoreMain=false) {
    return sections.get(key(u,v))?.some(({x,z,dx,dz,lengthSq,radius,main})=>{
      if(ignoreMain && main)return false;
      const t=Math.max(0,Math.min(1,((u-x)*dx+(v-z)*dz)/lengthSq));
      return (u-x-t*dx)**2+(v-z-t*dz)**2 < (radius+margin)**2;
    })??false;
  }
  return {roads,avenues,terminal,close};
}

export function pave(ctx:CanvasRenderingContext2D,world:(u:number,v:number)=>XY,
  scale:number,network:ReturnType<typeof roadNetwork>) {
  const {roads,avenues,close}=network;
  const all=[...roads,...avenues];
  function stroke(path:XY[],width:number,color:string){
    ctx.beginPath();
    for(const [u,v] of path)ctx.lineTo(...world(u,v));
    ctx.lineWidth=width*scale;
    ctx.strokeStyle=color;
    ctx.stroke();
  }
  ctx.save();
  ctx.lineJoin='round';
  // Driveways butt up to their yards without a raised curb at the entrance.
  function surface(extra:number,color?:string) {
    for(const road of all){
      ctx.lineCap=road.driveway?'butt':'round';
      stroke(road.path,road.width+extra,color??(road.width>=.89?'#646970':'#7a7d7a'));
    }
  }
  // Paint by material across the entire network. No segment's sidewalk
  // can run through the asphalt of a T-junction or a crossing.
  surface(.33,'#847f70');
  surface(.25,'#c6c0aa');
  surface(.092,'#e2dfce');
  surface(0);
  ctx.lineCap='butt';
  // Curbed central boulevard median, breaking cleanly at intersections.
  // Approaches have a flat concrete apron; past the gates a central paved
  // promenade runs between planted strips (as on real Bd. Dacia).
  const medianBreaks=[[-29.2,-24.2],[-16.6,-13.2],[30.6,36.6]];
  const inBreak=(v:number)=>medianBreaks.some(([a,b])=>v>=a && v<=b);
  const medianSegments:XY[][]=[];
  let current:XY[]=[];
  for(let v=-124;v<=156;v+=1.2){
    if(inBreak(v)){
      if(current.length>1)medianSegments.push(current);
      current=[];
    }else current.push([axis(v),v]);
  }
  if(current.length>1)medianSegments.push(current);
  ctx.lineCap='round';
  for(const seg of medianSegments){
    stroke(seg,.58,'#d6d1c0');
    stroke(seg,.44,'#5a6d37');
  }
  // Paved concrete median nose apron just south of Valea Crucii and central
  // promenade walkway running past Porțile Orașului into Botanica.
  const apron:XY[]=[];
  for(let v=-35;v<=-29.4;v+=1.4)apron.push([axis(v),v]);
  stroke(apron,.46,'#bdb9aa');
  for(const seg of medianSegments){
    const after=seg.filter(([,v])=>v>=1.5 && v<=125);
    if(after.length>1)stroke(after,.17,'#cbc6b6');
  }
  ctx.lineCap='butt';
  // Faint tyre tracks follow the smooth bends in the two carriageways.
  const trackV:number[]=[];
  for(let v=-126;v<=185;v+=2.5)trackV.push(v);
  for(const side of [-1,1])for(const index of [-1,0,1])for(const offset of [-.095,.095]){
    stroke(trackV.map(v=>[lane(side,index,v)+offset,v]),.077,'#24273530');
  }
  const paint='#f4f0d9';
  // Solid outer edge lines along both carriageways.
  for(const side of [-1,1]){
    for(const edge of [-1.46,1.46]){
      let run:XY[]=[];
      for(let v=-124;v<=155;v+=1.5){
        const u=lane(side,edge,v);
        if(close(u,v,.34,true)){
          if(run.length>1)stroke(run,.034,paint);
          run=[];
        }else run.push([u,v]);
      }
      if(run.length>1)stroke(run,.034,paint);
    }
  }
  // Yellow curb pull-in bays at Dacia transit stops.
  for(const [side,v0,v1] of [[1,-22.2,-19.6],[-1,-33.8,-31.2],[1,12.2,15.0],[-1,13.0,15.8]] as const){
    stroke([[lane(side,1.42,v0),v0],[lane(side,1.42,v1),v1]],.055,'#e5b32e');
  }
  // Zebra crossings, stop bars, solid approach dividers and directional arrows
  // sit before each junction, following the real skew of the cross streets.
  function arrow(u:number,v:number,dir:number,turn:number){
    const tip=v+dir*.34,tail=v-dir*.28;
    stroke([[u,tail],[u,tip]],.042,paint);
    stroke([[u-.09,tip-dir*.14],[u,tip],[u+.09,tip-dir*.14]],.038,paint);
    if(turn){
      const branch=v+dir*.04;
      stroke([[u,branch],[u+turn*.16,branch+dir*.08]],.038,paint);
      stroke([[u+turn*.11,branch+dir*.14],[u+turn*.17,branch+dir*.08],[u+turn*.11,branch+dir*.02]],.032,paint);
    }
  }
  for(const side of [-1,1]){
    const crossings=side>0?[-28.12,-16.04,31.4]:[-24.81,-13.62,35.82];
    const major=side>0?[-28.12,31.4]:[-24.81,35.82];
    for(let v=-124.24;v<155;v+=.68){
      if(close(lane(side,0,v),v,.3,true) || crossings.some(y=>Math.abs(y-v)<.94))continue;
      const solid=major.some(y=>{const d=(y-v)*side;return d>.9 && d<4.2;});
      for(const i of [-.5,.5])stroke([[lane(side,i,v),v],[lane(side,i,v+(solid?.72:.31)),v+(solid?.72:.31)]],.05,paint);
    }
    for(const v of crossings){
      for(let k=-3;k<=3;k++){
        const u=lane(side,0,v)+k*.156;
        stroke([[u,v-.24],[u,v+.24]],.084,paint);
      }
      const b=v-side*.51;
      stroke([[lane(side,-1.4,b),b],[lane(side,1.4,b),b]],.08,paint);
    }
    // Painted lane directional arrows ahead of major signalized intersections.
    for(const v of major){
      for(const dist of [1.45,3.25]){
        const pos=v-side*dist;
        arrow(lane(side,-1,pos),pos,side,-side);
        arrow(lane(side,0,pos),pos,side,0);
        arrow(lane(side,1,pos),pos,side,side);
      }
    }
  }
  // Leave the intersection boxes clear, including the skewed approaches
  // where an OSM way can end halfway across the boulevard.
  for(const {width,path} of roads){
    if(width<=.86)continue;
    let offset=0;
    for(let i=1;i<path.length;i++){
      const [x,v]=path[i-1],[a,b]=path[i];
      const length=Math.hypot(a-x,b-v);
      for(;offset<length;offset+=.65){
        const at=(t:number):XY=>[x+(a-x)*t/length,v+(b-v)*t/length];
        const start=at(offset);
        if(Math.abs(start[0]-axis(start[1]))<2.1)continue;
        stroke([start,at(Math.min(length,offset+.29))],.043,paint);
      }
      offset-=length;
    }
  }
  ctx.restore();
}
