import * as T from 'three';

// One draw per group, including any rotated beams and facade details.
export function structures(parent:T.Group,shadows=true,emissive=false) {
  const transforms:number[]=[],colors:number[]=[];
  const obj=new T.Object3D(),tint=new T.Color();
  function box(x:number,y:number,z:number,w:number,h:number,d:number,color:number,yaw=0,roll=0) {
    obj.position.set(x,y,z);
    obj.rotation.set(0,yaw,roll);
    obj.scale.set(w,h,d);
    obj.updateMatrix();
    const e=obj.matrix.elements;
    for(let i=0;i<16;i++)transforms.push(e[i]);
    tint.set(color);
    colors.push(tint.r,tint.g,tint.b);
  }
  function finish(){
    if(!transforms.length)return null;
    const mat=emissive ? new T.MeshBasicMaterial() : new T.MeshLambertMaterial();
    const mesh=new T.InstancedMesh(new T.BoxGeometry(),mat,transforms.length/16);
    mesh.instanceMatrix.array.set(transforms);
    mesh.instanceColor=new T.InstancedBufferAttribute(new Float32Array(colors),3);
    mesh.castShadow=!emissive && shadows;
    mesh.receiveShadow=!emissive;
    parent.add(mesh);
    return mesh;
  }
  return {box,finish};
}
