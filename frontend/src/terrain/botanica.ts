import * as T from 'three';
import map from './botanica.json';

type XY=[number,number];
type Ground=(u:number,v:number)=>number;
type Box=(x:number,y:number,z:number,w:number,h:number,d:number,color:number,yaw?:number)=>void;
const unit=.106;
const storey=.43;

// Footprints are encoded in metres in a coordinate frame aligned to Dacia.
// Wall UVs count bays and storeys so a long slab never stretches its windows.
function facades(parent:T.Group,night=false){
  const positions:number[]=[],tones:number[]=[],coords:number[]=[],indices:number[]=[];
  function vertex(x:number,y:number,v:number,u:number,t:number,color:T.Color,style:number){
    positions.push(x,y,-v);
    tones.push(color.r,color.g,color.b);
    coords.push(u,t,style);
  }
  function wall(a:XY,b:XY,base:number,top:number,levels:number,color:T.Color,style:number) {
    const n=positions.length/3;
    const width=Math.hypot(a[0]-b[0],a[1]-b[1]);
    const bays=Math.max(1,Math.round(width/(style===1?.344:.42)));
    const bottom=levels-(top-base)/storey;
    vertex(a[0],base,a[1],0,bottom,color,style);
    vertex(b[0],base,b[1],bays,bottom,color,style);
    vertex(b[0],top,b[1],bays,levels,color,style);
    vertex(a[0],top,a[1],0,levels,color,style);
    indices.push(n,n+1,n+2,n+2,n+3,n);
  }
  function building(points:XY[],y:number,levels:number,tint:number,style:number,basement=1.15) {
    const outline=points.map(([x,v])=>new T.Vector2(x,v));
    if(T.ShapeUtils.isClockWise(outline)) {
      points.reverse();outline.reverse();
    }
    const top=y+levels*storey;
    const color=new T.Color(tint);
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[(i+1)%points.length];
      wall(a,b,y-basement,top,levels,color,style);
    }
    const n=positions.length/3;
    const roof=new T.Color(style===1?0xb9ab98:0x8c8980);
    for(const [x,v] of points)vertex(x,top,v,0,0,roof,0);
    for(const [a,b,c] of T.ShapeUtils.triangulateShape(outline,[]))indices.push(n+a,n+b,n+c);
    return top;
  }
  function finish(){
    const geo=new T.BufferGeometry();
    geo.setAttribute('position',new T.Float32BufferAttribute(positions,3));
    geo.setAttribute('color',new T.Float32BufferAttribute(tones,3));
    geo.setAttribute('bay',new T.Float32BufferAttribute(coords,3));
    geo.setIndex(indices);
    geo.computeVertexNormals();
    const mat=new T.MeshLambertMaterial({vertexColors:true,side:T.DoubleSide});
    mat.onBeforeCompile=shader=>{
      shader.vertexShader='attribute vec3 bay; varying vec3 facade;\n'+shader.vertexShader.replace(
        '#include <begin_vertex>','#include <begin_vertex>\nfacade=bay;');
      shader.fragmentShader='varying vec3 facade;\n'+shader.fragmentShader.replace('#include <color_fragment>',`
        #include <color_fragment>
        vec3 winGlow=vec3(0.);
        if(facade.z>.5){
          vec2 tile=floor(facade.xy);
          vec2 st=fract(facade.xy);
          vec2 aa=min(vec2(.45),fwidth(facade.xy)*.5);
          float r=fract(52.982*fract(dot(tile,vec2(.06711056,.00583715))));
          float r2=fract(41.173*fract(dot(tile+vec2(17.,31.),vec2(.08123,.01137))));
          bool gate=facade.z<1.5;
          bool shop=facade.z>2.5;
          bool loggia=gate || mod(tile.x,5.)<1.5 || shop;
          float w=loggia?.475:.317;
          float h=shop?.394:loggia?.298:.254;
          vec2 window=1.-smoothstep(vec2(w,h)-aa,vec2(w,h)+aa,abs(st-vec2(.5,.57)));
          float mask=window.x*window.y;
          vec3 pane=mix(vec3(.032,.056,.079),vec3(.205,.284,.338),r);
          if(r>.968)pane=mix(pane,vec3(.76,.56,.32),.68);
          if(r<.14)pane*=.55;
          if(gate)pane+=vec3(.043,.048,.055);
          float mullion=1.-smoothstep(0.,.044+aa.x*.14,abs(st.x-.62));
          pane+=.17*mullion;
          vec3 plaster=diffuseColor.rgb;
          if(loggia && !gate && !shop)plaster*=.69+.24*r;
          if(st.y>.85)plaster*=.82;
          vec3 face=mix(plaster,pane,mask);
          if(facade.y<0.)face=plaster*.62;
          diffuseColor.rgb=face;
          ${night ? `
          if(facade.y>=0. && mask>.02){
            // Group pairs of horizontal bays into apartment rooms so lit windows
            // read as organic lived-in rooms rather than a uniform dot grid.
            vec2 room=vec2(floor(tile.x*.5),tile.y);
            float apt=fract(52.982*fract(dot(room,vec2(.06711056,.00583715))));
            float mixR=shop ? r : mix(apt,r,.32);
            float threshold=shop ? .14 : gate ? .68 : .73;
            if(mixR>threshold){
              float strength=smoothstep(threshold,1.,mixR);
              vec3 warm=mix(vec3(1.18,.72,.26),vec3(1.04,.88,.58),r2);
              vec3 cool=vec3(.52,.76,1.12);
              vec3 lamp=shop ? vec3(1.06,.92,.68) : (r2>.87 ? cool : warm);
              winGlow=lamp*mask*(shop ? 1.05 : .52+.72*strength)*(1.-.38*mullion);
            }
          }` : ''}
        }
      `).replace('#include <emissivemap_fragment>',`
        #include <emissivemap_fragment>
        totalEmissiveRadiance+=winGlow;
      `);
    };
    const mesh=new T.Mesh(geo,mat);
    mesh.castShadow=mesh.receiveShadow=true;
    parent.add(mesh);
  }
  return {building,finish};
}

// Three distinct runs on each side: the tall end facing the boulevard, the
// diagonal staircase, and a short return parallel to the road at the park.
function gates(model:ReturnType<typeof facades>,ground:Ground,box:Box,glow:Box,night:boolean){
  const stone=0xf8f6e9, terra=0xa65035, terraLight=0xc6744c, concrete=0xdcd8cc;
  for(const side of [-1,1]){
    const y=ground(side*8,0)+.065;
    const inner=6.45;
    const outer=9.98;
    const foot:XY[]=[[inner,-.64],[inner+.43,-1.13],[outer,-1.13],[outer,.33],[inner+.42,.33],[inner,.08]];
    const top=model.building(foot.map(([u,v])=>[side*u,v]),y,24,stone,1);
    // Stepped rooftop elevator penthouse, parapet cap and slim telecom masts.
    box(side*8.22,top+.19,.21,2.08,.39,1.02,0xb9afa0);
    box(side*8.22,top+.40,.21,2.16,.085,1.06,stone);
    box(side*7.28,top+.14,.28,.64,.26,.68,0xa69e92);
    box(side*8.75,top+.84,.35,.043,1.02,.043,0x74716c);
    box(side*7.65,top+.66,.12,.034,.72,.034,0x74716c);
    if(night){
      // Red aviation obstruction beacons on the twin 24-story tower masts
      // and warm architectural crown uplight accent along the belt band.
      glow(side*8.75,top+1.37,.35,.18,.18,.18,0xff3a2a);
      glow(side*7.65,top+1.04,.12,.13,.13,.13,0xff3a2a);
      glow(side*8.32,y+10.35*storey+.24,1.20,3.12,.06,.06,0xffd792);
    }
    // Iconic cantilevered white belt band at floors 10-11 and terracotta
    // vertical corner accent on the boulevard-facing chamfered head.
    const beltY=y+10.35*storey;
    box(side*8.32,beltY,1.18,3.26,.44,.22,stone);
    box(side*(inner-.04),beltY,.28,.22,.44,.88,stone);
    box(side*(inner+.19),beltY,.91,.84,.44,.22,stone,-side*.84);
    // Deep recessed lower corner loggia walls in warm terracotta (floors 1-10)
    // and slender upper vertical terracotta accent strip (floors 11-24).
    const lowerH=9.6*storey, upperH=13.1*storey;
    box(side*(inner+.06),y+lowerH/2+.22,.96,.22,lowerH,.24,terra);
    box(side*(inner+.24),y+10.8*storey+upperH/2,.91,.24,upperH,.11,terra,-side*.84);
    // Solid lower concrete base piers anchoring the tall head.
    for(const px of [inner+.2,7.73,9.72])
      box(side*px,y+.46,1.12,.34,.96,.24,concrete);
    for(let k=0;k<=24;k++){
      const b=y+k*storey;
      box(side*8.43,b,1.145,3.13,.098,.12,stone);
      box(side*inner,b,.27,.118,.094,.78,stone);
      box(side*(inner+.216),b,.885,.78,.098,.115,stone,-side*.84);
    }
    for(const x of [7.73,8.72,9.72])
      box(side*x,y+5.16,1.175,.11,10.31,.13,0xf6f3e5);

    const segment=(u:number,v:number,du:number,dv:number,floors:number,end=false)=>{
      const len=Math.hypot(du,dv);
      const nx=-dv/len*1.36,nv=du/len*1.36;
      const outline:XY[]=[[u,v],[u+du,v+dv],[u+du+nx,v+dv+nv],[u+nx,v+nv]];
      const top=model.building(outline.map(([a,b])=>[side*a,b]),y,floors,stone,1);
      const angle=side*Math.atan2(dv,du);
      const bar=(offset:number,height:number,w:number,h:number,d:number,tone:number)=>
        box(side*(u+du/2+nx*offset),height,-v-dv/2-nv*offset,w,h,d,tone,angle);
      bar(.76,top+.18,len-.02,.37,.62,terra);
      bar(.76,top+.37,len+.02,.06,.7,terraLight);
      bar(.37,top+.03,len,.12,1.04,stone);
      for(let k=0;k<=floors;k++)bar(0,y+k*storey,len+.025,.088,.1,stone);
      // Deeper projecting vertical precast shear-wall fins cast crisp shadows.
      const fins=end?5:2;
      for(let j=0;j<fins;j++){
        const t=j/fins;
        box(side*(u+du*t),y+floors*storey/2,-v-dv*t,.085,floors*storey,.16,stone,angle);
      }
    };
    for(let j=0;j<9;j++)segment(9.83+j*.52,-1.11-j*.52,.52,-.52,22-j);
    segment(14.51,-5.79,0,-3.26,13,true);
    for(let k=0;k<=13;k++)
      box(side*15.19,y+k*storey,9.06,1.39,.092,.11,stone);
  }
}

export function botanica(city:T.Group,ground:Ground,box:Box,
  plant:(u:number,v:number,r:number,tall?:boolean)=>void,glow:Box=box,night=false,treeDensity=1){
  const model=facades(city,night);
  gates(model,ground,box,glow,night);
  const occupied=new Set<number>();
  const key=(x:number,y:number)=>Math.round(x*2)+Math.round(y*2)*2048;
  function reserve(a:XY,b:XY,r:number){
    const steps=Math.ceil(Math.hypot(a[0]-b[0],a[1]-b[1])*2);
    for(let i=0;i<=steps;i++){
      const x=T.MathUtils.lerp(a[0],b[0],i/(steps||1)),y=T.MathUtils.lerp(a[1],b[1],i/(steps||1));
      for(let dx=-r;dx<=r;dx++)for(let dy=-r;dy<=r;dy++)
        occupied.add(key(x+dx/2,y+dy/2));
    }
  }
  let seed=207;
  const random=()=> (seed=seed*16807%2147483647)/2147483647;
  const palette=[0xe4ddd1,0xb9b5a8,0xe8e5d8,0xd8d4c7,0xf2e2c7,0xdac5aa,0xc9caca,0xebdcc8,0xe3d0bc];
  const unpack=(row:number[])=>{
    const points:XY[]=[];
    for(let j=1;j<row.length;j+=2)points.push([row[j]*unit,row[j+1]*unit]);
    return points;
  };
  for(const row of map.buildings){
    const points=unpack(row);
    const heights=points.map(p=>ground(...p));
    const base=heights.reduce((a,b)=>a+b,0)/heights.length;
    const floors=Math.max(1,row[0]);
    const [x,v]=points[0];
    const eastShowroom=floors<=3 && x>3.5 && x<11 && v>-14.5 && v<-2.5;
    const daciaAnnex=floors<=2 && Math.abs(x)<9 && v>0 && v<48;
    const shop=(floors<4 && x>3 && x<16 && v<0) || daciaAnnex;
    const color=eastShowroom?0x505961:shop?0xdee0dd:palette[Math.floor(random()*palette.length)];
    // The wooded strip above the pond replaces two isolated outbuildings.
    if(floors<=2 && points.every(([u,d])=>u>-47 && u<-41 && d>-13 && d<-6))continue;
    const top=model.building(points,base,floors,color,shop?3:2,base-Math.min(...heights)+.54);
    const cx=points.reduce((s,p)=>s+p[0],0)/points.length;
    const cv=points.reduce((s,p)=>s+p[1],0)/points.length;
    // Tall Botanica towers along Dacia carry brick-red/stone rooftop elevator
    // penthouses and telecom masts, matching the real skyline past the gates.
    if(floors>=14 && Math.abs(cx)<24 && cv>0 && cv<62){
      box(cx,top+.22,-cv,1.15,.44,.95,0x9d5841);
      box(cx,top+.46,-cv,1.22,.07,1.02,0xd8cfc2);
      box(cx+.32,top+.74,-cv-.15,.038,.78,.038,0x6e7377);
      if(night && floors>=16)glow(cx+.32,top+1.15,-cv-.15,.13,.13,.13,0xff3a2a);
    }
    for(let i=0;i<points.length;i++){
      const a=points[i],b=points[(i+1)%points.length];
      reserve(a,b,1);
      const dx=b[0]-a[0],dv=b[1]-a[1],length=Math.hypot(dx,dv);
      if(v>56 || length<1.55)continue;
      const angle=Math.atan2(dv,dx);
      const bar=(t:number,h:number,w:number,height:number,d:number,tone:number,off=0)=>
        box(a[0]+t*dx+dv/length*off,h,-a[1]-t*dv+dx/length*off,w,height,d,tone,angle);
      bar(.5,top+.045,length,.116,.11,floors>=14 && Math.abs(cx)<22 && cv>0 ? 0xa35a42 : color);
      if(shop){
        // Modern anthracite/glass showroom fascia in front of the East gate,
        // and postal-blue / pharmacy / commercial awnings along Dacia past it.
        const fascia=eastShowroom ? 0x2c343b
          : daciaAnnex && cx>0 && cv<12 ? 0x1a5fa8
          : daciaAnnex && cx<0 && cv<24 ? 0x3b6a56
          : 0x6a767a;
        bar(.5,top-.065,length+.05,.18,.22,fascia);
        if(eastShowroom && length>2.4){
          const sign=(t:number,h:number,w:number,height:number,d:number,tone:number)=>
            (night ? glow : box)(a[0]+t*dx,h,-a[1]-t*dv,w,height,d,tone,angle);
          sign(.32,top-.05,Math.min(length*.42,1.65),.095,.25,night ? 0xf2463a : 0xc63228);
          sign(.72,top-.05,Math.min(length*.28,1.1),.075,.25,night ? 0xfff7e2 : 0xf1efe8);
        }else if(daciaAnnex && cx>0 && cv<12){
          (night ? glow : box)(a[0]+.5*dx,top-.06,-a[1]-.5*dv,Math.min(length*.45,1.2),.065,.25,night ? 0xffd24a : 0xf2c138,angle);
        }
        bar(.5,base+.39,length,.055,.15,eastShowroom ? 0x8d979f : 0xcbd1d4);
      }else if(length>2.6 && floors>=5){
        for(let t=1;t<length-.46;t+=2.45){
          const balconyTone=floors>=14 && Math.abs(cx)<18 && cv>0 && random()<.45 ? 0xe5cfa1 : color;
          bar(t/length,base+floors*storey*.5,.65,floors*storey,.29,balconyTone,.085);
          for(let k=1;k<floors;k++){
            bar(t/length,base+(k+.54)*storey,.565,.236,.073,
              random()<.19?0x839196:0x49606e,.235);
          }
          bar(t/length,top+.11,.67,.22,.35,0xb4b1a5,-.21);
        }
      }
    }
  }
  // Continue the skyline behind the western tree line, beyond the
  // cropped neighbourhood. Stagger the blocks along the distant ridge.
  const west=map.buildings.map(row=>{
    const points=unpack(row);
    const xs=points.map(p=>p[0]),vs=points.map(p=>p[1]);
    return [Math.min(...xs),Math.max(...xs),Math.min(...vs),Math.max(...vs)];
  }).filter(([,x])=>x< -50);
  for(let row=0;row<5;row++)for(let j=0;j<12;j++){
    const x=-158+j*8.6+2.8*Math.sin(row*2+j*.64);
    const v=16+row*7+4.1*Math.sin(j*.57)+2.3*Math.cos(row*3+j);
    const width=2.5+2.45*random();
    const dz=(row%2?-1:1)*1.3;
    if(x> -68 || west.some(([a,b,c,d])=>x+width+1>a && x-1<b && v+4>c && v-2<d))continue;
    const floors=6+Math.round(11*random());
    const pts:XY[]=[[x,v],[x+width,v+dz],[x+width,v+dz+1.64],[x,v+1.64]];
    const top=model.building(pts,ground(x,v),floors,palette[j%palette.length],2);
    box(x+width/2,top+.14,-v-.8-dz/2,width*.45,.3,.78,0xa4a49b);
    pts.forEach((p,i)=>reserve(p,pts[(i+1)%4],2));
  }
  model.finish();
  // Canopy in courtyards, along secondary roads and on the approach.
  const westTrees=Math.round(2700*treeDensity);
  const cityTrees=Math.round(13700*treeDensity);
  for(let i=0;i<westTrees;i++){
    const u=-58-random()*108,v=4+random()*78;
    if(!occupied.has(key(u,v)))plant(u,v,.61+random()*1.19,random()<.025);
  }
  for(let i=0;i<cityTrees;i++){
    const u=random()*181-120,v=random()*99-24;
    if(Math.abs(u-.062*Math.max(v-42,0))<3.9 || occupied.has(key(u,v)))continue;
    if(v<2 && Math.abs(u)<17 && (v>-2 || u>0 || -u+v>7.4))continue;
    if(v<-10 && u>0 && u<17)continue;
    if(v<0 && u< -18 && v<-13)continue;
    plant(u,v,.29+random()**1.6*1.02,random()<.019);
  }
}
