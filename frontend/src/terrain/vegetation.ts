import * as T from 'three';
import type { Terrain } from './valley';

export type Tree = {x:number; d:number; r:number; tall:boolean};
type Row = [[number,number],[number,number]];

// Shared, irregular geometry with brighter leaf tips and shaded interiors.
// Sunlit leaf clusters and gaps along the canopy silhouette, evaluated
// in world coordinates to keep the detail anchored during camera travel.
export function foliage(material:T.MeshLambertMaterial,night=false,cutout=true) {
  const rimTint=night ? 'vec3(.12,.18,.28)' : 'vec3(.24,.176,.046)';
  material.onBeforeCompile=shader=>{
    shader.vertexShader='varying vec3 position3D; varying vec3 outward;\n'+shader.vertexShader.replace(
      '#include <begin_vertex>',`#include <begin_vertex>
        position3D=(instanceMatrix*vec4(position,1.)).xyz;
        outward=normalize(normalMatrix*mat3(instanceMatrix)*normal);
      `);
    shader.fragmentShader=`
      varying vec3 position3D;
      varying vec3 outward;
      float leaf(vec3 p){
        p=fract(floor(p)*vec3(.1031,.11369,.13787));
        p+=dot(p,p.yzx+19.19);
        return fract((p.x+p.y)*p.z);
      }
    `+shader.fragmentShader.replace('#include <color_fragment>',`#include <color_fragment>
      float cluster=leaf(position3D*11.);
      float fleck=leaf(position3D*31.);
      ${cutout ? 'float rim=1.-abs(outward.z); if (rim>.54 && cluster+fleck<rim*.97)discard;' : ''}
      diffuseColor.rgb*=.46+.45*cluster+.55*fleck;
      diffuseColor.rgb+=${rimTint}*smoothstep(1.42,1.96,cluster+fleck)*max(.1,outward.y-outward.x);
    `);
  };
}

export function canopy(detail:number) {
  const geo=new T.IcosahedronGeometry(1,detail);
  const p=geo.attributes.position;
  const colors=new T.BufferAttribute(new Float32Array(p.count*3),3);
  for(let i=0;i<p.count;i++) {
    const x=p.getX(i),y=p.getY(i),z=p.getZ(i);
    const lump=.09*Math.sin(x*11+z*7)*Math.cos(y*8-x*4);
    const light=.71+.37*y+.94*lump;
    colors.setXYZ(i,light*(1+y*.24),light,light*(1-y*.21));
    const taper=1+lump-.12*y;
    p.setXYZ(i,x*taper,y*(1+lump),z*taper);
  }
  geo.setAttribute('color',colors);
  geo.computeVertexNormals();
  return geo;
}

export function vegetation(world:T.Group,ctx:CanvasRenderingContext2D,trees:Tree[],
  rows:Row[],{point}:Terrain,clear:(x:number,d:number)=>boolean,night=false) {
  let seed=833;
  const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  const obj=new T.Object3D();
  const tint=new T.Color();
  // Static batches keep detailed near objects inexpensive on each frame.
  function instances(geometry:T.BufferGeometry,cutout=true) {
    const transforms:number[]=[], colors:number[]=[];
    function add(p:T.Vector3,w:number,h:number,l:number,color:number,yaw=0,lean=0) {
      obj.position.copy(p);
      obj.rotation.set(0,yaw,lean);
      obj.scale.set(w,h,l);
      obj.updateMatrix();
      const e=obj.matrix.elements;
      for(let i=0;i<16;i++)transforms.push(e[i]);
      tint.set(color);
      colors.push(tint.r,tint.g,tint.b);
    }
    function finish() {
      if(!transforms.length)return;
      const material=new T.MeshLambertMaterial({flatShading:false,vertexColors:!!geometry.attributes.color});
      if(geometry.attributes.color) foliage(material,night,cutout);
      const mesh=new T.InstancedMesh(geometry,material,transforms.length/16);
      mesh.instanceMatrix.array.set(transforms);
      mesh.instanceColor=new T.InstancedBufferAttribute(new Float32Array(colors),3);
      mesh.castShadow=cutout;
      mesh.receiveShadow=true;
      world.add(mesh);
    }
    return {add,finish};
  }
  const crown=instances(canopy(1)), tuft=instances(canopy(0)), farCrown=instances(canopy(0),false), spire=instances(canopy(2));
  const wood=instances(new T.CylinderGeometry(.65,1,1,6));
  const palette=[0x3a5021,0x68722b,0x344321,0x88903b,0x5a7025,0x45532b,0x728332];
  const hedge=[0x496421,0x687a21,0x778829,0x485718];
  const shadow=(x:number,d:number,w:number,h:number,angle:number,color:string)=>{
    ctx.beginPath();
    ctx.ellipse(x,d,w,h,angle,0,Math.PI*2);
    ctx.fillStyle=color;
    ctx.fill();
  };
  for(const {x,d,r,tall} of trees) {
    if(d>181 || Math.abs(x)>d*1.22) continue;
    const close=d<70 && Math.abs(x)<55;
    const h=r*(tall?3.1:.88+rand()*.38);
    const tone=tall?(rand()<.55?0x374526:0x4a562e):palette[Math.floor(rand()*palette.length)];
    const base=point(x,d);
    const length=r*(tall?3.2:1.65);
    shadow(x+length*.72,d-length*.39,length,r*.84,-.48,'#123c453a');
    shadow(x+length*.64,d-length*.34,length*.86,r*.71,-.48,'#183e3750');
    if(!close) {
      farCrown.add(base.setY(base.y+h),r,h,r,tone,x);
      continue;
    }
    shadow(x+.12*r,d,r*.79,r*.74,0,'#20402c75');
    wood.add(base.clone().setY(base.y+h*.4),r*.125,h*1.18,r*.125,0x65402a);
    const y=base.y+1.19*h;
    if(tall){
      spire.add(new T.Vector3(x,y,-d),r,h,r*.87,tone,d);
      for(let k=0;k<9;k++){
        const a=k*2.4, q=r*(.57-k*.033);
        crown.add(new T.Vector3(x+Math.cos(a)*q,y-h*.56+k*h*.155,-d+Math.sin(a)*q),
          q*.97,q*1.88,q,tone,a);
      }
    } else {
      crown.add(new T.Vector3(x,y,-d),r*.95,h*.84,r*.98,tone,d);
      const n=r>.44?6:3;
      for(let k=0;k<n;k++) {
        const angle=2.4*k+d;
        const radius=r*(.43+.24*rand());
        const pos=new T.Vector3(x+r*.68*Math.cos(angle),y+h*(rand()*.9-.32),-d+r*.61*Math.sin(angle));
        tuft.add(pos,radius,radius*1.12,radius,tone,angle);
      }
      crown.add(new T.Vector3(x+.07*r,y+.57*h,-d),.73*r,.54*h,.68*r,tone,x);
    }
  }

  // Rows have individual woody posts, overlapping leaves and small fruit clusters.
  for(const [[ax,ad],[bx,bd]] of rows) {
    const len=Math.hypot(bx-ax,bd-ad), n=Math.ceil(len/.29);
    const yaw=Math.atan2(ax-bx,bd-ad);
    for(let j=0;j<=n;j++) {
      const x=ax+(bx-ax)*j/n, d=ad+(bd-ad)*j/n;
      if (d>84 || Math.abs(x)>55 || clear(x,d)) continue;
      const root=point(x,d);
      const h=.25+rand()*.17;
      const tone=hedge[Math.floor(rand()*hedge.length)];
      const near=d<55;
      shadow(x+.18,d-.075,.215,.24,0,'#36502e75');
      if(j%6===0 || j===n)
        wood.add(new T.Vector3(x,root.y+.22,-d),.032,.7,.032,0x75432a);
      tuft.add(new T.Vector3(x,root.y+h*.81,-d),.17,h,.24,tone,yaw);
      if(near) {
        tuft.add(new T.Vector3(x-.08,root.y+h*1.35,-d),.14,.18,.2,0x899432,yaw);
        tuft.add(new T.Vector3(x+.1,root.y+h,-d+.08),.14,.175,.16,tone,yaw);
        if(rand()<.24) tuft.add(new T.Vector3(x+.17,root.y+h*.66,-d+.14),.05,.083,.05,0x643d69);
      }
    }
  }

  for(const batch of [crown,tuft,farCrown,spire,wood])batch.finish();
}
