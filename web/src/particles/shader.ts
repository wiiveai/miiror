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

export interface Program { buf: WebGLBuffer; loc: Uniforms }

/**
 * Compiles the point program and binds the two attribute buffers. Returns the buffer the frame loop rewrites.
 * Null when a shader won't compile, the program won't link or the context is already lost.
 * The caller then draws the still fallback, so nothing is logged and nothing throws.
 */
export function setupProgram(gl: WebGLRenderingContext, seeds: Float32Array, positions: Float32Array): Program | null {
  const prog = gl.createProgram();
  if (!prog) return null;
  for (const [type, src] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const s = gl.createShader(type);
    if (!s) return null;
    gl.shaderSource(s, src); gl.compileShader(s);
    if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) return null;
    gl.attachShader(prog, s);
  }
  gl.linkProgram(prog);
  if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) return null;
  gl.useProgram(prog);
  const ls = gl.getAttribLocation(prog, 'a_seed'), lp = gl.getAttribLocation(prog, 'a_pos');
  const sb = gl.createBuffer(), buf = gl.createBuffer();
  if (ls < 0 || lp < 0 || !sb || !buf) return null;
  gl.bindBuffer(gl.ARRAY_BUFFER, sb); gl.bufferData(gl.ARRAY_BUFFER, seeds, gl.STATIC_DRAW);
  gl.enableVertexAttribArray(ls); gl.vertexAttribPointer(ls, 1, gl.FLOAT, false, 0, 0);
  gl.bindBuffer(gl.ARRAY_BUFFER, buf); gl.bufferData(gl.ARRAY_BUFFER, positions, gl.DYNAMIC_DRAW);
  gl.enableVertexAttribArray(lp); gl.vertexAttribPointer(lp, 2, gl.FLOAT, false, 0, 0);
  const loc = {} as Uniforms;
  for (const u of UNIFORMS) loc[u] = gl.getUniformLocation(prog, u);
  gl.enable(gl.BLEND); gl.clearColor(0, 0, 0, 0);
  return gl.isContextLost() ? null : { buf, loc };
}
