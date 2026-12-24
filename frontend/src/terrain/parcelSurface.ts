import * as T from 'three';
import { bankHeight, pondLevel, shoreDistance, waterfront } from './waterfront';
import { plantField } from './crops';
import { farmland, type Plot } from './farmland';
import { landscape, texWidth, texDepth, texNear } from './valley';

import type { TownPlan } from './town';
import { construction } from './construction';

// Cut a single recess for the pond in the meadow and parcel surface.
function makePondBasin(plots:Plot[],plan:TownPlan){
  const wp=plots.find(p=>p.use==='waterfront');
  if(!wp)return {waterY:-Infinity,carve:undefined};
  const [p0,p1,p2,p3]=wp.field;
  const sample=(u:number,v:number)=>{
    const at=(k:number)=>T.MathUtils.lerp(
      T.MathUtils.lerp(p0[k],p1[k],u),
      T.MathUtils.lerp(p3[k],p2[k],u),v);
    return plan.point(at(0),at(1));
  };
  const waterY=pondLevel(sample);
  const minX=Math.min(p0[0],p1[0],p2[0],p3[0])-1;
  const maxX=Math.max(p0[0],p1[0],p2[0],p3[0])+1;
  const minD=Math.min(p0[1],p1[1],p2[1],p3[1])-1;
  const maxD=Math.max(p0[1],p1[1],p2[1],p3[1])+1;
  const carve=(x:number,d:number,y:number)=>{
    if(x<minX || x>maxX || d<minD || d>maxD)return y;
    let u=.5,v=.5;
    for(let k=0;k<3;k++){
      const ax=T.MathUtils.lerp(T.MathUtils.lerp(p0[0],p1[0],u),T.MathUtils.lerp(p3[0],p2[0],u),v);
      const ad=T.MathUtils.lerp(T.MathUtils.lerp(p0[1],p1[1],u),T.MathUtils.lerp(p3[1],p2[1],u),v);
      const dux=T.MathUtils.lerp(p1[0]-p0[0],p2[0]-p3[0],v);
      const dud=T.MathUtils.lerp(p1[1]-p0[1],p2[1]-p3[1],v);
      const dvx=T.MathUtils.lerp(p3[0]-p0[0],p2[0]-p1[0],u);
      const dvd=T.MathUtils.lerp(p3[1]-p0[1],p2[1]-p1[1],u);
      const det=dux*dvd-dud*dvx;
      if(Math.abs(det)<1e-6)break;
      const ex=x-ax, ed=d-ad;
      u+=(ex*dvd-ed*dvx)/det;
      v+=(dux*ed-dud*ex)/det;
    }
    if(u<0 || u>1 || v<0 || v>1)return y;
    const edge=shoreDistance(u,v);
    // Under the water, lower the coarser base mesh. Keep the original grade
    // along the perimeter where the bank meets the adjoining fields.
    const cut=(1-T.MathUtils.smoothstep(edge,.05,.28))*T.MathUtils.smoothstep(Math.min(u,1-u,v,1-v),0,.1);
    return Math.min(y,bankHeight(u,v,y,waterY,edge)-cut*.34);
  };
  return {waterY,carve};
}

// The walls stretch from the undisturbed ground to the lifted field. Their
// lower edges stay buried even on the steep slopes beside the road.
function earth(nodes:T.Vector3[],rim:number) {
  const vertices:number[]=[], index:number[]=[], colors:number[]=[];
  const lifts:number[]=[];
  const layers=[0,.09,.29,.46,.81,1];
  const soil=[0x5c6321,0x3e301e,0x553625,0x805431,0x62402a];
  for(let i=0;i<nodes.length-1;i++) {
    const a=nodes[i], b=nodes[i+1];
    const shade=.78+.2*Math.cos(Math.atan2(b.z-a.z,b.x-a.x));
    for(let layer=0;layer<soil.length;layer++) {
      const color=new T.Color(soil[layer]).multiplyScalar(shade);
      const start=lifts.length;
      for(const p of [a,b]) {
        for(const f of [layers[layer],layers[layer+1]]) {
          const depth=f+(.064*Math.sin(p.x*1.8+p.z+8*f)+.024*Math.cos(3*p.z+p.x))*Math.sin(Math.PI*f);
          vertices.push(p.x,p.y-rim-depth*.48,p.z);
          colors.push(color.r,color.g,color.b);
          lifts.push(1-depth);
        }
      }
      index.push(start,start+1,start+2,start+2,start+1,start+3);
    }
  }
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute(vertices,3));
  geometry.setAttribute('color',new T.Float32BufferAttribute(colors,3));
  geometry.setIndex(index);
  const sides=new T.Mesh(geometry,new T.MeshBasicMaterial({vertexColors:true,side:T.DoubleSide}));
  sides.material.onBeforeCompile=shader=>{
    shader.vertexShader='varying vec3 soilCoord;\n'+shader.vertexShader.replace('#include <begin_vertex>',
      '#include <begin_vertex>\nsoilCoord=position;');
    shader.fragmentShader='varying vec3 soilCoord;\n'+shader.fragmentShader.replace('#include <color_fragment>',`
      #include <color_fragment>
      vec3 q=fract(floor(soilCoord*vec3(23.,42.,23.))*.1031);
      q+=dot(q,q.zyx+33.33);
      float grain=fract((q.x+q.y)*q.z);
      diffuseColor.rgb*=.61+.77*grain;
    `);
  };
  sides.frustumCulled=false;
  return {sides,raise(height:number) {
    sides.visible=height>.025;
    if (!sides.visible) return;
    const pos=geometry.attributes.position;
    for(let i=0;i<lifts.length;i++) pos.setY(i,vertices[i*3+1]+height*lifts[i]);
    pos.needsUpdate=true;
  }};
}

function survey(
  world:T.Group,
  {field:plot,use:crop}:Plot,
  material:T.MeshLambertMaterial,
  plan:TownPlan,
  pondWaterY:number,
) {
  const steps=24, nodes:T.Vector3[]=[];
  // At phone scale even a small vertical offset leaves a visible strip of
  // field outside its outline. Keep the soil, rim and crop on the same grade.
  const grain=(plan.compact || plan.phone) && crop==='wheat';
  const pond=crop==='waterfront';
  const lift=grain || pond ? .022 : .09;
  const rim=grain ? .012 : pond ? .035 : plan.compact && crop==='housing' ? .025 : .14;
  for(let i=0;i<4;i++) {
    const [x,d]=plot[i], [endX,endD]=plot[(i+1)%4];
    for(let k=0;k<steps;k++) {
      const t=k/steps;
      nodes.push(plan.point(x+(endX-x)*t,d+(endD-d)*t,lift+rim));
    }
  }
  nodes.push(nodes[0]);
  const wall=earth(nodes,rim);
  const top=new T.Group();
  world.add(top,wall.sides);
  const resolution=pond ? 64 : steps;
  const panel=new T.PlaneGeometry(1,1,resolution,resolution);
  const surface=panel.attributes.position;
  const sample=(u:number,v:number)=>{
    const at=(k:number)=>T.MathUtils.lerp(
      T.MathUtils.lerp(plot[0][k],plot[1][k],u),
      T.MathUtils.lerp(plot[3][k],plot[2][k],u),v);
    return plan.point(at(0),at(1),lift);
  };
  const shade=new T.BufferAttribute(new Float32Array(surface.count*3),3);
  for(let i=0;i<surface.count;i++) {
    const u=surface.getX(i)+.5, v=surface.getY(i)+.5;
    const p=sample(u,v);
    const edge=pond ? shoreDistance(u,v) : 0;
    if(pond) p.y=bankHeight(u,v,p.y,pondWaterY,edge);
    // Ground the rows of trees with soft shadows falling down-slope.
    const radius=((u*5)%1-.62)**2+((v*6)%1-.37)**2;
    const light=crop==='orchard' ? 1-.65*Math.exp(-10*radius)
      : pond ? .57+.43*T.MathUtils.smoothstep(edge,0,.068) : 1;
    shade.setXYZ(i,light,light,light);
    surface.setXYZ(i,p.x,p.y,p.z);
    panel.attributes.uv.setXY(i,.5+p.x/texWidth,(-p.z-texNear)/texDepth);
  }
  panel.setAttribute('color',shade);
  panel.computeVertexNormals();
  const lid=new T.Mesh(panel,material);
  lid.receiveShadow=pond;
  const overlay=(color:number)=>new T.MeshBasicMaterial({
    color,transparent:true,depthWrite:false,fog:false
  });
  const shadow=new T.Mesh(panel,overlay(0x302210));
  world.add(shadow);
  const thickness=-nodes[0].z*.00126;
  const curve=new T.CatmullRomCurve3(nodes,false,'catmullrom',.4);
  const outline=new T.Mesh(new T.TubeGeometry(curve,steps*4,thickness,5),overlay(plan.night ? 0xfff3c8 : 0xffffff));
  const glow=new T.Mesh(new T.TubeGeometry(curve,steps*4,thickness*3.2,5),overlay(plan.night ? 0x7bc2ff : 0xffefac));
  const beacon=new T.Mesh(new T.SphereGeometry(thickness*2.6,10,8),overlay(0xffffff));
  const corners=new T.InstancedMesh(new T.SphereGeometry(thickness*2.6,10,8),overlay(plan.night ? 0xfff3c8 : 0xffffff),4);
  for(let k=0;k<4;k++) corners.setMatrixAt(k,new T.Matrix4().makeTranslation(nodes[k*steps]));
  top.add(lid,outline,glow,beacon,corners);
  const center=sample(.5,.5);
  const anchor=pond ? sample(.5,.62).setY(pondWaterY+.2)
    : crop==='housing' ? center.clone().setY(center.y+(plan.right-plan.left)*plan.scale/7.8*2.1)
    : center.clone().setY(center.y+.35);
  const footprint=nodes.filter((_,i)=>i%6===0 && i<steps*4);
  // Leave a strip at the far edge for the taller ears when the field rises.
  const planted=grain ? (u:number,v:number)=>sample(.025+u*.95,.016+v*(plan.phone ? .81 : .89)) : sample;
  const content=pond ? waterfront(top,sample,pondWaterY,plan.night) : {
    animate:crop==='housing' ? construction(top,plan) : plantField(top,crop,planted,plan.night,plan.quality.wheatCols,plan.quality.wheatRows),
    disturb:undefined,
  };
  let level=0, growth=0;
  return {
    footprint, anchor, top, disturb:content.disturb,
    animate(time:number,phase:number,active:boolean,blend:number,step:number) {
      const target=active ? 1 : 0;
      level=Math.abs(target-level)<.001 ? target : level+(target-level)*blend;
      growth=T.MathUtils.clamp(growth+(active ? step*1.25 : -step*2.8),0,1);
      content.animate(growth,time);
      const height=(crop==='housing' ? 1.16*plan.scale : -center.z*.036)*level;
      top.position.y=height;
      // Keep the pond's carved bank lid visible at rest so the shoreline stays sharp.
      lid.visible=pond || height>.025;
      wall.raise(height);
      shadow.position.set(height*.21,pond ? level*.06 : 0,height*.11);
      shadow.material.opacity=level*.36;
      shadow.visible=height>.025;
      const pulse=.5+.5*Math.sin(phase*Math.PI*2);
      outline.material.opacity=.61+Math.max(pulse,level)*.39;
      glow.material.opacity=.045+.06*pulse+.22*level;
      corners.material.opacity=.72+.28*pulse;
      beacon.material.opacity=(1-level)*pulse;
      curve.getPointAt(phase,beacon.position);
    }
  };
}

export function parcelSurface(world:T.Group,plan:TownPlan,plots:Plot[]) {
  const time={value:0};
  const {waterY,carve}=makePondBasin(plots,plan);
  const {map,traffic,dispose}=farmland(world,plan,plots);
  const meadow=landscape(map,time,plan,plan.night,plan.quality.terrainRows,plan.quality.terrainCols,plan.world(0,0)[0],plan.compact,carve);
  meadow.receiveShadow=true;
  const parcels=plots.map(plot=>survey(world,plot,meadow.material,plan,waterY));
  world.add(meadow);
  return {
    parcels,time,
    animate(t:number,selected:number,dt:number,still:boolean) {
      time.value=t;
      traffic(t);
      const blend=still ? 1 : 1-Math.exp(-dt*9);
      parcels.forEach((parcel,i)=>{
        parcel.animate(t,(t/7+i*.37)%1,i===selected,blend,still ? 1 : dt);
      });
    },
    dispose(){map.dispose();dispose();}
  };
}
