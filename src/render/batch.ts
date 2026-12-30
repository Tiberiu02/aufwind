/**
 * Draws many pieces that share one material with a handful of GL calls each. three.js sets up the
 * material once, for an empty stand-in; the pieces follow directly. With hundreds of pieces of
 * ground and forest in view this saves most of the time the processor spends on a picture.
 *
 * Shaders used here give their inputs fixed places, `layout(location = n) in ...`.
 */
import * as THREE from 'three';

/** What a piece needs on the card. */
export interface Part {
  vao: WebGLVertexArrayObject;
  buffers: WebGLBuffer[];
}

export interface Layout {
  location: number;
  size: number;
  type: 'float' | 'byte' | 'ubyte';
  normalized?: boolean;
  /** Advances once per instance. */
  instanced?: boolean;
  /** Bytes to skip at the start of the buffer. */
  offset?: number;
}

export class Batch {
  /** Goes into the scene; draws nothing itself. */
  readonly mesh: THREE.Mesh;
  readonly gl: WebGL2RenderingContext;
  private readonly places = new Map<WebGLProgram, Map<string, WebGLUniformLocation | null>>();
  private readonly units = new Map<WebGLProgram, Map<string, number>>();
  private program: WebGLProgram | null = null;
  private readonly saved: [number, WebGLTexture | null][] = [];

  /** @param draw called with the material ready to go, once per picture and pass */
  constructor(private readonly renderer: THREE.WebGLRenderer, material: THREE.Material, renderOrder: number, draw: (b: Batch, camera: THREE.Camera) => void) {
    const gl = (this.gl = renderer.getContext() as WebGL2RenderingContext), g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(new Float32Array(9), 3));
    g.setDrawRange(0, 0);
    this.mesh = new THREE.Mesh(g, material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = renderOrder;
    this.mesh.onAfterRender = (_r, _s, camera, _g, m) => {
      const p = (renderer.properties.get(m) as { currentProgram?: { program: WebGLProgram } }).currentProgram?.program;
      if (!p) return;
      this.program = p;
      const vao = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null; // the browser knows this one itself
      this.saved.length = 0;
      draw(this, camera);
      // leave everything as three.js believes it to be
      for (const [u, t] of this.saved) { gl.activeTexture(u); gl.bindTexture(gl.TEXTURE_2D, t); }
      // asking which unit was active would make Safari wait for the graphics card, so both are told
      renderer.state.activeTexture(gl.TEXTURE0);
      gl.activeTexture(gl.TEXTURE0);
      gl.bindVertexArray(vao);
    };
  }

  /** Where a uniform lives in the program at hand. */
  at(name: string): WebGLUniformLocation | null {
    let m = this.places.get(this.program!);
    if (!m) this.places.set(this.program!, (m = new Map()));
    let l = m.get(name);
    if (l === undefined) m.set(name, (l = this.gl.getUniformLocation(this.program!, name)));
    return l;
  }

  /** The texture unit three.js gave a sampler; remembers what is bound there. */
  unit(name: string): number {
    const { gl } = this, l = this.at(name);
    let m = this.units.get(this.program!);
    if (!m) this.units.set(this.program!, (m = new Map()));
    let u = m.get(name);
    // three.js hands units out in the same order every time; asking the card is slow, so once is enough.
    if (u === undefined) m.set(name, (u = gl.TEXTURE0 + (l ? (gl.getUniform(this.program!, l) as number) : 0)));
    gl.activeTexture(u);
    this.saved.push([u, gl.getParameter(gl.TEXTURE_BINDING_2D) as WebGLTexture | null]);
    return u;
  }

  /** The texture on the card behind a three.js texture. */
  handle(t: THREE.Texture): WebGLTexture | null {
    const p = this.renderer.properties.get(t) as { __webglTexture?: WebGLTexture };
    if (!p.__webglTexture) this.renderer.initTexture(t);
    return p.__webglTexture ?? null;
  }

  buffer(data: ArrayBufferView, element = false, dynamic = false): WebGLBuffer {
    const { gl } = this, b = gl.createBuffer()!, target = element ? gl.ELEMENT_ARRAY_BUFFER : gl.ARRAY_BUFFER;
    gl.bindBuffer(target, b);
    gl.bufferData(target, data, dynamic ? gl.DYNAMIC_DRAW : gl.STATIC_DRAW);
    return b;
  }

  /** Bundle buffers into a piece. Buffers in `own` go when the piece goes. */
  part(attributes: [WebGLBuffer, Layout][], index: WebGLBuffer | null, own: WebGLBuffer[]): Part {
    const { gl } = this, old = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null, vao = gl.createVertexArray()!;
    gl.bindVertexArray(vao);
    for (const [b, l] of attributes) {
      gl.bindBuffer(gl.ARRAY_BUFFER, b);
      gl.enableVertexAttribArray(l.location);
      gl.vertexAttribPointer(l.location, l.size, l.type === 'float' ? gl.FLOAT : l.type === 'byte' ? gl.BYTE : gl.UNSIGNED_BYTE, !!l.normalized, 0, l.offset ?? 0);
      if (l.instanced) gl.vertexAttribDivisor(l.location, 1);
    }
    if (index) gl.bindBuffer(gl.ELEMENT_ARRAY_BUFFER, index);
    gl.bindVertexArray(old);
    return { vao, buffers: own };
  }

  /** Runs `f` without disturbing the vertex array three.js has bound: needed around element buffers. */
  free<T>(f: () => T): T {
    const { gl } = this, old = gl.getParameter(gl.VERTEX_ARRAY_BINDING) as WebGLVertexArrayObject | null;
    gl.bindVertexArray(null);
    const r = f();
    gl.bindVertexArray(old);
    return r;
  }

  drop(p: Part) {
    this.gl.deleteVertexArray(p.vao);
    for (const b of p.buffers) this.gl.deleteBuffer(b);
  }

  /** The graphics card has forgotten everything, the places of the uniforms too. */
  renew() {
    this.places.clear();
    this.units.clear();
  }

  dispose() {
    this.mesh.removeFromParent();
    this.mesh.geometry.dispose();
  }
}
