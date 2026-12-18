export const VERTEX = `
attribute vec2 a_pos; attribute float a_seed; uniform vec2 u_res; uniform float u_time,u_dpr,u_size; varying float v_seed; varying vec2 v_p;
void main(){ vec2 c=a_pos/u_res*2.0-1.0; gl_Position=vec4(c.x,-c.y,0.0,1.0);
  float tw=0.72+0.28*sin(u_time*1.7+a_seed*40.0);
  gl_PointSize=u_dpr*u_size*(0.6+1.7*fract(a_seed*7.13))*tw; v_seed=a_seed; v_p=a_pos; }`;

export const FRAGMENT = `
precision mediump float; uniform float u_ft,u_alpha,u_light; uniform vec4 u_ring; varying float v_seed; varying vec2 v_p;
void main(){ float r=length(gl_PointCoord-0.5); if(r>0.5) discard; float a=smoothstep(0.5,0.08,r);
  float h=fract(v_p.x*0.0012+v_p.y*0.0008+u_ft*0.045+v_seed*0.16);
  vec3 col=0.70+0.30*cos(6.2831*(h+vec3(0.0,0.33,0.67)));
  float k=1.0; if(u_ring.w>0.5){ k=distance(v_p,u_ring.xy)<u_ring.z?1.3:0.3; }
  col=mix(col,col*0.16+vec3(0.03,0.03,0.05),u_light);
  float o=a*u_alpha*k; gl_FragColor=vec4(col*o,o); }`;

const UNIFORMS = ['u_res', 'u_time', 'u_ft', 'u_dpr', 'u_size', 'u_alpha', 'u_light', 'u_ring'] as const;
export type Uniforms = Record<(typeof UNIFORMS)[number], WebGLUniformLocation | null>;

/** Compiles the point program and binds the two attribute buffers. Returns the buffer the frame loop rewrites. */
export function setupProgram(gl: WebGLRenderingContext, seeds: Float32Array, positions: Float32Array): { buf: WebGLBuffer | null; loc: Uniforms } {
  const sh = (type: number, src: string) => { const s = gl.createShader(type)!; gl.shaderSource(s, src); gl.compileShader(s); return s; };
  const prog = gl.createProgram()!;
  gl.attachShader(prog, sh(gl.VERTEX_SHADER, VERTEX));
  gl.attachShader(prog, sh(gl.FRAGMENT_SHADER, FRAGMENT));
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) console.error('miiror shader', gl.getProgramInfoLog(prog));
  gl.useProgram(prog);
  const sb = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, sb); gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  const ls = gl.getAttribLocation(prog, 'a_seed'); gl.enableVertexAttribArray(ls); gl.vertexAttribPointer(ls, 1, gl.FLOAT, false, 0, 0);
  const buf = gl.createBuffer(); gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
  const lp = gl.getAttribLocation(prog, 'a_pos'); gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 0, 0);
  const loc = {} as Uniforms;
  for (const u of UNIFORMS) loc[u] = gl.getUniformLocation(prog, u);
  gl.enable(gl.BLEND); gl.clearColor(0, 0, 0, 0);
  return { buf, loc };
}
