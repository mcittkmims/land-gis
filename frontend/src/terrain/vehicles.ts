import * as T from 'three';
import { axis, lane } from './roads';
import type { structures } from './structures';

type Point=[number,number,number];
type Model='saloon'|'hatch'|'estate'|'bus'|'trolley'|'lineTrolley';
type Box=ReturnType<typeof structures>['box'];
type Ground=(u:number,v:number)=>number;
const body=-1, tyre=0x171d25, trim=0x252f39, glass=0x30485b;
const white=0xf3f3e9, blue=0x1362a3, light=0xfff5cf, red=0xe52214;

// Build each body once, with its nose along -Z. Horizontal sections describe
// the waist, glazing and roof. Only the painted panels take the instance tint.
function coachwork(){
  const positions:number[]=[],colors:number[]=[],paint:number[]=[],glow:number[]=[];
  const rgb=new T.Color();
  function triangle(a:Point,b:Point,c:Point,tone:number,emit=0){
    rgb.setHex(tone===body?0xffffff:tone);
    for(const p of [a,b,c]){
      positions.push(...p);
      colors.push(rgb.r,rgb.g,rgb.b);
      paint.push(tone===body?1:0);
      glow.push(emit);
    }
  }
  function section(y:number,w:number,front:number,back:number,r:number):Point[]{
    return [[r-w,y,front],[w-r,y,front],[w,y,front+r],[w,y,back-r],
      [w-r,y,back],[r-w,y,back],[-w,y,back-r],[-w,y,front+r]];
  }
  function band(lower:Point[],upper:Point[],tone:number,top=tone,emit=0){
    for(let i=0;i<8;i++){
      const j=(i+1)%8;
      triangle(lower[i],upper[i],upper[j],tone,emit);
      triangle(lower[i],upper[j],lower[j],tone,emit);
      if(i>0&&i<7)triangle(upper[0],upper[j],upper[i],top,0);
    }
    return upper;
  }
  function part(geometry:T.BufferGeometry,tone:number,emit=0){
    const p=geometry.getAttribute('position'),idx=geometry.index;
    const at=(j:number):Point=>{
      const i=idx?idx.getX(j):j;
      return [p.getX(i),p.getY(i),p.getZ(i)];
    };
    for(let i=0;i<(idx?.count??p.count);i+=3)triangle(at(i),at(i+1),at(i+2),tone,emit);
    geometry.dispose();
  }
  function box(x:number,y:number,z:number,w:number,h:number,d:number,color:number,tilt=0,emit=0){
    part(new T.BoxGeometry(w,h,d).rotateX(tilt).translate(x,y,z),color,emit);
  }
  function axle(z:number,x:number,r:number){
    for(const s of [-1,1]){
      const disc=(radius:number,w:number,offset:number,color:number)=>
        part(new T.CylinderGeometry(radius,radius,w,12).rotateZ(Math.PI/2)
          .translate(s*(x+offset),r,z),color);
      disc(r,r*.72,-r*.19,tyre);
      disc(r*.59,r*.06,r*.175,0xabafb0);
      disc(r*.29,r*.07,r*.22,0x4a525b);
    }
  }
  function finish(){
    const g=new T.BufferGeometry();
    g.setAttribute('position',new T.Float32BufferAttribute(positions,3));
    g.setAttribute('color',new T.Float32BufferAttribute(colors,3));
    g.setAttribute('paint',new T.Float32BufferAttribute(paint,1));
    g.setAttribute('glow',new T.Float32BufferAttribute(glow,1));
    g.computeVertexNormals();
    return g;
  }
  return {section,band,box,axle,finish};
}

function passengerCar(model:'saloon'|'hatch'|'estate'){
  const {section,band,box,axle,finish}=coachwork();
  const estate=model==='estate',saloon=model==='saloon';
  const l=estate?.272:saloon?.263:.231,w=estate?.12:.112;
  const belt=estate?.133:.116,roof=estate?.21:saloon?.18:.19;
  let shape=section(.027,w-.014,-l+.016,l-.016,.026);
  shape=band(shape,section(.054,w,-l,l,.032),trim);
  shape=band(shape,section(belt-.021,w,-l,l,.031),body);
  shape=band(shape,section(belt,w-.009,-l+.045,l-.03,.04),body);
  const windscreen=section(belt+.002,w-.01,-.145,l-(saloon?.072:.034),.03);
  const canopy=section(roof-.01,w-.032,-.052,l-(saloon?.142:.064),.018);
  band(windscreen,canopy,glass);
  band(canopy,section(roof,w-.042,-.031,l-(saloon?.156:.079),.016),body);
  axle(-l*.643,w,.043);
  axle(l*.634,w,.043);
  box(0,.08,-l,.112,.037,.008,trim);
  box(0,.062,-l-.006,.068,.016,.008,white);
  box(0,.066,l,.077,.02,.009,white);
  box(0,.095,l-.002,.097,.008,.008,trim);
  for(const s of [-1,1]){
    box(s*.078,.089,-l+.009,.051,.021,.028,light,0,1);
    box(s*.078,.09,l-.005,.051,.024,.025,red,0,1);
    box(s*(w-.017),(belt+roof)/2,.023,.019,roof-belt,.014,trim);
    box(s*w,belt+.015,-.093,.039,.02,.032,body);
    if(estate)box(s*.067,roof+.004,.075,.009,.014,.229,trim);
  }
  return finish();
}

function cityBus(poles:boolean,fixedPoles=false,night=false){
  const {section,band,box,axle,finish}=coachwork();
  const belt=(y:number,w=.153)=>section(y,w,-.69,.69,.024);
  let shape=band(belt(.032,.142),belt(.061),trim);
  for(const [y,color,emit] of [[.113,blue,0],[.174,white,0],[.21,blue,0],[.331,night?0xffdf9a:glass,night?.65:0],[.36,white,0]] as const){
    shape=band(shape,belt(y),color,color,emit);
  }
  band(shape,section(.381,.13,-.66,.67,.026),white);
  axle(-.391,.153,.066);
  axle(.406,.153,.066);
  // Split front glass, route board, headlamps, mirrors and rear markers.
  box(0,.269,-.692,.011,.13,.008,white);
  box(0,.35,-.693,.19,.034,.01,trim);
  // Pair of amber route digits on the destination panel.
  for(const x of [-.019,.019]){
    for(const y of [.34,.35,.36])box(x,y,-.699,.022,.004,.004,0xffbf4b,0,1);
    for(const s of [-1,1])box(x+s*.009,.35+s*.005,-.699,.004,.01,.004,0xffbf4b,0,1);
  }
  box(0,.12,-.692,.262,.05,.008,blue);
  for(const s of [-1,1]){
    box(s*.103,.12,-.699,.036,.032,.014,light,0,1);
    box(s*.123,.134,.691,.026,.078,.012,red,0,1);
    box(s*.167,.294,-.632,.038,.056,.026,trim);
    for(let i=-3;i<=3;i++)box(s*.154,.269,i*.168,.009,.128,.016,0xc2cbd0);
  }
  for(const z of [-.538,.043,.55]){
    box(.155,.194,z,.009,.311,.151,white);
    for(const side of [-1,1])box(.162,.225,z+side*.034,.007,.199,.052,trim);
  }
  box(0,.401,-.182,.215,.047,.32,0xb3bec3);
  for(let i=0;i<6;i++)box(0,.426,-.29+.044*i,.15,.007,.016,0x5d6a77);
  if(poles)box(0,.402,.142,.208,.046,.19,trim);
  // Moving trolleybuses on Dacia carry twin angled poles up to the overhead wires.
  if(fixedPoles){
    for(const s of [-1,1]){
      box(s*.063,.575,.415,.015,.015,.64,0x39424b,-.54);
      box(s*.063,.738,.69,.024,.022,.08,tyre);
    }
  }
  return finish();
}

// A vehicle is a single instance. Both parked and moving traffic use the
// same geometry and the tangent of the asphalt beneath their wheelbase.
export function fleet(parent:T.Group,ground:Ground,box:Box,night=false){
  type Place={model:Model;x:number;v:number;heading:number;tone:number};
  type Route={side:number;track:number;start:number;speed:number};
  const groups=new Map<Model,(Place&{route?:Route})[]>();
  const palette=[0xfaf6e9,0x415261,0xb4bcc0,0x962c25,0xe4d9c2,0x233851,
    0x75818b,0xffffff,0x21678c,0x333239,0xece6da,0x435854];
  const place=(spot:Place,route?:Route)=>{
    if(!groups.has(spot.model))groups.set(spot.model,[]);
    groups.get(spot.model)!.push({...spot,route});
  };
  const car=(x:number,v:number,heading:number,seed:number,route?:Route)=>{
    const model=seed%5===0?'estate':seed%3===0?'hatch':'saloon';
    place({model,x,v,heading,tone:palette[(seed>>>5)%palette.length]},route);
  };
  const trolley=(x:number,v:number,heading:number)=>place({model:'trolley',x,v,heading,tone:white});
  function start(near:number,far:number){
    let seed=1799;
    const rand=()=> (seed=seed*16807%2147483647)/2147483647;
    for(let i=0,v=near;v<far;i++,v+=.85+rand()*1.25){
      const side=i%2?1:-1,transit=i%14===2;
      const track=transit?1:Math.floor(rand()*3)-1;
      const route={side,track,start:v,speed:side*(2.6-track*.34)};
      if(transit)place({model:i%28===2?'lineTrolley':'bus',x:0,v,heading:0,tone:white},route);
      else car(0,v,0,seed,route);
    }
    const material=new T.MeshPhongMaterial({vertexColors:true,specular:0x52575e,shininess:44});
    material.onBeforeCompile=shader=>{
      shader.vertexShader='attribute float paint; attribute float glow; attribute float lit; varying float vEmit;\n'+shader.vertexShader.replace(
        '#include <color_vertex>','vColor.xyz = color.xyz * mix(vec3(1.), instanceColor, paint); vEmit = glow * lit;');
      if(night){
        shader.fragmentShader='varying float vEmit;\n'+shader.fragmentShader.replace(
          '#include <emissivemap_fragment>','#include <emissivemap_fragment>\ntotalEmissiveRadiance += diffuseColor.rgb * vEmit * 1.9;');
      }
    };
    const count=Array.from(groups.values()).reduce((n,list)=>n+list.length,0);
    const shade=new T.ShaderMaterial({
      transparent:true,depthWrite:false,fog:true,
      uniforms:T.UniformsUtils.clone(T.UniformsLib.fog),
      vertexShader:`varying vec2 p;
        varying float visibility;
        uniform float fogNear,fogFar;
        void main(){
          p=uv*2.-1.;
          vec4 view=modelViewMatrix*instanceMatrix*vec4(position,1.);
          visibility=1.-smoothstep(fogNear,fogFar,-view.z);
          gl_Position=projectionMatrix*view;
        }`,
      fragmentShader:`varying vec2 p;
        varying float visibility;
        void main(){float rim=length(max(abs(p)-vec2(.34,.6),0.)*vec2(1.55,2.5));
        gl_FragColor=vec4(.025,.03,.04,.68*visibility*(1.-smoothstep(.05,1.,rim)));}`
    });
    const shadows=new T.InstancedMesh(new T.PlaneGeometry(1,1).rotateX(-Math.PI/2),shade,count);
    shadows.frustumCulled=false;
    shadows.instanceMatrix.setUsage(T.DynamicDrawUsage);
    parent.add(shadows);
    // At night, moving vehicles cast forward headlight beams and subtle red
    // tail-light reflections onto the asphalt in one dynamic additive batch.
    let beams:T.InstancedMesh | null=null;
    let beamMap:T.CanvasTexture | null=null;
    const movingCount=Array.from(groups.values()).reduce((n,list)=>n+list.filter(p=>p.route).length,0);
    if(night && movingCount){
      const c=document.createElement('canvas');
      c.width=64;c.height=128;
      const g2=c.getContext('2d')!;
      // Top half (-Z nose): twin warm-white forward headlight cones.
      for(const cx of [22,42]){
        const hl=g2.createRadialGradient(cx,50,1,cx,22,28);
        hl.addColorStop(0,'rgba(255,244,205,.88)');
        hl.addColorStop(.45,'rgba(255,232,175,.34)');
        hl.addColorStop(1,'rgba(255,220,150,0)');
        g2.fillStyle=hl;
        g2.fillRect(0,0,64,74);
      }
      // Bottom half (+Z rear): soft ruby-red tail-light reflection behind rear bumper.
      const tl=g2.createRadialGradient(32,108,2,32,110,18);
      tl.addColorStop(0,'rgba(255,58,38,.78)');
      tl.addColorStop(.5,'rgba(235,34,20,.26)');
      tl.addColorStop(1,'rgba(220,20,10,0)');
      g2.fillStyle=tl;
      g2.fillRect(0,82,64,46);
      beamMap=new T.CanvasTexture(c);
      beamMap.colorSpace=T.SRGBColorSpace;
      const beamMat=new T.MeshBasicMaterial({
        map:beamMap,transparent:true,depthWrite:false,blending:T.AdditiveBlending,fog:true,
      });
      beamMat.onBeforeCompile=shader=>{
        shader.fragmentShader=shader.fragmentShader.replace(
          '#include <fog_fragment>',
          `#ifdef USE_FOG
            float fogFactor=smoothstep(fogNear,fogFar,vFogDepth);
            gl_FragColor.rgb*=1.-fogFactor;
          #endif`,
        );
      };
      beams=new T.InstancedMesh(
        new T.PlaneGeometry(1,1).rotateX(-Math.PI/2),
        beamMat,
        movingCount,
      );
      beams.frustumCulled=false;
      beams.instanceMatrix.setUsage(T.DynamicDrawUsage);
      beams.renderOrder=3;
      parent.add(beams);
    }
    const obj=new T.Object3D();
    const movers:((t:number)=>void)[]=[];
    let offset=0,beamOffset=0;
    for(const [model,list] of groups){
      const bus=model==='bus'||model==='trolley'||model==='lineTrolley';
      const geo=bus?cityBus(model==='trolley'||model==='lineTrolley',model==='lineTrolley',night):passengerCar(model);
      geo.setAttribute('lit',new T.InstancedBufferAttribute(
        new Float32Array(list.map(p=>p.route || model==='trolley' ? 1 : 0)),1
      ));
      const mesh=new T.InstancedMesh(geo,material,list.length);
      mesh.receiveShadow=true;
      mesh.frustumCulled=false;
      mesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
      parent.add(mesh);
      const first=offset;
      offset+=list.length;
      const beamIndex=new Map<number,number>();
      if(beams)list.forEach((p,i)=>{if(p.route)beamIndex.set(i,beamOffset++);});
      function align(i:number,x:number,v:number,heading:number){
        const radius=bus?.397:.151;
        const dx=radius*Math.sin(heading),dv=radius*Math.cos(heading);
        const a=ground(x-dx,v-dv),b=ground(x+dx,v+dv);
        obj.position.set(x,(a+b)*.5+.008,-v);
        const bank=Math.atan2(
          ground(x+dv,v-dx)-ground(x-dv,v+dx),radius*2);
        obj.rotation.set(Math.atan2(b-a,radius*2),-heading,bank,'YXZ');
        obj.scale.setScalar(1);
        obj.updateMatrix();
        mesh.setMatrixAt(i,obj.matrix);
        // Stationary trolley poles pivot from the pitched roof to the two
        // overhead contact lines, which sit vertically above the road.
        if(model==='trolley'){
          for(const s of [-1,1]){
            const root=new T.Vector3(s*.063,.42,.14).applyMatrix4(obj.matrix);
            const u=x-.69*Math.sin(heading)+s*.063*Math.cos(heading);
            const z=v-.69*Math.cos(heading)-s*.063*Math.sin(heading);
            const tip=new T.Vector3(u,ground(u,z)+.745,-z);
            const mid=root.clone().lerp(tip,.5),d=tip.clone().sub(root);
            box(mid.x,mid.y,mid.z,d.length(),.016,.016,0x39424b,
              Math.atan2(-d.z,d.x),Math.atan2(d.y,Math.hypot(d.x,d.z)));
            box(tip.x,tip.y,tip.z,.026,.023,.085,tyre,-heading);
          }
        }
        obj.scale.set(bus?.54:.397,1,bus?1.78:.79);
        obj.position.y+=.011;
        obj.updateMatrix();
        shadows.setMatrixAt(first+i,obj.matrix);
        const bi=beamIndex.get(i);
        if(beams && bi!==undefined){
          const fwd=bus?.44:.35;
          obj.position.set(x+fwd*Math.sin(heading),(a+b)*.5+.042,-(v+fwd*Math.cos(heading)));
          obj.scale.set(bus?.95:.78,1,bus?2.7:2.1);
          obj.updateMatrix();
          beams.setMatrixAt(bi,obj.matrix);
        }
      }
      list.forEach(({x,v,heading,tone,route},i)=>{
        mesh.setColorAt(i,new T.Color(tone));
        if(!route)align(i,x,v,heading);
      });
      if(!list.some(p=>p.route))continue;
      movers.push(time=>{
        list.forEach(({route},i)=>{
          if(!route)return;
          const {start,speed,side,track}=route;
          const v=near+T.MathUtils.euclideanModulo(start-near+time*speed,far-near);
          const heading=Math.atan2(axis(v+.3)-axis(v-.3),.6)+(side<0?Math.PI:0);
          align(i,lane(side,track,v),v,heading);
        });
        mesh.instanceMatrix.needsUpdate=true;
      });
    }
    return {
      animate(time:number){
        for(const update of movers)update(time);
        shadows.instanceMatrix.needsUpdate=true;
        if(beams)beams.instanceMatrix.needsUpdate=true;
      },
      dispose(){beamMap?.dispose();},
    };
  }
  return {car,trolley,start};
}
export type Fleet=ReturnType<typeof fleet>;
