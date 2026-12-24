export type XY=[number,number];
export type Field=[XY,XY,XY,XY];
export const mix=(a:XY,b:XY,t:number):XY=>[a[0]+t*(b[0]-a[0]),a[1]+t*(b[1]-a[1])];

// Both the terrain texture and the raised meshes use this one cadastral grid.
// The junctions follow the grade of the hill rather than the screen edges.
export function survey(compact:boolean):XY[][] {
  return compact ? [
    // Follow the avenue's west verge, leaving room for the farm track.
    [[-68,10],[-13,12],[-7,12],[-2.7,12],[.4,12],[61,11]],
    [[-66,27],[-14,25],[-7,26.8],[-3.05,27.2],[1.22,26],[61,29]],
    [[-66,41],[-14,39],[-9,35],[-4,37],[1.4,34],[60,42]],
    [[-66,49],[-22,50],[-13,47],[-6,49],[.5,45],[60,53]],
    [[-70,62],[-24,63],[-19,60],[-10,55.6],[-1.8,54.4],[60,65]],
  ] : [
    [[-68,10],[-20.5,12],[-9,11],[-3,12],[6.5,12],[66,12]],
    [[-68,31],[-20.5,33.2],[-11.5,33.4],[-5.8,28.8],[4.8,30.8],[66,28]],
    [[-67,51],[-25.5,49.5],[-14.2,47.6],[-2.0,46.0],[8.35,44.7],[66,41]],
    [[-68,62],[-29.5,58],[-17.5,59],[.2,54.5],[8.86,52.5],[66,61]],
    [[-71,77],[-32,72],[-20,74],[1,71],[12,74],[66,73]],
  ];
}
export function cell(grid:XY[][],i:number,j:number):Field {
  return [grid[j][i],grid[j][i+1],grid[j+1][i+1],grid[j+1][i]];
}
export function inset([a,b,c,d]:Field):Field {
  const at=(u:number,v:number)=>mix(mix(a,b,u),mix(d,c,u),v);
  return [at(.045,.045),at(.955,.045),at(.955,.955),at(.045,.955)];
}

