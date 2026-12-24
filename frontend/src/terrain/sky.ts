import * as T from 'three';

// Thin, sunlit clouds drift over the ridge by day; in dark mode a blue-hour
// twilight sky with subtle stars and moonlit clouds matches the exact fog
// color at the skyline so distant hills and towers dissolve without a seam.
export function sky(time:{value:number},night=false,compact=false){
  const geometry=new T.BufferGeometry();
  geometry.setAttribute('position',new T.Float32BufferAttribute([-1,-1,0,3,-1,0,-1,3,0],3));
  const hStart=compact ? '.70' : '.805';
  const hEnd=compact ? '.98' : '1.05';
  const starStart=compact ? '.74' : '.81';
  const material=new T.ShaderMaterial({
    uniforms:{time},depthWrite:false,
    vertexShader:`
      varying vec2 coord;
      void main(){
        coord=position.xy*.5+.5;
        gl_Position=vec4(position.xy,1.,1.);
      }`,
    fragmentShader: night ? `
      varying vec2 coord;
      uniform float time;
      float hash(vec2 p) {
        vec3 a=fract(p.xyx*vec3(.1031,.11369,.13787));
        a+=dot(a,a.yzx+19.19);
        return fract((a.x+a.y)*a.z);
      }
      float noise(vec2 p){
        vec2 a=floor(p), b=fract(p);
        b=b*b*(3.-2.*b);
        return mix(mix(hash(a),hash(a+vec2(1.,0.)),b.x),
          mix(hash(a+vec2(0.,1.)),hash(a+vec2(1.)),b.x),b.y);
      }
      void main(){
        // Match scene.fog (0x111f3d) exactly up to the skyline so the terrain
        // edge and fogged distant towers vanish seamlessly into the deep night.
        float altitude=smoothstep(${hStart},${hEnd},coord.y);
        vec3 horizon=vec3(.06667,.12157,.23922);
        vec3 zenith=vec3(.02745,.06275,.14118);
        vec3 sky=mix(horizon,zenith,altitude);
        // Subtle moonlit clouds & crisp stars above the fogged horizon line.
        vec2 p=vec2(coord.x*5.5-time*.012,coord.y*16.+coord.x*1.2);
        float density=.55*noise(p)+.26*noise(p*2.2)+.13*noise(p*4.3)+.06*noise(p*9.1);
        float cloud=smoothstep(.50,.82,density)*altitude;
        vec2 cell=floor(coord*vec2(260.,160.));
        vec2 f=fract(coord*vec2(260.,160.))-.5;
        float h=hash(cell);
        float star=step(.989,h)*smoothstep(.36,.04,length(f));
        float twinkle=.64+.36*sin(time*1.7+h*62.8);
        sky+=vec3(.90,.95,1.)*star*twinkle*smoothstep(${starStart},.90,coord.y)*(1.-cloud*.85);
        sky=mix(sky,vec3(.14,.22,.39),.38*cloud);
        // Subtle 1-LSB dither prevents 8-bit banding in the smooth dark-blue sky.
        sky+=(hash(gl_FragCoord.xy)-.5)/255.;
        gl_FragColor=vec4(sky,1.);
      }` : `
      varying vec2 coord;
      uniform float time;
      float hash(vec2 p) {
        vec3 a=fract(p.xyx*vec3(.1031,.11369,.13787));
        a+=dot(a,a.yzx+19.19);
        return fract((a.x+a.y)*a.z);
      }
      float noise(vec2 p){
        vec2 a=floor(p), b=fract(p);
        b=b*b*(3.-2.*b);
        return mix(mix(hash(a),hash(a+vec2(1.,0.)),b.x),
          mix(hash(a+vec2(0.,1.)),hash(a+vec2(1.)),b.x),b.y);
      }
      void main(){
        float altitude=smoothstep(.798,1.07,coord.y);
        vec3 sky=mix(vec3(1.,.93725,.87059),vec3(.43,.69,.86),altitude);
        vec2 p=vec2(coord.x*6.-time*.016,coord.y*19.+coord.x*1.4);
        float density=.55*noise(p)+.26*noise(p*2.2)+.13*noise(p*4.3)+.06*noise(p*9.1);
        sky=mix(sky,vec3(1.,.988,.958),.73*altitude*smoothstep(.47,.79,density));
        gl_FragColor=vec4(sky,1.);
      }`
  });
  const mesh=new T.Mesh(geometry,material);
  mesh.frustumCulled=false;
  mesh.renderOrder=10;
  return mesh;
}
