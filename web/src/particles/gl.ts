import { setupProgram, type Program } from './shader';

export interface Gl extends Program { gl: WebGLRenderingContext }

/**
 * Asks for WebGL and builds the point program. Null for every way that can fail:
 * no WebGL, a blocklisted driver, a context lost at birth, a shader that won't compile or link, or a browser that throws.
 */
export function openGl(cv: HTMLCanvasElement, seeds: Float32Array, positions: Float32Array): Gl | null {
  try {
    const gl = cv.getContext('webgl', { premultipliedAlpha: true, alpha: true, antialias: false });
    if (!gl || gl.isContextLost()) return null;
    const program = setupProgram(gl, seeds, positions);
    return program && { gl, ...program };
  } catch {
    return null;
  }
}

/**
 * Tells the caller when the context goes and when it's back.
 * preventDefault on the loss is what lets the browser restore it at all.
 */
export function watchContext(cv: HTMLCanvasElement, onLost: () => void, onRestored: () => void): void {
  cv.addEventListener('webglcontextlost', (e) => { e.preventDefault(); onLost(); });
  cv.addEventListener('webglcontextrestored', onRestored);
}
