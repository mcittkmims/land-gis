import * as T from 'three';
import { texWidth, texDepth, texNear } from './valley';
import { vegetation, type Tree } from './vegetation';
import { phoneFarm } from './phoneFarm';
import { buildTown, type TownPlan } from './town';

import { mix, survey, cell, inset, type XY, type Field } from './fields';
export type { Field } from './fields';
export type Crop='orchard'|'wheat';
export type Plot={field:Field;use:Crop|'housing'|'waterfront'};

function compactWheatCell(grid:XY[][]):Field {
  const [a,b,c,d]=cell(grid,3,0);
  return [mix(a,d,.57),mix(b,c,.57),c,d];
}

export function makePlots(plan:TownPlan):Plot[] {
  if(plan.phone){
    // One field facing the avenue. Its right edge also sets the bearing
    // of the track and the western edge sets the direction of the vines.
    const field:Field=plan.compact
      ? [plan.world(-9.2,-51),plan.world(-4.6,-51),plan.world(-4.4,-37),plan.world(-10.6,-37)]
      : [[-9,28.6],[5.2,30],[8.15,42],[-6.35,44]];
    return [{field:plan.lot,use:'housing'},{field,use:'wheat'}];
  }
  const g=survey(plan.compact);
  const plots:Plot[]=[
    {field:plan.lot,use:'housing'},
    {field:inset(cell(g,3,2)),use:'orchard'},
    {field:inset(cell(g,plan.compact?2:1,1)),use:'waterfront'},
  ];
  if(plan.compact){
    plots.push({field:inset(compactWheatCell(g)),use:'wheat'});
  }else{
    const [a,b,c,d]=cell(g,3,1);
    const back=mix(a,d,.61);
    plots.push({field:inset([a,mix(a,b,.81),mix(back,mix(b,c,.61),.81),back]),use:'wheat'});
  }
  return plots;
}

export function farmland(world:T.Group,plan:TownPlan,plots:Plot[]) {
  let seed=317;
  const rand=()=> (seed=seed*16807%2147483647)/2147483647;
  const canvas=document.createElement('canvas');
  canvas.width=plan.quality.groundW;
  canvas.height=plan.quality.groundH;
  const ctx=canvas.getContext('2d')!;
  ctx.setTransform(canvas.width/texWidth,0,0,-canvas.height/texDepth,canvas.width/2,canvas.height*(texDepth+texNear)/texDepth);
  ctx.fillStyle='#69723e';
  ctx.fillRect(-100,10,200,180);
  const path=(points:XY[])=>{
    ctx.beginPath();
    points.forEach(([x,d])=>ctx.lineTo(x,d));
  };
  const line=(color:string,w:number)=>{
    ctx.lineWidth=w;
    ctx.strokeStyle=color;
    ctx.stroke();
  };
  const patch=(field:Field,color:string)=>{
    path(field);
    ctx.closePath();
    ctx.fillStyle=color;
    ctx.fill();
  };
  const trees:Tree[]=[];
  const vines:[XY,XY][]=[];
  const reserved=(x:number,d:number,r:number)=>plots.some(({field})=>field.every(([a,b],i)=>{
      const [c,e]=field[(i+1)%4];
      return (c-a)*(d-b)-(e-b)*(x-a)>-(r*1.35+.18)*Math.hypot(c-a,e-b);
    }));
  const plant=(x:number,d:number,r:number,tall=false)=>{
    if(plan.contains(x,d) || plan.roads.close(...plan.local(x,d),r+.12) || reserved(x,d,r))return;
    if(plan.compact && x> (plan.phone ? -6.5 : -3) && x<3 && d>32 && d<55){
      r=Math.min(r,.36);
      tall=false;
    }else if(!plan.compact && x>3 && x<11 && d>29 && d<46){
      r=Math.min(r,.49);
      tall=false;
    }
    trees.push({x,d,r,tall});
  };
  if(plan.phone){
    const wheat=plots.find(plot=>plot.use==='wheat')!;
    phoneFarm(ctx,plan,wheat.field,vines,plant,rand);
  }else{
    const g=survey(plan.compact);
    const earth=['#8b9146','#a39952','#7b8840','#949a4c','#ae9754','#9b9154','#6f7b3c'];
    for(let j=0;j<g.length-1;j++)for(let i=0;i<g[j].length-1;i++){
      const [a,b,c,d]=cell(g,i,j);
      // On desktop keep each left-side parcel as one clear, readable land use
      // (open meadows in front, woodland behind the pond, one dedicated sunny
      // vineyard beside the orchard) instead of noisy fragmented strips.
      const desktop=!plan.compact;
      const woodland=desktop && i<=1 && j>=2;
      const desktopVine=desktop && i===2 && j===2;
      const n=desktop && i<=2 ? 1 : Math.max(1,Math.round((b[0]-a[0])/8));
      for(let k=0;k<n;k++){
        const l=k/n,r=(k+1)/n;
        const q:Field=[mix(a,b,l),mix(a,b,r),mix(d,c,r),mix(d,c,l)];
        const [p1,p2,p3,p4]=q;
        const vine=desktop
          ? desktopVine
          : !(i===3 && j===2) && (i===0 || (i===1 && j>1) || (j>1 && k%3===1));
        const fillTone=woodland ? '#5a6b33'
          : vine ? '#877840'
          : desktop && i===2 && j===1 ? '#879147'
          : desktop && i===1 && j===0 ? '#a89656'
          : desktop && i===2 && j===0 ? '#8c9449'
          : desktop && i===0 && j<=1 ? '#7d8840'
          : earth[Math.floor(rand()*earth.length)];
        patch(q,fillTone);
        if(woodland)continue;
        ctx.save();
        ctx.clip();
        const rows=vine ? (desktop ? 15 : 13) : (desktop ? 44 : 59);
        for(let row=0;row<rows;row++) {
          const t=(row+.5)/rows;
          const across=!vine && (desktop ? j===0 && i===1 : (i+j+k)%2===0);
          const p=across?mix(p1,p4,t):mix(p1,p2,t);
          const q2=across?mix(p2,p3,t):mix(p4,p3,t);
          const u=mix(p,q2,.045),v=mix(p,q2,.955);
          path([u,v]);
          line(vine?'#39471bbb':row%5?'#ffe59930':'#413c2338',vine?.3:.065);
          if(vine)vines.push([u,v]);
        }
        ctx.restore();
      }
    }
    // Paint any special meadow/verge patches before borders & smooth tracks so
    // the dirt roads always stay crisp and unbroken on top of adjacent fields.
    if(plan.compact){
      for(let j=0;j<3;j++){
        const a=g[j][4],b=g[j+1][4];
        patch([a,plan.world(-2.5,plan.local(...a)[1]),plan.world(-2.5,plan.local(...b)[1]),b],'#67733b');
      }
    }else{
      const [a,b,c,d]=cell(g,3,1);
      const back=mix(a,d,.61),far=mix(b,c,.61);
      patch([back,far,c,d],'#98a254');
    }
    // Draw subtle parcel borders first, then smooth continuous farm tracks
    // layered by material so bends flow organically and crossroads merge
    // seamlessly without dark seams cutting across intersections.
    const smoothPath=(pts:XY[])=>{
      ctx.beginPath();
      ctx.moveTo(...pts[0]);
      if(pts.length===2){
        ctx.lineTo(...pts[1]);
        return;
      }
      for(let k=1;k<pts.length-1;k++){
        const mid=mix(pts[k],pts[k+1],.5);
        ctx.quadraticCurveTo(...pts[k],...mid);
      }
      ctx.lineTo(...pts[pts.length-1]);
    };
    const seam=(a:XY,b:XY)=>{
      path([a,b]);
      line('#525e2e',.28);
    };
    ctx.save();
    ctx.lineCap='round';
    ctx.lineJoin='round';
    for(let i=0;i<g[0].length;i++)for(let j=0;j<g.length;j++){
      if(j && i!==2 && i!==4){
        if(!plan.compact && i===1 && j>=2)continue;
        seam(g[j-1][i],g[j][i]);
      }
      if(i && j!==2){
        if(!plan.compact && j===3 && i<=2)continue;
        seam(g[j][i-1],g[j][i]);
      }
    }
    if(plan.compact){
      const [frontLeft,frontRight]=compactWheatCell(g);
      seam(frontLeft,frontRight);
    }else{
      const [a,b,c,d]=cell(g,3,1);
      const back=mix(a,d,.61),far=mix(b,c,.61);
      seam(back,far);
      seam(mix(a,b,.81),mix(back,far,.81));
    }
    const tracks:XY[][]=[
      g.map(row=>row[2]),
      g.map(row=>row[4]),
      g[2],
    ];
    for(const [color,width] of [
      ['#4b5727',.86],
      ['#ae925d',.56],
      ['#dbb880',.41],
      ['#9e9154',.12],
    ] as const){
      for(const pts of tracks){
        smoothPath(pts);
        line(color,width);
      }
    }
    ctx.restore();
    // Cohesive woodland groves behind the pond and along the far hillside ridge,
    // keeping the foreground meadows and dedicated vineyard clean and legible.
    const groves=plan.compact ? [
      [-35,52,9,7],[-23,63,7,12],[-14,51,5,5],[-3,64,4,8],[10,54,2.7,9],
      [6,34,1,4],[-9,36,2,3],[-49,71,8,7],[39,43,4,7],
    ] : [
      [-36,56,11,9],[-23,62,8,10],[-49,70,10,8],[-12,67,6,6],[-1,66,5,6],
      [10,54,2.5,8],[39,43,4,7],
    ];
    for(const [cx,cd,width,length] of groves){
      for(let i=0;i<width*length*2.6;i++){
        const a=rand()*Math.PI*2,r=rand()**.65;
        const x=cx+Math.cos(a)*width*r, d=cd+Math.sin(a)*length*r;
        plant(x,d,.37+rand()**2*1.05,rand()<.035);
      }
    }
    for(let i=0;i<5;i++){
      // Keep the vineyard & meadow sightline open on desktop; keep the wooded
      // left border and far east verge lush.
      if(!plan.compact && (i===2 || i===3))continue;
      const a=g[2][i],b=g[2][i+1];
      const count=!plan.compact && i===1 ? 10 : 26;
      for(let k=0;k<count;k++){
        const [x,d]=mix(a,b,rand());
        if(Math.sin(x*1.6)+rand()>.78)plant(x,d+1.29+rand(),.22+rand()*.84,rand()<.13);
      }
    }
    if(plan.compact){
      for(let j=0;j<3;j++){
        const a=g[j][4],b=g[j+1][4];
        for(let k=0;k<27;k++){
          const [x,d]=mix(a,b,rand());
          plant(x+.4+rand()*.85,d,.22+rand()*.36,k%10===1);
        }
      }
    }else{
      for(let j=0;j<26;j++){
        const [x,d]=mix(g[1][4],g[2][4],rand());
        plant(x+.72+rand()*1.1,d,.23+rand()*.64,j%13===0);
      }
      const [a,b,c,d]=cell(g,3,1);
      const back=mix(a,d,.61),far=mix(b,c,.61);
      for(let i=0;i<13;i++){
        const [x,d]=mix(back,far,(i+.5)/13);
        plant(x,d+1.01,.24+rand()*.19);
      }
    }
  }
  const colors={wheat:'#b48432',waterfront:'#586d37',orchard:'#858a40',housing:'#aaaa5a'};
  for(const {field,use} of plots) {
    patch(field,colors[use]);
    ctx.save();
    ctx.clip();
    const [a,b,c,d]=field;
    if(use==='housing'||use==='waterfront'){ctx.restore();continue;}
    const n=use==='wheat'?66:5;
    for(let i=0;i<n;i++) {
      const t=(i+.5)/n;
      const p=mix(a,b,t),q=mix(d,c,t);
      path([p,q]);
      line(i%2?'#79642855':'#f8df8644',.084);
      if(use==='orchard' && i>0){
        for(let k=0;k<6;k++){
          const [x,d]=mix(p,q,(k+.5)/6);
          ctx.beginPath();
          ctx.ellipse(x+.34,d-.18,.66,.34,-.4,0,Math.PI*2);
          ctx.fillStyle='#1926138a';
          ctx.fill();
        }
      }
    }
    ctx.restore();
  }
  const {traffic,dispose}=buildTown(world,ctx,plan,(x,d,r,tall=false)=>{
    if(!reserved(x,d,r))trees.push({x,d,r,tall});
  });
  vegetation(world,ctx,trees,vines,plan,(x,d)=>plan.contains(x,d) || reserved(x,d,.22),plan.night);
  const map=new T.CanvasTexture(canvas);
  map.colorSpace=T.SRGBColorSpace;
  map.anisotropy=plan.quality.anisotropy;
  return {map,traffic,dispose};
}
