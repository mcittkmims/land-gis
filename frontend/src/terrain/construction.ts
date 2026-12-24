import * as T from 'three';
import type { TownPlan } from './town';
import { structures } from './structures';

export function construction(parent:T.Group,plan:TownPlan){
  const {left,right,front,rear,world,elevation}=plan;
  const width=right-left,length=rear-front;
  const center=(left+right)/2,middle=(front+rear)/2;
  const [x,d]=world(center,middle);
  const s=plan.scale*width/7.8;
  const yard=new T.Group();
  yard.position.set(x,elevation(x,d)+.11,-d);
  yard.rotation.y=-plan.angle;
  yard.scale.setScalar(s);
  parent.add(yard);
  const depth=length*plan.scale/s;
  const ground=(u:number,z:number)=>(elevation(...world(center+u*s/plan.scale,middle-z*s/plan.scale))+.095-yard.position.y)/s;
  const night=plan.night;
  const stage=()=>{
    const group=new T.Group();
    yard.add(group);
    return {group,...structures(group,false),lit:structures(group,false,true)};
  };
  const frame=stage(),site=stage(),crane=stage(),garden=stage();
  const concrete=0xb7b2a6,steel=0x4c5153,orange=0xe59925;
  const floor=.53;
  let base=0;
  for(const a of [-2.45,2.45])for(const b of [-1.64,1.64])base=Math.max(base,ground(a,b));
  frame.box(0,base-.64,0,5.14,1.39,3.52,0x8e8c82);
  for(let i=0;i<5;i++){
    const y=base+i*floor;
    frame.box(0,y+.05,0,4.94,.104,3.24,concrete);
    if(i===4)break;
    // Slabs shaded by the floor above read as hollow bays from street level.
    frame.box(0,y+.111,0,4.68,.032,3.06,0x645f52);
    frame.box(0,y+.266,-.82,4.63,.41,.058,0x443d36);
    frame.box(-.55,y+.27,-.18,1.16,.54,1.45,0x807e74);
    for(const z of [-1.42,0,1.42])for(const a of [-2.27,-1.15,0,1.15,2.27]){
      frame.box(a,y+.28,z,.144,.54,.155,0xb8ac98);
      if(i===3)site.box(a,y+.79,z,.042,.53,.047,0x754a2f);
    }
    if(i<2)for(const a of [1.71,.55,-1.68])site.box(a,y+.26,1.42,.96,.43,.12,0xb55d34);
    if(i===3)site.box(0,y+.035,1.63,4.96,.1,.08,orange);
  }
  for(let k=0;k<3;k++){
    site.box(1.27+k*.35,base+2.29,.51,.32,.25,.61,0xc87f4f);
    site.box(.35+k*.8,ground(.35+k*.8,2.18)+.155,2.18,.68,.32,.48,concrete);
  }
  // Hoarding follows the actual lot edges. The finished plot shares the entry.
  for(const sign of [-1,1])for(let i=0;i<16;i++){
    const a=(i-7.5)*.47, z=(i-7.5)*(depth-.3)/16;
    if(sign>0 || Math.abs(z)>1.05){
      site.box(sign*3.72,ground(sign*3.72,z)+.24,z,.076,.57,(depth-.3)/16,0x467693);
      garden.box(sign*3.72,ground(sign*3.72,z)+.12,z,.18,.33,(depth-.3)/16,0x4f6928);
    }
    const side=sign*(depth*.5-.15);
    site.box(a,ground(a,side)+.24,side,.46,.57,.077,i%3?0x42759a:0x60899e);
    garden.box(a,ground(a,side)+.12,side,.47,.31,.17,0x617b33);
  }
  // A paved entrance and planting replace the temporary site apron.
  for(let i=0;i<10;i++){
    const z=2.15+(depth/2-2.26)*i/9;
    garden.box(0,ground(0,z)+.055,z,1.28,.078,.21,0xd8cbb5);
    for(const sign of [-1,1]){
      const a=sign*(1.08+i*.239);
      garden.box(a,ground(a,z)+.121,z,.29,.26,.36,i%2?0x60772d:0x4e6623);
    }
  }
  for(const u of [-3.24,3.22])for(const z of [-1.51,.25,1.87]){
    garden.box(u,ground(u,z)+.19,z,.16,.52,.16,0x634d39);
    garden.box(u,ground(u,z)+.62,z,.55,.68,.59,0x668136,.52);
    garden.box(u,ground(u,z)+.99,z,.38,.38,.39,0x82962f,.85);
  }
  // A lattice tower with a counterweight, trolley and suspended cable.
  crane.group.position.set(-3.05,ground(-3.05,-1),-1);
  for(const dx of [-.156,.156])for(const dz of [-.156,.156])
    crane.box(dx,3.32,dz,.064,6.9,.064,orange);
  for(let i=0;i<16;i++){
    crane.box(0,.22+i*.413,.146,.062,.51,.054,orange,0,i%2?.66:-.66);
    crane.box(0,i*.413,0,.36,.041,.36,orange);
  }
  crane.box(0,5.67,0,.56,.49,.51,0xe0a537);
  (night ? crane.lit.box : crane.box)(.17,5.76,.24,.41,.28,.28,night ? 0xffe296 : 0x294554);
  for(const h of [6,6.28])crane.box(2.02,h,0,7.64,.063,.21,orange);
  for(let i=0;i<24;i++)crane.box(-1.64+.318*i,6.15,0,.049,.43,.055,orange,0,i%2?.85:-.85);
  crane.box(-1.38,5.87,0,.78,.47,.43,steel);
  crane.box(1.97,6.53,0,4.32,.029,.026,steel,0,-.157);
  crane.box(4.96,5.19,0,.028,1.66,.024,steel);
  crane.box(4.96,4.3,0,.125,.19,.129,orange);
  if(night){
    crane.lit.box(0,6.88,0,.16,.16,.16,0xff3a2a);
    crane.lit.box(5.78,6.18,0,.14,.14,.14,0xff3a2a);
  }
  // Complete the structure from the ground up without stretching the windows.
  const storeys=Array.from({length:12},(_,i)=>{
    const level=stage(),{box,lit}=level;
    level.group.position.y=base+i*floor;
    box(0,.264,0,4.99,.538,3.29,0xfff3d8);
    box(0,.048,0,5.15,.096,3.42,0xd9d4c6);
    for(const sign of [-1,1]){
      for(let j=0;j<8;j++){
        const a=(j-3.5)*.615;
        const balcony=j<2 || j>=6;
        const z=sign*(balcony?1.83:1.67);
        if(balcony)box(a,.25,z,.611,.49,.39,i<2?steel:0xb67546);
        const warm=night && ((i*7+j*13+(sign>0?3:0))%11<4);
        (warm ? lit.box : box)(a,.296,z+sign*(balcony?.2:.015),.455,.336,.052,
          warm ? ((i+j)%3 ? 0xffd27a : 0xffe8b0) : (i+j)%5?0x365772:0x8195a0);
        if(balcony){
          box(a,.026,z+sign*.16,.63,.078,.51,0xfff8e0);
          box(a,.116,z+sign*.39,.61,.15,.031,0x557183);
        }
      }
      for(let j=0;j<5;j++){
        const warm=night && ((i*5+j*11+(sign>0?2:0))%9<3);
        (warm ? lit.box : box)(sign*2.514,.3,(j-2)*.65,.062,.29,.34,warm ? 0xffd482 : 0x50657b);
      }
      box(sign*2.52,.28,.37,.11,.54,.44,0x9e6544);
    }
    box(0,.284,1.69,.69,.52,.09,steel);
    (night ? lit.box : box)(0,.31,1.75,.45,.33,.05,night ? 0xffe6a8 : 0x6a8ca1);
    if(!i)box(0,.55,2.02,1.67,.089,.87,0x4e5352);
    if(i===11){
      box(0,.56,0,5.29,.18,3.83,0xf6efdf);
      box(0,.67,0,5.02,.1,3.54,0x767b7d);
      box(.25,.93,-.4,1.68,.54,1.16,0xefe6d8);
      for(let k=0;k<3;k++)box(-1.77,.81,k*.55-.64,.48,.27,.42,0xb8beba);
    }
    level.finish();
    lit.finish();
    return level.group;
  });
  for(const batch of [frame,site,crane,garden]){batch.finish();batch.lit.finish();}
  return (amount:number,time:number)=>{
    const cleared=T.MathUtils.smoothstep(amount,0,.28);
    site.group.visible=cleared<.9;
    site.group.scale.y=1-cleared;
    crane.group.rotation.y=.18+.13*Math.sin(time*.47);
    crane.group.scale.setScalar(1-cleared);
    crane.group.visible=cleared<.99;
    garden.group.visible=amount>.38;
    garden.group.scale.y=T.MathUtils.smoothstep(amount,.38,.65);
    storeys.forEach((group,i)=>{
      const a=.12+i*.067;
      group.scale.y=T.MathUtils.smoothstep(amount,a,a+.14);
      group.visible=group.scale.y>.002;
    });
  };
}
