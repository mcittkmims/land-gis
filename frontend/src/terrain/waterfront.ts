import * as T from 'three';
import { canopy, foliage } from './vegetation';
import { structures } from './structures';

// The coves and two projecting banks share a single contour in parcel space.
const centerU=.50, centerV=.618;
const aspect=1.535;
function shoreRadius(a:number){
  const near=Math.max(0,-Math.sin(a));
  return .372-.09*near**3+.032*Math.sin(3*a+.65)+.017*Math.sin(5*a-1.8)+.009*Math.cos(8*a+.4);
}
export function shoreDistance(u:number,v:number){
  const x=u-centerU, y=(v-centerV)*aspect;
  return Math.hypot(x,y)-shoreRadius(Math.atan2(y,x));
}

// Set the surface below the lowest part of the shore. No point on
// the dry bank should have to move uphill to hold back the water.
export function pondLevel(sample:(u:number,v:number)=>T.Vector3){
  let outlet=Infinity;
  for(let i=0;i<128;i++){
    const a=i*Math.PI/64;
    const r=shoreRadius(a);
    const p=sample(centerU+r*Math.cos(a),centerV+r*Math.sin(a)/aspect);
    outlet=Math.min(outlet,p.y);
  }
  return outlet-.09;
}

export function bankHeight(u:number,v:number,y:number,waterY:number,edge=shoreDistance(u,v)){
  if(edge<0)return waterY-.35*T.MathUtils.smoothstep(-edge,0,.06);
  const verge=Math.min(u,1-u,v,1-v);
  const cut=(1-T.MathUtils.smoothstep(edge,0,.32))*T.MathUtils.smoothstep(verge,0,.16);
  return T.MathUtils.lerp(y,Math.min(y,waterY),cut);
}

export function waterfront(
  group:T.Group,
  sample:(u:number,v:number)=>T.Vector3,
  waterY:number,
  night=false,
){
  const w=sample(0,.5).distanceTo(sample(1,.5));
  const length=sample(.5,0).distanceTo(sample(.5,1));
  const size=Math.min(w,length);
  const groundSample=(u:number,v:number)=>{
    const p=sample(u,v);
    p.y=bankHeight(u,v,p.y,waterY);
    return p;
  };
  // Interpolate distance across the surface for the shade under the trees.
  const gridN=40;
  const wPos:number[]=[], depth:number[]=[], wIdx:number[]=[];
  for(let j=0;j<=gridN;j++){
    const v=j/gridN;
    for(let i=0;i<=gridN;i++){
      const u=i/gridN;
      const p=sample(u,v);
      wPos.push(p.x,waterY,p.z);
      depth.push(shoreDistance(u,v));
      if(i && j){
        const k=j*(gridN+1)+i;
        wIdx.push(k-gridN-2,k-gridN-1,k, k-gridN-2,k,k-1);
      }
    }
  }
  const wGeo=new T.BufferGeometry();
  wGeo.setAttribute('position',new T.Float32BufferAttribute(wPos,3));
  wGeo.setAttribute('shore',new T.Float32BufferAttribute(depth,1));
  wGeo.setIndex(wIdx);

  const rings=Array.from({length:4},()=>new T.Vector4(0,0,-10,0));
  const water=new T.ShaderMaterial({
    uniforms:{clock:{value:0},lift:{value:0},rings:{value:rings},radius:{value:size*.38}},
    vertexShader:`
      attribute float shore;
      varying vec2 vWorld;
      varying float dEdge;
      void main(){
        vWorld=position.xz;
        dEdge=shore;
        gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);
      }`,
    fragmentShader:`
      varying vec2 vWorld;
      varying float dEdge;
      uniform float clock,lift,radius;
      uniform vec4 rings[${rings.length}];
      float hash(vec2 q){
        vec3 n=fract(q.xyx*vec3(.11369,.13787,.1031));
        n+=dot(n,n.yzx+19.19);
        return fract((n.x+n.y)*n.z);
      }
      float noise(vec2 q){
        vec2 k=floor(q),f=fract(q);
        f=f*f*(3.-2.*f);
        return mix(mix(hash(k),hash(k+vec2(1,0)),f.x),
          mix(hash(k+vec2(0,1)),hash(k+vec2(1,1)),f.x),f.y);
      }
      void main(){
        if(dEdge>.008)discard;
        vec2 p=vWorld;
        float wake=noise(p*vec2(2.,4.)+clock*.25);
        float wave=noise(p*vec2(3.2,18.)+vec2(wake*2.,clock*.85+wake*3.));
        vec2 slope=vec2(0.);
        if(lift>0.) {
          for(int i=0;i<${rings.length};i++){
            vec4 hit=rings[i];
            float age=clock-hit.z;
            if(age<0. || age>2.1)continue;
            vec2 offset=(p-hit.xy)/radius;
            float d=length(offset);
            float behind=age*.93-d+.024*(wake-.5);
            float envelope=smoothstep(-.055,.015,behind)*(1.-smoothstep(.02,.46,behind));
            float strength=hit.w*envelope*(1.-smoothstep(.18,2.1,age));
            slope+=offset/max(d,.03)*cos(behind*38.+wave*.42)*strength;
          }
          slope*=smoothstep(0.,.16,lift)*(1.-smoothstep(-.045,0.,dEdge));
        }
        float shade=noise(p*vec2(1.43,.58)+wave*.43);
        float reflected=smoothstep(-.225,-.018,dEdge+.052*(shade-.5)+.028*(wave-.5));
        vec3 sky=${night ? 'vec3(.061,.135,.246)' : 'vec3(.082,.224,.287)'};
        vec3 deep=${night ? 'vec3(.012,.033,.062)' : 'vec3(.01,.064,.048)'};
        vec3 tint=mix(sky,deep,.22+.74*reflected+.18*(wake-.5));
        tint+=${night ? 'vec3(.22,.32,.58)' : 'vec3(.28,.29,.22)'}*smoothstep(.78,.995,wave)*(1.-reflected*.82);
        tint+=.027*(wave-.4)+${night ? 'vec3(.04,.095,.16)' : 'vec3(.019,.078,.086)'}*lift;
        float facing=dot(slope,vec2(.34,.94));
        tint*=1.+.60*clamp(facing,-1.,1.);
        tint+=${night ? 'vec3(.22,.38,.58)' : 'vec3(.22,.39,.44)'}*length(slope)*(.34+.84*wave);
        tint+=${night ? 'vec3(.84,.92,1.)' : 'vec3(.94,.93,.78)'}*smoothstep(.39,1.12,facing+.46*(wave-.5));
        tint*=1.-.26*smoothstep(-.022,0.,dEdge);
        gl_FragColor=vec4(tint,1.);
        #include <tonemapping_fragment>
        #include <colorspace_fragment>
      }`
  });
  group.add(new T.Mesh(wGeo,water));

  // Align the short jetty with a straight run from the east bank. The
  // planks span the width of the jetty, and each post meets its edge.
  const wood=structures(group,true);
  const start=sample(.95,.607), end=sample(.537,.581);
  const run=end.clone().sub(start).setY(0);
  const yaw=Math.atan2(run.x,run.z);
  const width=size*.084, spacing=run.length()/17;
  const deckY=waterY+.17;
  for(let i=0;i<17;i++){
    const p=start.clone().lerp(end,(i+.5)/17);
    wood.box(p.x,deckY,p.z,width,.074,spacing*.94,i%3===0?0x795130:0x96683e,yaw);
    if(i%5===1)for(const side of [-1,1]){
      const off=side*width*.49;
      wood.box(p.x+Math.cos(yaw)*off,deckY-.22,p.z-Math.sin(yaw)*off,
        .085,.72,.085,0x53371e,yaw);
    }
  }

  // Break the waterline with a few patches of rushes, leaving the jetty clear.
  let seed=103;
  const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  for(const bearing of [.22,1.25,2.18,2.98,3.89,5.72]){
    for(let i=0;i<34;i++){
      const a=bearing+(rand()-.5)*.36;
      const r=shoreRadius(a)-.024*rand();
      const p=sample(centerU+Math.cos(a)*r,centerV+Math.sin(a)*r/aspect);
      const h=size*(.01+rand()*.025);
      wood.box(p.x,waterY+h*.25,p.z,.022,h,.022,i%2?0x9c9345:0x5c6c30,a,rand()*.45-.225);
    }
  }
  wood.finish();

  const obj=new T.Object3D(), tint=new T.Color();
  function batch(geometry:T.BufferGeometry){
    const transforms:number[]=[], colors:number[]=[];
    function add(p:T.Vector3,sx:number,sy:number,sz:number,color:number,ang=0){
      obj.position.copy(p);
      obj.rotation.set(0,ang,0);
      obj.scale.set(sx,sy,sz);
      obj.updateMatrix();
      const e=obj.matrix.elements;
      for(let k=0;k<16;k++)transforms.push(e[k]);
      tint.set(color);
      colors.push(tint.r,tint.g,tint.b);
    }
    function finish(){
      if(!transforms.length)return;
      const mat=new T.MeshLambertMaterial({flatShading:false,vertexColors:!!geometry.attributes.color});
      if(geometry.attributes.color) foliage(mat,night);
      const mesh=new T.InstancedMesh(geometry,mat,transforms.length/16);
      mesh.instanceMatrix.array.set(transforms);
      mesh.instanceColor=new T.InstancedBufferAttribute(new Float32Array(colors),3);
      mesh.castShadow=mesh.receiveShadow=true;
      group.add(mesh);
    }
    return {add,finish};
  }
  const crown=batch(canopy(1)), tuft=batch(canopy(0)), spire=batch(canopy(2));
  const trunks=batch(new T.CylinderGeometry(.65,1,1,6));
  const palette=[0x3a5021,0x68722b,0x344321,0x88903b,0x5a7025,0x45532b,0x728332];
  // Groups of broadleaf trees and poplars wrap behind the open water.
  const treeSpecs:[number,number,number,boolean][]=[
    [.09,.205,.070,false],[.19,.25,.054,false],[.085,.35,.089,true],[.082,.51,.090,false],
    [.095,.67,.084,false],[.15,.80,.089,true],[.22,.86,.091,false],[.31,.90,.077,false],
    [.26,.86,.069,false],[.59,.89,.083,false],[.38,.93,.072,true],[.47,.92,.081,false],[.56,.92,.102,false],[.69,.86,.078,true],
    [.74,.84,.082,false],[.86,.76,.083,false],[.93,.71,.082,true],[.94,.47,.058,false],
    [.92,.41,.085,false],[.88,.23,.070,true],[.86,.14,.066,false],
  ];
  for(let idx=0;idx<treeSpecs.length;idx++){
    const [tu,tv,rs,tall]=treeSpecs[idx];
    const p=groundSample(tu+(rand()-.5)*.02,tv+(rand()-.5)*.02);
    const r=size*(rs+(rand()-.5)*.008);
    const h=r*(tall?2.5:.92+rand()*.34);
    const tone=tall?(rand()<.55?0x374526:0x4a562e):palette[Math.floor(rand()*palette.length)];
    trunks.add(new T.Vector3(p.x,p.y+h*.40,p.z),r*.13,h*1.15,r*.13,0x65402a,idx);
    const y=p.y+1.14*h;
    if(tall){
      spire.add(new T.Vector3(p.x,y,p.z),r*.90,h,r*.84,tone,idx);
      for(let k=0;k<8;k++){
        const a=k*2.4+idx, q=r*(.52-k*.033);
        crown.add(new T.Vector3(p.x+Math.cos(a)*q,y-h*.54+k*h*.165,p.z+Math.sin(a)*q),
          q*.95,q*1.75,q,tone,a);
      }
    }else{
      crown.add(new T.Vector3(p.x,y,p.z),r*.95,h*.84,r*.98,tone,idx);
      const lobes=r>size*.058?5:3;
      for(let k=0;k<lobes;k++){
        const a=2.4*k+idx, rad=r*(.44+.22*rand());
        tuft.add(new T.Vector3(p.x+r*.66*Math.cos(a),y+h*(rand()*.82-.28),p.z+r*.60*Math.sin(a)),
          rad,rad*1.10,rad,tone,a);
      }
      crown.add(new T.Vector3(p.x+.06*r,y+.54*h,p.z),.72*r,.52*h,.66*r,tone,idx);
    }
  }
  for(const b of [crown,tuft,spire,trunks])b.finish();

  const center=sample(centerU,centerV).setY(waterY);
  const spotsRipple=[sample(.58,.54),sample(.38,.63),sample(.64,.68)];
  const point=new T.Vector3();
  const plane=new T.Plane(new T.Vector3(0,1,0),-waterY);
  let last=0,spot=0;
  function emit(p:T.Vector3,strength:number){
    last=(last+1)%rings.length;
    rings[last].set(p.x,p.z,water.uniforms.clock.value,strength);
  }
  return {
    disturb(ray:T.Ray | undefined,entering:boolean){
      const previous=rings[last],time=water.uniforms.clock.value;
      if(!entering && time-previous.z<.19)return;
      plane.constant=-(waterY+group.position.y);
      if(!ray?.intersectPlane(plane,point))point.copy(center);
      const distance=Math.hypot((point.x-center.x)/w,(point.z-center.z)*aspect/length);
      if(distance>.235)point.lerp(center,1-.235/distance);
      if(!entering && Math.hypot(point.x-previous.x,point.z-previous.y)<size*.085)return;
      emit(point,entering?1.25:.82);
    },
    animate(amount:number,time:number){
      water.uniforms.clock.value=time;
      water.uniforms.lift.value=amount;
      if(amount===1 && time>0 && time-rings[last].z>1.34){
        emit(spotsRipple[spot],.88);
        spot=(spot+1)%spotsRipple.length;
      }
    }
  };
}
