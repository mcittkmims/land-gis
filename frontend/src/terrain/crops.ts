import { structures } from './structures';
import { foliage } from './vegetation';
import * as T from 'three';
import type { Crop } from './farmland';

type Part = {
  base: T.Vector3;
  offset: T.Vector3;
  size: T.Vector3;
  yaw: number;
  color: number;
  delay: number;
  phase: number;
  ripens:boolean;
};

// All parts of a plant share a root. Scaling and wind sway run in the vertex
// shader so hovering wheat or orchards costs zero CPU matrix uploads per frame.
export function plantField(
  group:T.Group,
  crop:Crop,
  sample:(u:number,v:number)=>T.Vector3,
  night=false,
  wheatCols=66,
  wheatRows=52,
) {
  const parts:Part[]=[];
  const fruit:Part[]=[];
  let seed=394;
  const random=()=> (seed=seed*16807%2147483647)/2147483647;
  const orchard=crop==='orchard', wheat=crop==='wheat';
  const columns=orchard ? 5 : wheatCols;
  const rows=orchard ? 6 : wheatRows;
  const width=sample(0,.5).distanceTo(sample(1,.5));
  const depth=sample(.5,0).distanceTo(sample(.5,1));
  const unit=Math.min(width/columns,depth/rows);
  const rowAngle=sample(.5,0).sub(sample(.5,1));
  const yaw=Math.atan2(rowAngle.x,rowAngle.z);
  const stems:Part[]=[];
  const wheatCut=Math.round(columns * (48 / 66));
  for(let i=orchard?1:0;i<(wheat?wheatCut:columns);i++) {
    for(let j=0;j<rows;j++) {
      const jitter=wheat ? .94 : .11;
      const u=(i+.5+(random()-.5)*jitter)/columns;
      const v=(j+.5+(random()-.5)*jitter)/rows;
      const base=sample(u,v);

      const phase=u*6+v*3+random()*.55;
      const delay=(.36*u+.2*v)+random()*.045;
      const part=(x:number,y:number,z:number,w:number,h:number,d:number,color:number,stem=false,ripens=false)=>{
        (stem ? stems : parts).push({
          base, offset:new T.Vector3(x,y,z), size:new T.Vector3(w,h,d),
          yaw:stem ? 0 : yaw, color, delay, phase, ripens
        });
      };
      if(orchard) {
        const r=unit*(.40+random()*.102);
        part(0,r*.72,0,r*.115,r*1.75,r*.115,0x754833,true);
        part(0,r*1.58,0,r*1.04,r*.9,r,0x536214);
        // Deep green crowns and small ripening apples at the tips of branches.
        for(let k=0;k<7;k++) {
          const a=k*2.4+phase;
          const radius=k===6?0:r*(.42+random()*.26);
          const y=r*(k===6?2.4:1.68+random()*.5);
          const x=radius*Math.cos(a),z=radius*Math.sin(a);
          part(x,y,z,r*.59,r*.63,r*.59,k%2?0x73802a:0x476621);
          if(k===6)continue;
          const size=r*(.126+random()*.046);
          fruit.push({base,offset:new T.Vector3(x*1.6,y-r*.15,z*1.6+r*.2),
            size:new T.Vector3(size,size,size),yaw,delay,phase,ripens:true,
            color:k%3===0?0xf0af32:0xcc3a14});
        }
      } else if(wheat) {
        const h=unit*(2.4+random()*1.5);
        part(0,h*.46,0,unit*.085,h,unit*.085,0xc28a26,true);
        part(0,h,0,unit*.35,unit*.96,unit*.29,random()<.56?0xe5ae48:0xffdc88);
      }
    }
  }
  const uCropTime = { value: 0 };
  const uCropAmount = { value: 0 };
  const wind = wheat ? .36 : .037;
  const minGrow = orchard ? '.83' : '.69';
  const identity = new T.Matrix4();

  function batch(items:Part[],geometry:T.BufferGeometry) {
    const n = items.length;
    const baseArr = new Float32Array(n * 3);
    const offArr = new Float32Array(n * 3);
    const sizeArr = new Float32Array(n * 3);
    const animArr = new Float32Array(n * 4);
    for (let i = 0; i < n; i++) {
      const p = items[i];
      baseArr[i*3] = p.base.x; baseArr[i*3+1] = p.base.y; baseArr[i*3+2] = p.base.z;
      offArr[i*3] = p.offset.x; offArr[i*3+1] = p.offset.y; offArr[i*3+2] = p.offset.z;
      sizeArr[i*3] = p.size.x; sizeArr[i*3+1] = p.size.y; sizeArr[i*3+2] = p.size.z;
      animArr[i*4] = p.yaw; animArr[i*4+1] = p.delay; animArr[i*4+2] = p.phase; animArr[i*4+3] = p.ripens ? 1 : 0;
    }
    geometry.setAttribute('aBase', new T.InstancedBufferAttribute(baseArr, 3));
    geometry.setAttribute('aOffset', new T.InstancedBufferAttribute(offArr, 3));
    geometry.setAttribute('aSize', new T.InstancedBufferAttribute(sizeArr, 3));
    geometry.setAttribute('aAnim', new T.InstancedBufferAttribute(animArr, 4));

    const mat = new T.MeshLambertMaterial({flatShading:false});
    const hasFoliage = !wheat && items === parts;
    if (hasFoliage) foliage(mat, night);
    const prevCompile = mat.onBeforeCompile;
    mat.customProgramCacheKey = () => `crop|${wheat?'w':'o'}|${hasFoliage?1:0}|${night?1:0}`;
    mat.onBeforeCompile = (shader, r) => {
      prevCompile.call(mat, shader, r);
      shader.uniforms.uCropTime = uCropTime;
      shader.uniforms.uCropAmount = uCropAmount;
      shader.vertexShader = `
        attribute vec3 aBase;
        attribute vec3 aOffset;
        attribute vec3 aSize;
        attribute vec4 aAnim;
        uniform float uCropTime;
        uniform float uCropAmount;
      ` + shader.vertexShader
        .replace('#include <beginnormal_vertex>', `
          #include <beginnormal_vertex>
          float cOpen = smoothstep(aAnim.y, aAnim.y + .38, uCropAmount);
          float cGrow = mix(${minGrow}, 1., cOpen);
          float cSway = ${wind.toFixed(4)} * sin(aAnim.z - uCropTime * 2.45) * cGrow;
          float cCy = cos(aAnim.x), cSy = sin(aAnim.x);
          float cCs = cos(cSway), cSs = sin(cSway);
          vec3 cN1 = vec3(objectNormal.x * cCy + objectNormal.z * cSy, objectNormal.y, -objectNormal.x * cSy + objectNormal.z * cCy);
          objectNormal = vec3(cN1.x * cCs + cN1.y * cSs, -cN1.x * cSs + cN1.y * cCs, cN1.z);
        `)
        .replace('#include <begin_vertex>', `
          #include <begin_vertex>
          vec3 cSc = aSize * mix(cGrow, .55 + .45 * cOpen, aAnim.w);
          vec3 cV0 = position * cSc;
          vec3 cV1 = vec3(cV0.x * cCy + cV0.z * cSy, cV0.y, -cV0.x * cSy + cV0.z * cCy);
          vec3 cV2 = vec3(cV1.x * cCs + cV1.y * cSs, -cV1.x * cSs + cV1.y * cCs, cV1.z);
          transformed = cV2 + aBase + cGrow * vec3(aOffset.x + aOffset.y * cSs, aOffset.y * cCs, aOffset.z);
        `)
        .replace('position3D=(instanceMatrix*vec4(position,1.)).xyz;', 'position3D=transformed;')
        .replace('outward=normalize(normalMatrix*mat3(instanceMatrix)*normal);', 'outward=normalize(normalMatrix*objectNormal);');
    };

    const mesh = new T.InstancedMesh(geometry, mat, n);
    mesh.frustumCulled = false;
    const col = new T.Color();
    for (let i = 0; i < n; i++) {
      mesh.setMatrixAt(i, identity);
      mesh.setColorAt(i, col.set(items[i].color));
    }
    group.add(mesh);
    return mesh;
  }
  batch(parts,new T.IcosahedronGeometry(1,orchard?1:0));
  batch(stems,new T.CylinderGeometry(.7,1,1,5));
  if(fruit.length) batch(fruit,new T.IcosahedronGeometry(1,0));
  if(orchard) glasshouse(group,sample,width,night);
  else straw(group,sample,width);
  return (amount:number,time:number)=>{
    uCropAmount.value = amount;
    if (amount > 0) uCropTime.value = time;
  };
}

type Sample=(u:number,v:number)=>T.Vector3;

// Two glazed bays follow the beds down the left side of the orchard.
function glasshouse(group:T.Group,sample:Sample,width:number,night=false){
  const ribs=structures(group,false);
  const run=sample(.11,.9).sub(sample(.11,.1));
  const angle=Math.atan2(-run.z,run.x);
  const w=width*.17,h=w*.51;
  for(const start of [.065,.534]){
    const a=sample(.115,start),b=sample(.115,start+.39);
    const span=a.distanceTo(b),pitch=Math.atan2(b.y-a.y,Math.hypot(b.x-a.x,b.z-a.z));
    const skin=new T.CylinderGeometry(w/2,w/2,span,14,1,false,-Math.PI/2,Math.PI);
    skin.rotateX(-Math.PI/2);
    skin.rotateY(Math.PI/2);
    const bay=new T.Mesh(skin,new T.MeshPhongMaterial({
      color:night ? 0x7292ae : 0xbad8dc,shininess:65,specular:night ? 0xc2dcff : 0xffffff,side:T.DoubleSide
    }));
    bay.position.copy(a).lerp(b,.5);
    bay.position.y+=h*.26;
    bay.rotation.set(0,angle,pitch);
    ribs.box(bay.position.x,bay.position.y-h*.37,bay.position.z,span,h*.78,w,0x92a9ab,angle,pitch);
    ribs.box(a.x-.043*Math.cos(angle),a.y+h*.37,a.z+.043*Math.sin(angle),.094,h*.82,w*.35,0x5d8181,angle,pitch);
    group.add(bay);
    for(let i=0;i<=7;i++){
      const p=a.clone().lerp(b,i/7);
      for(let j=0;j<8;j++){
        const t=Math.PI*(j+.5)/8;
        const z=w*.519*Math.cos(t);
        ribs.box(p.x+z*Math.sin(angle),p.y+h*.26+w*.519*Math.sin(t),p.z+z*Math.cos(angle),
          .215*w,.036,.046,0xf9f3dd,angle-Math.PI/2,t-Math.PI/2);
      }
    }
  }
  ribs.finish();
}

// A recently harvested strip contrasts with the standing grain.
function straw(group:T.Group,sample:Sample,width:number){
  const r=width*.031;
  const rolls=new T.InstancedMesh(new T.CylinderGeometry(r,r,r*2.1,16),
    new T.MeshLambertMaterial({color:0xd7a953}),6);
  const rings=new T.InstancedMesh(new T.TorusGeometry(r*.66,r*.062,5,18),
    new T.MeshLambertMaterial({color:0x9e6927}),6);
  const obj=new T.Object3D();
  const shadows=new T.InstancedMesh(new T.CircleGeometry(1,14),
    new T.MeshBasicMaterial({color:0x422a10,transparent:true,opacity:.52,depthWrite:false}),6);
  const bales=[[.81,.18],[.91,.34],[.8,.49],[.9,.62],[.83,.81],[.93,.9]];
  bales.forEach(([u,v],i)=>{
    const p=sample(u,v);
    const along=sample(u,v+.01).sub(p);
    const across=sample(u+.01,v).sub(p);
    obj.position.copy(p);
    obj.position.x+=.52*r;
    obj.position.y+=.017;
    obj.scale.set(1.67*r,1.18*r,1);
    obj.quaternion.setFromUnitVectors(new T.Vector3(0,0,1),across.cross(along).normalize());
    obj.updateMatrix();
    shadows.setMatrixAt(i,obj.matrix);
    obj.scale.setScalar(1);
    p.y+=r*.89;
    obj.position.copy(p);
    obj.rotation.set(Math.PI/2,.4+i*.26,0,'YXZ');
    obj.updateMatrix();
    rolls.setMatrixAt(i,obj.matrix);
    obj.rotation.x=0;
    obj.translateZ(r*1.06);
    obj.updateMatrix();
    rings.setMatrixAt(i,obj.matrix);
  });
  group.add(rolls,rings,shadows);
}
