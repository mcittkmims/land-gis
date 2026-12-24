import * as T from 'three';
import { terminus } from './terminus';
import { terrain } from './valley';
import { botanica } from './botanica';
import { fleet } from './vehicles';
import { axis, lane, pave, roadNetwork } from './roads';
import { structures } from './structures';
import { getQualityProfile, type QualityProfile } from '../perf';
import type { Field } from './fields';

type XY=[number,number];
type Box=ReturnType<typeof structures>['box'];

// Keep the optical axis near the center of the road. u runs across the
// boulevard, v runs into the city, with v=0 at the tall ends of the gates.
export function townPlan(compact:boolean,phone:boolean,night=false,quality:QualityProfile=getQualityProfile(phone)) {
  const closePhone=compact && phone;
  const scale=closePhone ? .78 : compact ? .404 : 1;
  const depth=closePhone ? 65 : compact ? 64 : 76;
  const angle=closePhone ? .06 : compact ? .058 : .177;
  const c=Math.cos(angle),s=Math.sin(angle);
  const origin=depth*Math.tan(closePhone ? .044 : compact ? .084 : .25);
  const world=(u:number,v:number):XY=>[origin+scale*(u*c+v*s),depth+scale*(v*c-u*s)];
  const local=(x:number,d:number):XY=>[((x-origin)*c-(d-depth)*s)/scale,((x-origin)*s+(d-depth)*c)/scale];
  const front=-17.8, rear=compact ? -9.65 : -10.4;
  const right=-6.55;
  const left=right-(closePhone ? 8.2 : compact ? 9.1 : 7.68);
  const lot:Field=[world(left,front),world(right,front),world(right,rear),world(left,rear)];
  const roads=roadNetwork(left,front,rear);
  const contains=(x:number,d:number)=>{
    const [u,v]=local(x,d);
    return v>=-16 || u>=-3.6 || (v>=-24 && u> -17) || roads.close(u,v,.47);
  };
  return {...terrain(local,scale),night,phone,quality,roads,compact,scale,angle,world,local,front,rear,left,right,lot,contains};
}
export type TownPlan=ReturnType<typeof townPlan>;

// Single additive decal batch for night pools of light on asphalt & forecourts.
function lightPools(parent:T.Group,ground:(u:number,v:number)=>number){
  const transforms:number[]=[],colors:number[]=[];
  const obj=new T.Object3D(),tint=new T.Color();
  function add(u:number,v:number,rx:number,rz:number,color:number){
    const y=ground(u,v)+.032;
    const dx=ground(u+.3,v)-ground(u-.3,v);
    const dv=ground(u,v+.3)-ground(u,v-.3);
    obj.position.set(u,y,-v);
    obj.rotation.set(Math.atan2(dv,.6),0,-Math.atan2(dx,.6),'YXZ');
    obj.scale.set(rx,1,rz);
    obj.updateMatrix();
    const e=obj.matrix.elements;
    for(let i=0;i<16;i++)transforms.push(e[i]);
    tint.set(color);
    colors.push(tint.r,tint.g,tint.b);
  }
  function finish(){
    if(!transforms.length)return ()=>undefined;
    const canvas=document.createElement('canvas');
    canvas.width=canvas.height=64;
    const ctx=canvas.getContext('2d')!;
    const g=ctx.createRadialGradient(32,32,0,32,32,32);
    g.addColorStop(0,'rgba(255,255,255,.78)');
    g.addColorStop(.38,'rgba(255,255,255,.34)');
    g.addColorStop(.72,'rgba(255,255,255,.09)');
    g.addColorStop(1,'rgba(255,255,255,0)');
    ctx.fillStyle=g;
    ctx.fillRect(0,0,64,64);
    const map=new T.CanvasTexture(canvas);
    map.colorSpace=T.SRGBColorSpace;
    const mat=new T.MeshBasicMaterial({
      map,transparent:true,depthWrite:false,blending:T.AdditiveBlending,fog:true,
    });
    // Fade additive light pools to zero (not fogColor) with distance so they
    // dissolve invisibly into the mist instead of adding blue haze.
    mat.onBeforeCompile=shader=>{
      shader.fragmentShader=shader.fragmentShader.replace(
        '#include <fog_fragment>',
        `#ifdef USE_FOG
          float fogFactor=smoothstep(fogNear,fogFar,vFogDepth);
          gl_FragColor.rgb*=1.-fogFactor;
        #endif`,
      );
    };
    const mesh=new T.InstancedMesh(new T.PlaneGeometry(1,1).rotateX(-Math.PI/2),mat,transforms.length/16);
    mesh.instanceMatrix.array.set(transforms);
    mesh.instanceColor=new T.InstancedBufferAttribute(new Float32Array(colors),3);
    mesh.renderOrder=2;
    parent.add(mesh);
    return ()=>map.dispose();
  }
  return {add,finish};
}

// Follow the same grade and lane edge as the traffic. A rail segment
// spans two posts, with breaks for the side streets and the site access.
function roadside(plan:TownPlan,box:Box,glow:Box,pool:(u:number,v:number,rx:number,rz:number,c:number)=>void,
  ground:(u:number,v:number)=>number,near:number){
  const poleGreen=0x2d4e43, steel=0x44505a, wire=0x6e7780;
  const night=plan.night;
  const emit=night ? glow : box;
  for(const side of [-1,1]){
    const edge=(v:number)=>axis(v)+side*1.73;
    const step=.64;
    for(let v=near;v< -29;v+=step){
      const a=edge(v),b=edge(v+step);
      if(plan.roads.close(a,v,.34,true)||plan.roads.close(b,v+step,.34,true))continue;
      const y=ground(a,v),rise=ground(b,v+step)-y;
      const length=Math.hypot(step,b-a);
      box(a,y+.036,-v,.035,.14,.051,0x66707a);
      box((a+b)/2,y+.109+rise/2,-v-step/2,Math.hypot(length,rise)+.012,.056,.046,
        0xd3d4ca,Math.atan2(step,b-a),Math.atan2(rise,length));
    }
    // Low pedestrian corner guardrails flanking the signalized crosswalks.
    for(const v of side>0?[-28.9,-27.4,30.6,32.2]:[-25.6,-24.0,35.0,36.6]){
      const u=edge(v)+side*.12,y=ground(u,v);
      box(u,y+.095,-v,.032,.19,.46,0x5a342c);
      box(u,y+.18,-v,.04,.025,.48,0x703e34);
    }
    // The two stop lines are staggered by the angle of the cross street.
    // Tall green masts support overhead signal spans and blue crossing signs.
    for(const v of side>0?[-28.45,31.12]:[-24.48,36.15]){
      const x=edge(v),y=ground(x,v);
      const mid=axis(v),midY=ground(mid,v);
      box(x,y+.45,-v,.058,.96,.058,poleGreen);
      box(mid,midY+.45,-v,.058,.96,.058,poleGreen);
      // Overhead signal gantry beam spanning across the carriageway.
      const spanW=Math.abs(x-mid);
      const beamY=Math.max(y,midY)+.86;
      box((x+mid)/2,beamY,-v,spanW+.08,.044,.044,steel);
      // Suspended vertical 3-aspect traffic lights over the lanes + curb post.
      for(const u of [x,lane(side,0,v),lane(side,-1,v)]){
        const h=u===x ? y+.44 : beamY-.17;
        box(u,h,-v,.118,.285,.094,0x222e34);
        for(let j=-1;j<=1;j++)
          (j===-1 ? emit : box)(u,h+.084*j,-v+side*.052,.062,.058,.018,j===-1?(night?0x42ffa6:0x38df90):0x0e1c21);
      }
      // Blue rectangular pedestrian-crossing / direction sign on the gantry.
      box(lane(side,1,v),beamY+.11,-v,.24,.18,.024,0x1a5fa8);
      emit(lane(side,1,v),beamY+.11,-v+side*.016,.13,.11,.012,0xf4f5f0);
      if(night)pool(lane(side,0,v),v,3.1,3.1,0x9e712e);
    }
  }
  // Grădina Botanică dark vertical-picket perimeter fence along the East approach.
  for(let v=Math.max(near,-49);v<-29.4;v+=.78){
    const u=axis(v)+2.42;
    if(plan.roads.close(u,v,.36))continue;
    const y=ground(u,v);
    box(u,y+.12,-v,.028,.26,.028,0x273138);
    box(u,y+.18,-v-.39,.018,.022,.78,0x2f3a42);
    box(u,y+.07,-v-.39,.018,.022,.78,0x2f3a42);
  }
  // Glazed trolleybus/bus waiting shelters & blue stop flags along Dacia Blvd.
  const stops:[number,number][]=[[1,-20.9],[-1,-32.5],[1,13.6],[-1,14.4]];
  for(const [side,v] of stops){
    const u=axis(v)+side*2.18,y=ground(u,v);
    box(u+side*.16,y+.21,-v,.038,.34,1.34,0x67858d);
    for(const dz of [-.62,0,.62])box(u+side*.15,y+.22,-v+dz,.036,.40,.042,steel);
    box(u,y+.43,-v,.44,.058,1.52,0x2c4e65);
    if(night){
      glow(u,y+.39,-v,.22,.028,1.15,0xffe8b0);
      pool(u,v,2.1,2.4,0x8c6d35);
    }
    box(u+side*.02,y+.135,-v,.14,.046,1.05,0x8f623d);
    box(u-side*.06,y+.28,-v-side*.92,.034,.56,.034,steel);
    box(u-side*.06,y+.54,-v-side*.92,.036,.22,.17,0x1a5fa8);
    emit(u-side*.08,y+.54,-v-side*.92,.018,.12,.10,0xffffff);
  }
  // Continuous twin overhead trolleybus catenary wires along BOTH carriageways
  // of Dacia Blvd (approach -> Porțile Orașului -> Botanica), with transverse
  // cross-spans on every second pole to keep the avenue clean and alias-free.
  const wireStart=near+Math.max(0,Math.ceil((-76-near)/3.95))*3.95,wireEnd=116;
  for(let v=wireStart,step=0;v<wireEnd;v+=3.95,step++){
    const v2=Math.min(wireEnd,v+3.95),mid=(v+v2)/2,span=v2-v;
    for(const side of [-1,1]){
      const u1=lane(side,1,v),u2=lane(side,1,v2);
      const y1=ground(u1,v)+.745,y2=ground(u2,v2)+.745;
      const dx=u2-u1,dy=y2-y1,horiz=Math.hypot(span,dx);
      const yaw=Math.atan2(span,dx),roll=Math.atan2(dy,horiz);
      for(const off of [-.063,.063]){
        box((u1+u2)/2+off,(y1+y2)/2,-mid,Math.hypot(horiz,dy)+.02,.011,.012,wire,yaw,roll);
      }
      // Outer green support pole and transverse cross-span wire to median mast.
      const outU=axis(v)+side*2.02,medU=axis(v);
      if(step%2===0 && !plan.roads.close(outU,v,.32,true) && !plan.roads.close(medU,v,.5,true)){
        const oy=ground(outU,v),my=ground(medU,v),spanY=Math.max(oy,my)+.81;
        box(outU,oy+.44,-v,.040,.90,.040,poleGreen);
        box((outU+medU)/2,spanY,-v,Math.abs(outU-medU),.010,.010,wire);
      }
    }
  }
  // Low clipped green shrub beds along the central boulevard median, plus a
  // green-pole V-frame signboard pylon ahead of the gates and Scuarul Dacia details.
  const inBreak=(v:number)=>(v>-29.5 && v<-24.0)||(v>-16.8 && v<-13.0)||(v>30.4 && v<36.8);
  for(let v=Math.max(near,-52);v<114;v+=1.65){
    if(inBreak(v) || (v>-35 && v<-29))continue;
    const u=axis(v),y=ground(u,v);
    if(v<0){
      box(u,y+.075,-v,.24,.15,.95,v%3.3===0?0x466227:0x54702e);
    }else{
      // After Porțile Orașului, twin clipped hedge borders flank the central walkway.
      for(const s of [-1,1])box(u+s*.17,y+.07,-v,.11,.14,1.12,0x496628);
    }
  }
  // Iconic V-frame median signboard pylon ahead of Porțile Orașului (u=axis, v=-19.5).
  {
    const pv=-19.5,pu=axis(pv),py=ground(pu,pv);
    box(pu,py+.36,-pv,.055,.72,.055,poleGreen);
    box(pu-.04,py+.78,-pv,.56,.34,.065,0x273640,.16);
    emit(pu-.04,py+.78,-pv+.038,.50,.28,.02,night ? 0xffecc8 : 0xefe8d6,.16);
    emit(pu-.04,py+.78,-pv-.038,.50,.28,.02,night ? 0xd2e8ff : 0xd8e4ec,.16);
  }
  // Scuarul Dacia (West forecourt): low white concrete retaining wall parallel
  // to the West gate wing, park benches, slim lamps, and the 1987 stone monument.
  for(let i=0;i<6;i++){
    const u=-14.3+i*.95,v=-7.2+i*.95,y=ground(u,v);
    box(u,y+.09,-v,1.38,.19,.14,0xe8e4d8,Math.PI/4);
  }
  {
    const mu=-5.25,mv=-5.6,my=ground(mu,mv);
    box(mu,my+.05,-mv,.76,.08,.56,0xcbc7ba);
    box(mu-.12,my+.23,-mv,.32,.34,.14,0x8f928e,.15);
    box(mu+.10,my+.16,-mv,.28,.20,.14,0x8f928e,.15);
    box(mu-.12,my+.24,-mv+.076,.22,.16,.02,0x6e2e24,.15);
    if(night)pool(mu,mv,2.2,2.2,0x6d5228);
  }
  for(const [bu,bv] of [[-4.35,-7.6],[-4.35,-3.6]] as const){
    const by=ground(bu,bv);
    box(bu,by+.09,-bv,.14,.09,.44,0x8d603b);
    box(bu-.42,by+.28,-bv,.032,.56,.032,0x37434b);
    emit(bu-.42,by+.57,-bv,.09,.08,.09,night ? 0xffe09c : 0xfff2cf);
    if(night)pool(bu-.42,bv,2.0,2.0,0x7d5d28);
  }
  // Modern gas station canopy in the paved forecourt in front of the
  // existing 1-story East Dacia service building (u=4.6..6.3, v=13.4..16.4).
  {
    const gu=3.55,gv=14.9,gy=ground(gu,gv);
    // Light roof deck on top so it reads realistically from above, with blue
    // fascia sides and a thin orange rim accent beneath.
    box(gu,gy+.65,-gv,1.38,.045,2.24,0xdadcd8);
    box(gu,gy+.57,-gv,1.44,.13,2.30,0x1b5ca4);
    emit(gu,gy+.49,-gv,1.46,.032,2.32,night ? 0xff8d2e : 0xe27a24);
    if(night){
      glow(gu,gy+.47,-gv,1.24,.025,2.04,0xeef6ff);
      pool(gu,gv,3.6,4.2,0x8fb8dc);
    }
    for(const du of [-.42,.42])for(const dv of [-.72,.72])
      box(gu+du,gy+.26,-gv+dv,.095,.52,.095,0xd4d7d8);
    for(const dv of [-.52,.52]){
      box(gu,gy+.04,-gv+dv,.46,.07,.32,0xc8c5b8);
      emit(gu,gy+.15,-gv+dv,.24,.22,.14,night ? 0xe5f0fa : 0xededeb);
    }
  }
  // Warm storefront spill along the East showroom strip, Porțile Orașului
  // forecourts and the Grădina Botanică trolleybus turning platform.
  if(night){
    for(const v of [-12,-8.5,-5])pool(4.6,v,3.8,3.8,0xa67e3f);
    for(const side of [-1,1])pool(side*7.8,-1.2,4.8,3.8,0x946b32);
    pool(7.4,-35.6,3.6,3.8,0x9c7c42);
  }
}

export function buildTown(parent:T.Group,ctx:CanvasRenderingContext2D,plan:TownPlan,
  tree:(x:number,d:number,r:number,tall?:boolean)=>void) {
  const {world,scale:s,compact,front,rear,left,right}=plan;
  const city=new T.Group();
  const [cx,cd]=world(0,0);
  city.position.set(cx,0,-cd);
  city.rotation.y=-plan.angle;
  city.scale.setScalar(s);
  parent.add(city);
  const ground=(u:number,v:number)=>plan.elevation(...world(u,v))/s;
  const plant=(u:number,v:number,r:number,tall=false)=>{
    // Keep the sightline to the crane, Scuarul Dacia monument/path, transit
    // shelters and the base of each gate clear.
    if(u>left-1 && u<right+1 && v>front-1 && v<rear+1)return;
    if(u>-6.6 && u<-2.4 && v>-8.4 && v<-2.6)return;
    if((u>1.8 && u<4.2 && v>-22.6 && v<-19.2) || (u<-1.8 && u>-4.2 && v>-34.0 && v<-30.8))return;
    if(u>2.1 && u<5.2 && v>12.2 && v<18.4)return;
    if(u>left-1 && u<right+1.75 && v<front && v>front-8){
      r=Math.min(r,.31);tall=false;
    }
    if(u>1.5 && u<14.8 && v< -28 && v> -53){
      if(v> -43 && (v< -34 || u>8))return;
      r=Math.min(r,v< -43?.29:.36);tall=false;
    }
    if(Math.abs(u)<18 && v<0 && v>-24){r=Math.min(r,.74);tall=false;}
    if(!plan.roads.close(u,v,r+.13))tree(...world(u,v),r*s,tall);
  };
  const town=structures(city);
  const lights=structures(city,false,true);
  const pools=lightPools(city,ground);
  const {box}=town;
  const glow=plan.night ? lights.box : box;
  const vehicles=fleet(city,ground,box,plan.night);
  const path=(points:XY[])=>{
    ctx.beginPath();
    points.forEach(([a,b])=>ctx.lineTo(a,b));
  };
  const fill=(u:number,v:number,w:number,h:number,color:string)=>{
    path([world(u,v),world(u+w,v),world(u+w,v+h),world(u,v+h)]);
    ctx.fillStyle=color;
    ctx.fill();
  };
  const near=compact ? (plan.phone ? -82 : -123) : -65;
  let seed=247;
  const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  ctx.save();
  fill(-152,-16,275,198,'#697647');
  fill(-3.48,near,90,-near,'#657537');
  fill(-18,-24,25,10,'#777e44');
  botanica(city,ground,box,plant,glow,plan.night,plan.quality.treeDensity);
  for(const side of [-1,1]){
    for(let v=near;v<114;v+=1.18+rand()*.64){
      const park=v< -6;
      const u=axis(v)+side*(park?2.82:3.45);
      if(side===-1 && v<rear+1 && v>front-2)continue;
      plant(u,v,.38+rand()*.28,rand()<.036);
    }
  }
  // Light-grey interlocking paver forecourt under the East showroom strip
  // and asphalt forecourt under the East Dacia gas station canopy.
  fill(3.45,-14.4,3.8,11.6,'#cbc6b7');
  fill(2.35,12.3,2.55,5.9,'#6f7375');
  // Keep the entrance and cross aisle free all the way to the far row.
  // The same slot boundaries place the paint and orient each parked car.
  const curb='#cec7b6',asphalt='#777977',stripe='#fffce5d0';
  fill(6.94,-12.86,5.76,6.39,curb);
  fill(7.06,-12.74,5.52,6.15,asphalt);
  fill(12.46,-10.51,.34,.62,asphalt);
  let occupancy=104;
  const chance=()=> (occupancy=occupancy*16807%2147483647)/2147483647;
  const rows=[7.56,9.3,10.11,11.86];
  rows.forEach((u,index)=>{
    const direction=index%2?1:-1;
    for(const [v,count] of [[-12.5,5],[-9.71,9]]){
      for(let i=0;i<=count;i++){
        const z=v+i*.32;
        fill(u-.317,z,.634,.031,stripe);
        if(i===count || chance()<.31)continue;
        const facing=chance()<.75?direction:-direction;
        vehicles.car(u,z+.169,facing*Math.PI/2,occupancy);
      }
    }
  });
  // Low kerbed islands separate the two centre rows. Their lamps sit
  // outside the manoeuvring and pedestrian space.
  for(const [v,length] of [[-12.58,1.8],[-9.75,3.02]]){
    fill(9.62,v,.17,length,curb);
    fill(9.65,v+.07,.11,length-.14,'#64724a');
    const mid=v+length*.5,y=ground(9.705,mid);
    box(9.705,y+.395,-mid,.035,.81,.035,0x434c52);
    glow(9.705,y+.803,-mid,.43,.047,.082,plan.night ? 0xffe2a0 : 0xd7d5c9);
    if(plan.night)pools.add(9.705,mid,2.8,2.8,0x6e552a);
  }
  // Parallel spaces along the narrow frontage follow the service lane.
  fill(3.68,-12.31,.63,3.04,asphalt);
  for(let i=0;i<4;i++){
    const v=-12.29+i*.74;
    fill(3.86,v,.38,.039,stripe);
    if(i!==1)vehicles.car(4.0,v+.37,Math.PI,i*7+1);
  }
  for(let i=0;i<410;i++){
    const u=-4-rand()*15,v=-3-rand()*20.4;
    if(v> -10 && u-v < -7)continue;
    if(Math.sin(u*.84+v*.39)+rand()>.39)plant(u,v,.32+rand()*.9,rand()<.055);
  }
  // The short service spur at the park ends under a canopy.
  for(let i=0;i<32;i++){
    plant(-29.4+rand()*3-1.5,-18.1+rand()*2.6-1.9,.63+rand()*.57);
  }
  // Curved pedestrian walkway through Scuarul Dacia on the West side.
  ctx.beginPath();
  for(const [u,v] of [[-3.4,-9.4],[-4.4,-7.5],[-4.8,-5.5],[-4.3,-3.2],[-3.4,-1.0]])ctx.lineTo(...world(u,v));
  ctx.lineWidth=.44*s;
  ctx.strokeStyle='#cfc9b8';
  ctx.lineCap='round';
  ctx.lineJoin='round';
  ctx.stroke();
  // Ornamental boulevard trees along the Botanica median promenade past the gates.
  for(let v=4.5;v<114;v+=3.95){
    if(v>29.5 && v<37.8)continue;
    const u=axis(v);
    if(!plan.roads.close(u,v,.45,true))tree(...world(u,v),(.29+rand()*.13)*s,false);
  }
  // The driveway is drawn with the street network, after the parking paving.
  fill(left,front,right-left,rear-front,'#a49377');
  fill(left+1.02,front+(rear-front)*.28,right-left-1.8,(rear-front)*.45,'#44382f9e');
  for(let i=0;i<5;i++){
    fill(left+.54+i*.073,front+.28,.04,rear-front-.54,'#715e424a');
  }
  for(let i=0;i<Math.round(1240*plan.quality.treeDensity);i++){
    const u=3.32+rand()*42,v=near+rand()*(-23-near);
    plant(u,v,.37+rand()*.78,rand()<.021);
  }
  pave(ctx,world,s,plan.roads);
  ctx.restore();
  roadside(plan,box,glow,pools.add,ground,near);
  terminus(plan.roads.terminal,ground,box,vehicles);
  for(let v=near;v<118;v+=3.95) {
    const median=axis(v);
    if(plan.roads.close(median,v,.5,true))continue;
    const y=ground(median,v);
    box(median,y+.66,-v,.052,1.34,.052,0x2d4e43);
    for(const side of [-1,1]){
      box(median+.144*side,y+1.43,-v,.46,.036,.046,0x3d5c52,0,side*.89);
      box(median+.433*side,y+1.61,-v,.338,.035,.04,0x3d5c52,0,.16*side);
      glow(median+.63*side,y+1.624,-v,.218,.072,.11,plan.night ? 0xffe6aa : 0xfff3d7);
      if(plan.night)pools.add(median+side*.95,v,3.7,4.5,0xb88435);
    }
  }
  const traffic=vehicles.start(near,compact ? (plan.phone ? 126 : 156) : 124);
  town.finish();
  lights.finish();
  const disposePools=pools.finish();
  return {traffic:traffic.animate, dispose(){traffic.dispose();disposePools();}};
}
