import type { Fleet } from './vehicles';
import type { structures } from './structures';

type Box=ReturnType<typeof structures>['box'];
type Point=[number,number];

// The long platform and the return stop share the actual wire alignment
// with the asphalt, including the tight turn back onto the boulevard.
export function terminus(loop:Point[],ground:(x:number,v:number)=>number,box:Box,vehicles:Fleet){
  const steel=0x536170, cable=0x424853;
  function section(a:Point,b:Point){
    const dx=b[0]-a[0],dv=b[1]-a[1],length=Math.hypot(dx,dv);
    const along=dx/length,forward=dv/length;
    const yaw=Math.atan2(dv,dx);
    const at=(t:number,offset=0):Point=>[a[0]+along*t+forward*offset,a[1]+forward*t-along*offset];
    // A positive offset is on the boarding side of the trolleybus.
    function bar(t:number,offset:number,y:number,w:number,h:number,d:number,color:number){
      const [x,v]=at(t,offset);
      const rise=ground(...at(t+w/2,offset))-ground(...at(t-w/2,offset));
      box(x,ground(x,v)+y,-v,Math.hypot(w,rise),h,d,color,yaw,Math.atan2(rise,w));
    }
    function post(t:number){
      bar(t,.53,.38,.044,.86,.044,steel);
      bar(t,.21,.77,.037,.032,.76,steel);
    }
    function bus(t:number){
      vehicles.trolley(...at(t),Math.atan2(dx,dv));
    }
    return {bar,post,bus,length};
  }
  for(let i=1;i<loop.length;i++){
    const {bar,post,length}=section(loop[i-1],loop[i]);
    for(const s of [-1,1])bar(length/2,s*.063,.745,length+.02,.014,.016,cable);
    if(i===1||i===6||i===11||i===15||i===19||i===22)post(0);
  }
  const platform=section(loop[11],loop[12]);
  platform.bar(2.8,.66,.036,5.57,.075,.51,0xd9cdb7);
  platform.post(2.78);
  platform.bus(1.08);
  platform.bus(3.09);
  // Glazed waiting shelter and blue stop flag on the inside of the loop.
  platform.bar(1.68,.84,.219,1.56,.35,.042,0x729198);
  for(const t of [.91,1.68,2.45])platform.bar(t,.83,.235,.042,.42,.05,steel);
  platform.bar(1.68,.699,.448,1.76,.064,.48,0x315b76);
  platform.bar(1.68,.7,.155,1.29,.05,.13,0x9a693f);
  platform.bar(3.79,.67,.28,.038,.57,.038,steel);
  platform.bar(3.79,.67,.56,.182,.23,.04,0x1c5fa9);
  platform.bar(3.79,.64,.56,.111,.136,.018,0xffffff);
  const exit=section(loop[18],loop[21]);
  exit.bus(1.65);
}
