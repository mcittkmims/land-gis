import { mix, type Field, type XY } from './fields';
import type { TownPlan } from './town';

// A continuous slope from the foreground to Valea Crucii. Keep the painted
// rows, vine posts and access track on the same lines as the wheat field.
export function phoneFarm(
  ctx:CanvasRenderingContext2D, plan:TownPlan, [a,b,c,d]:Field, vines:[XY,XY][],
  plant:(x:number,d:number,r:number,tall?:boolean)=>void, rand:()=>number,
) {
  const {compact,world}=plan;
  const size=compact ? 1.05 : 1.65;
  const offset=(p:XY,x:number,y:number):XY=>[p[0]+size*x,p[1]+size*y];
  const join=compact ? world(-5.6,-24.4) : world(-11.6,-21.9);
  const near=offset(b,compact ? .45 : .48,0), far=offset(c,compact ? .45 : .48,0);
  const foot=mix(near,far,-1.7);
  const bend=mix(far,join,compact ? .72 : .57);
  const hedge:XY=[compact?-22:-55,compact?51:60];

  ctx.save();
  ctx.lineCap='round';
  ctx.lineJoin='round';
  function stroke(color:string,width:number) {
    ctx.lineWidth=width;
    ctx.strokeStyle=color;
    ctx.stroke();
  }
  function strip(start:XY,end:XY,color:string,width:number){
    ctx.beginPath();
    ctx.moveTo(...start);
    ctx.lineTo(...end);
    stroke(color,width);
  }
  // Mown pasture continues past both sides of the frame. The lighter
  // alternating cuts follow the crossfall of the valley.
  ctx.fillStyle='#878e46';
  ctx.fillRect(-92,11,118,55);
  for(let i=0;i<175;i++){
    const y=11+i*.31;
    ctx.beginPath();
    ctx.moveTo(-80,y+6);
    ctx.quadraticCurveTo(-12,y+3.3,16,y-4);
    stroke(i%6===0?'#47582762':'#e9d97842',.13);
  }

  // Run the vineyard from the left foreground around the headland.
  // The front rows end behind the crop, leaving space for a tractor.
  function vineyard(left:XY,right:XY,backRight:XY,backLeft:XY,n:number) {
    for(let i=0;i<n;i++){
      const u=(i+.5)/n;
      const start=mix(left,right,u),end=mix(backLeft,backRight,u);
      strip(start,end,'#907345',.51);
      strip(start,end,'#424e258a',.33);
      vines.push([start,end]);
    }
  }
  const leftFoot=offset(mix(a,d,-1.3),-.55,0);
  const leftHead=offset(mix(a,d,compact?1.82:1.38),-.55,0);
  vineyard(offset(leftFoot,-11,0),leftFoot,leftHead,offset(leftHead,-12,2),compact?15:23);
  const backCorner=offset(bend,compact ? -.85 : -1.15,0);
  vineyard(
    offset(d,-.35,compact ? 1.05 : 1.2),
    offset(c,compact ? -.45 : -.55,compact ? 1.05 : 1.2),
    backCorner,leftHead,compact?8:18,
  );

  // The two wheel tracks turn towards the side street, well clear of Dacia.
  const laneWidth=compact ? .4 : .59;
  ctx.beginPath();
  ctx.moveTo(...foot);
  ctx.lineTo(...far);
  ctx.bezierCurveTo(
    ...offset(far,compact ? .2 : .35,compact ? 3.2 : 3),
    ...offset(join,compact ? .35 : 1.1,compact ? -3.2 : -3.8),
    ...join,
  );
  stroke('#606c35',laneWidth*1.55);
  stroke('#b99b69',laneWidth);
  stroke('#e7c994',laneWidth*.76);
  stroke('#978651',laneWidth*.26);

  const hedgeCount=compact ? 30 : 44;
  for(let i=0;i<hedgeCount;i++){
    const p=mix(hedge,bend,i/hedgeCount);
    plant(...offset(p,0,(compact ? .45 : 0)+rand()*.8),((compact ? .2 : .24)+rand()*(compact ? .22 : .29))*size,i%11===1 && (!compact || i<22));
  }
  for(let i=0;i<(compact ? 22 : 36);i++){
    const p=mix(far,join,rand());
    plant(...offset(p,(compact ? .95 : 1.15)+rand()*(compact ? .55 : .66),0),((compact ? .18 : .22)+rand()*(compact ? .26 : .38))*size,!compact && i%13===0);
  }
  // Keep a low windbreak behind the wheat on landscape; on portrait leave a clean headland.
  if(!compact)for(let i=0;i<10;i++){
    const p=mix(d,c,(i+.3)/10);
    plant(...offset(p,0,.65),size*(.17+rand()*.09));
  }
  for(let i=0;i<(compact ? 110 : 220);i++){
    const p=mix(hedge,compact ? bend : join,compact ? rand()*.88 : rand());
    const poplar=i%23===1 && !compact;
    plant(...offset(p,0,(compact ? .7 : 1)+rand()*(compact ? 2.4 : 5)),(.24+rand()*(poplar ? .19 : compact ? .34 : .5))*size,poplar);
  }
  ctx.restore();
}
