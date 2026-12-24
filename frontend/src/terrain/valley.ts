import * as T from 'three';
import grid from './dacia-height.json';

const { smoothstep, lerp } = T.MathUtils;

// The city uses Mapzen heights sampled every 40 m along and across Dacia.
// The foreground uses a continuous grade shared by the road and fields.
export const texWidth=188,texDepth=156,texNear=14;
export function terrain(local:(x:number,d:number)=>[number,number],scale:number) {
  const sample=(u:number,v:number)=>{
    const a=T.MathUtils.clamp(40+u/4.24,0,grid[0].length-1.001);
    const b=T.MathUtils.clamp(25+v/4.24,0,grid.length-1.001);
    const i=Math.floor(a),j=Math.floor(b);
    const row=(r:number)=>lerp(grid[r][i],grid[r][i+1],a-i);
    return lerp(row(j),row(j+1),b-j);
  };
  // v increases into Chișinău and positive u goes right, viewed from
  // the airport. Work in street coordinates until the final world transform.
  const crossing=-26.5;
  const floor=5.18-4.38*scale;
  const downhill=lerp(.205,.29,T.MathUtils.clamp((scale-.404)/(1-.404),0,1));
  const crossfall=.044;
  const court=.94;

  function district(u:number,v:number){
    // Level entire blocks, including their pavements. The curved shops,
    // their courtyard and the right gate stand on the same terrace.
    const west=1-smoothstep(u,-4,4);
    const bottom=Math.max(court+.49*west,-u*crossfall-.14);
    if(v>=crossing){
      return bottom+.28*west*smoothstep(v,crossing,-18.45);
    }

    // Ease the original plane tangentially into the valley floor. Compute
    // the length from the two heights so the fields never roll back uphill.
    // Beyond the trolley loop the outer housing block starts earlier.
    const lead=3.94*smoothstep(u,22,35);
    const run=Math.max(0,crossing-v-lead);
    const bend=2*(2.5-lead+(bottom+u*crossfall)/downhill);
    if(run>=bend)return (run+lead-2.5)*downhill-u*crossfall;
    return bottom+downhill*run*run/(2*bend);
  }

  // The depot stands halfway down the approach beside the trolley loop.
  // Compress the height range of its footprint into a level apron and
  // taper the cut and fill above and below it without reversing the grade.
  const lower=district(13.4,-35.35),upper=district(9.25,-39.4);
  const apron=district(8.3,-37.74);
  function approach(u:number,v:number){
    const h=district(u,v);
    if(u<4 || u>22 || v>=crossing)return h;
    // Widen the verge away from the end of the boarding platform.
    const inside=Math.max(4,8.3-1.3*Math.sqrt(Math.abs(v+37.74)));
    const width=smoothstep(u,inside,9.25)*(1-smoothstep(u,13.4,22));
    const blend=smoothstep(h,court,lower)*(1-smoothstep(h,upper,upper+6*downhill));
    return lerp(h,apron,width*blend);
  }
  function elevation(x:number,d:number){
    const [u,v]=local(x,d);
    const town=approach(u,v);
    if(v<17)return floor+scale*town;
    // Anchor the measured relief to the new gate elevation so the
    // skyline keeps its position relative to the two wings.
    const meters=sample(u,v);
    const west=smoothstep(-u,61,115)*smoothstep(v,-5,28);
    const city=1.68+(meters-109)*.105+west*2.1;
    return floor+scale*lerp(town,city,smoothstep(v,17,58));
  }
  const point=(x:number,d:number,lift=0)=>new T.Vector3(x,elevation(x,d)+lift,-d);
  return {elevation,point};
}
export type Terrain=ReturnType<typeof terrain>;

export function landscape(
  map: T.Texture,
  time: {value:number},
  {elevation}:Terrain,
  night=false,
  rows=220,
  cols=300,
  fogCenter=19.4,
  compact=false,
  carve?: (x:number,d:number,y:number)=>number,
) {
  const verts = (rows + 1) * (cols + 1);
  const positions = new Float32Array(verts * 3);
  const uv = new Float32Array(verts * 2);
  const colors = new Float32Array(verts * 3);
  const index = new Uint32Array(rows * cols * 6);
  const haze = new T.Color(night ? 0x17294d : 0x879b98);
  const tint = new T.Color();
  const rowStep = 220 / rows;
  const leftW = compact ? .65 : .92;
  const rightW = compact ? .65 : .35;
  let pOff = 0, uOff = 0, cOff = 0, iOff = 0;
  for (let j = 0; j <= rows; j++) {
    const jd = j * rowStep;
    const d = 13.7 + jd * .62 + Math.max(0, jd - 130) ** 2 * .022;
    const span = 1.6 * d + 21;
    for (let i = 0; i <= cols; i++) {
      const u = i / cols * 2 - 1;
      const x = span * u * (.69 + .31 * u * u);
      const dx = x - fogCenter;
      const wx = dx < 0 ? leftW : rightW;
      tint.setRGB(1, 1, 1).lerp(haze, smoothstep(Math.hypot(dx * wx, d), 102, 198));
      const baseY = elevation(x, d);
      positions[pOff++] = x;
      positions[pOff++] = carve ? carve(x, d, baseY) : baseY;
      positions[pOff++] = -d;
      colors[cOff++] = tint.r;
      colors[cOff++] = tint.g;
      colors[cOff++] = tint.b;
      uv[uOff++] = .5 + x / texWidth;
      uv[uOff++] = (d - texNear) / texDepth;
      const k = j * (cols + 1) + i;
      if (i && j) {
        index[iOff++] = k - cols - 2;
        index[iOff++] = k - cols - 1;
        index[iOff++] = k;
        index[iOff++] = k - cols - 2;
        index[iOff++] = k;
        index[iOff++] = k - 1;
      }
    }
  }
  const geo = new T.BufferGeometry();
  geo.setAttribute('position', new T.BufferAttribute(positions, 3));
  geo.setAttribute('uv', new T.BufferAttribute(uv, 2));
  geo.setIndex(new T.BufferAttribute(index, 1));
  geo.computeVertexNormals();
  geo.setAttribute('color', new T.BufferAttribute(colors, 3));
  // Cloud shadows pass over the hills in world space, independent of the camera.
  const material = new T.MeshLambertMaterial({map,vertexColors:true});
  const edgeTint = night ? 'vec3(.078,.112,.118)' : 'vec3(.105,.154,.061)';
  material.onBeforeCompile = shader => {
    shader.uniforms.uTime = time;
    shader.fragmentShader = shader.fragmentShader.replace(
      '#include <map_fragment>',
      `#include <map_fragment>
       float margin=min(0.5-abs(vMapUv.x-.5),1.-vMapUv.y);
       diffuseColor.rgb=mix(${edgeTint},diffuseColor.rgb,smoothstep(0.,.04,margin));
       vec2 pixel = vMapUv * vec2(6800.,5100.);
       vec3 c = fract(vec3(floor(pixel).xyx)*vec3(.1031,.1030,.0973));
       c += dot(c,c.yzx+33.33);
       float speck = fract((c.x+c.y)*c.z)-.5;
       float variation = sin(pixel.x*.04+sin(pixel.y*.08))*sin(pixel.y*.026+cos(pixel.x*.11));
       diffuseColor.rgb *= 1.+.37*speck+.105*variation;
      `
    );
    shader.vertexShader = 'uniform float uTime;\n' + shader.vertexShader.replace(
      '#include <color_vertex>',
      `#include <color_vertex>
        float u = position.x*.083 + uTime*.115;
        float v = position.z*.136 + uTime*.067;
        float cloudShade = sin(u + .68*sin(v)) * cos(v + .34*sin(u*1.3));
        vColor.rgb *= ${night ? '1.01 - .22' : '1.02 - .36'}*smoothstep(.03,1.,cloudShade);
      `
    );
  };
  return new T.Mesh(geo, material);
}

