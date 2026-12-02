/**
 * A ring of clear ice. It bends what is behind it, and splits the light as ice does:
 * red bends least and lies inside, blue lies outside. Where the light is even, only its edges have colour.
 */
export interface Ring {
  x: number
  y: number
  r: number
  /** Thickness of the ice, as a radius. */
  t: number
  /** Half of the opening, in radians. 0 is closed. */
  gap: number
  angle: number
  alpha: number
  /** 0: clear, 1: old (amber). */
  old: number
  tiltX: number
  tiltY: number
}

const VERT = `#version 300 es
in vec2 a; void main(){ gl_Position = vec4(a, 0., 1.); }`

const FRAG = `#version 300 es
precision highp float;
uniform vec2 uRes; uniform float uDpr, uTime, uScroll;
uniform vec2 uC; uniform float uR, uT, uGap, uAng, uAlpha, uOld; uniform vec2 uTilt;
uniform sampler2D uTex; uniform vec4 uTexRect; uniform vec3 uGround;
out vec4 o;

float smin(float a, float b, float k){ float h = max(k - abs(a - b), 0.) / max(k, 1e-4); return min(a, b) - h*h*k*.25; }
float field(vec2 p){
  float a = atan(p.y, p.x);
  float R = uR * (1. + .006*sin(3.*a + uTime*.55) + .004*sin(5.*a - uTime*.4));
  float arc = abs(length(p) - R);
  if (uGap < .004) return arc;
  float d = abs(atan(sin(a - uAng), cos(a - uAng)));
  if (d >= uGap) return arc;
  vec2 c1 = R*vec2(cos(uAng + uGap), sin(uAng + uGap)), c2 = R*vec2(cos(uAng - uGap), sin(uAng - uGap));
  return smin(length(p - c1), length(p - c2), min(uT*1.15, R*sin(uGap)*1.6));
}
vec3 behind(vec2 p){
  vec2 q = (p + vec2(0., uScroll) - uTexRect.xy) / uTexRect.zw;
  if (q.x < 0. || q.y < 0. || q.x > 1. || q.y > 1.) return uGround;
  vec4 t = texture(uTex, q);
  return mix(uGround, t.rgb, t.a);
}
vec3 spectrum(float x){ // 0 red .. 1 violet
  return clamp(vec3(1.35*exp(-pow((x-.06)/.27,2.)) + .42*exp(-pow((x-1.)/.16,2.)), 1.1*exp(-pow((x-.42)/.25,2.)), 1.25*exp(-pow((x-.8)/.26,2.))), 0., 1.5);
}
void main(){
  vec2 px = vec2(gl_FragCoord.x, uRes.y - gl_FragCoord.y) / uDpr;
  vec2 p = px - uC;
  p /= vec2(1. - abs(uTilt.x)*.16, 1. - abs(uTilt.y)*.16);
  float d = field(p), x = d / uT;
  float len = length(p), side = clamp((len - uR)/uT, -1., 1.);
  vec3 col = vec3(0.); float A = 0.;

  // The halo in the air: sharp and red inside, soft and blue outside
  float ha = (len - uR*1.0)/(uR*.5);
  if (ha > 0. && ha < 1.){
    vec3 s = spectrum(ha);
    float k = smoothstep(0., .12, ha)*pow(1. - ha, 1.6)*.11*(1. - uOld*.7);
    col += s*k; A += k*.62;
  }
  // Its shadow, with the light it gathers in the middle
  float sh = field(p - vec2(0., uT*.9));
  float shadow = exp(-pow(max(sh - uT*.55, 0.)/(uT*.75), 1.2))*.15;
  if (x >= 1.){ col = mix(col, vec3(.16,.2,.34)*shadow, shadow); A = A + shadow*(1. - A); }

  float aa = 1.2/uT;
  float m = 1. - smoothstep(1. - aa, 1. + aa, x);
  if (m > 0.){
    float xc = min(x, .999), h = sqrt(1. - xc*xc);
    vec2 e = vec2(1.2, 0.);
    vec2 g = vec2(field(p + e.xy) - field(p - e.xy), field(p + e.yx) - field(p - e.yx));
    g = normalize(g + 1e-5);
    vec3 n = normalize(vec3(g*xc + uTilt*.18, h + .06));
    vec3 sum = vec3(0.), w = vec3(0.);
    const int N = 12;
    for (int i = 0; i < N; i++){
      float f = (float(i) + .5)/float(N);
      float ior = mix(1.2, 1.42, f);
      vec3 r = refract(vec3(0., 0., -1.), n, 1./ior);
      vec2 off = r.xy / max(-r.z, .2) * (h + .55) * uT * 1.35;
      vec3 s = spectrum(f);
      sum += behind(px + off)*s; w += s;
    }
    vec3 c = sum / w;
    float edge = pow(xc, 3.2), fres = pow(1. - h, 2.6);
    // Thin light along the rim, in the order of a halo
    float band = .5 + .5*side;
    vec3 film = spectrum(clamp(band*.92 + .04 + .05*sin(atan(p.y,p.x)*2. + uTime*.3), 0., 1.));
    film = mix(film, vec3(1.,.66,.1), uOld*.9);
    c = mix(c, c*vec3(.9,.93,.98), .25 + .3*edge);
    c = mix(c, film, edge*mix(.3, .6, uOld));
    c *= 1. - .26*smoothstep(.78, 1., xc);
    vec3 l1 = normalize(vec3(-.5 + uTilt.x*.4, -.75 + uTilt.y*.4, .62)), l2 = normalize(vec3(.62, .58, .5));
    float s1 = pow(max(dot(n, l1), 0.), 46.), s2 = pow(max(dot(n, l2), 0.), 22.);
    float sweep = pow(max(dot(n, normalize(vec3(cos(uTime*.22), sin(uTime*.22), .9))), 0.), 90.);
    c += s1*1.05 + s2*vec3(.5,.62,.9)*.42 + sweep*.35 + fres*.16;
    c = mix(c, c*vec3(1.06,.88,.58) + vec3(.03,.015,0.), uOld*.42);
    col = mix(col, c, m); A = mix(A, 1., m);
  }
  o = vec4(col, A)*uAlpha;
}`

export class Ice {
  readonly ring: Ring = { x: 0, y: 0, r: 200, t: 40, gap: 0, angle: -0.6, alpha: 0, old: 0, tiltX: 0, tiltY: 0 }
  private gl: WebGL2RenderingContext
  private u: Record<string, WebGLUniformLocation | null> = {}
  private dpr = 1
  private rect = [0, 0, 1, 1]
  private ground = [0.925, 0.945, 0.97]
  private drawn = false

  static make(canvas: HTMLCanvasElement): Ice | null {
    const gl = canvas.getContext('webgl2', { alpha: true, premultipliedAlpha: true, antialias: false, powerPreference: 'low-power' })
    if (!gl) return null
    try {
      return new Ice(canvas, gl)
    } catch {
      return null
    }
  }

  private constructor(private canvas: HTMLCanvasElement, gl: WebGL2RenderingContext) {
    this.gl = gl
    const part = (type: number, src: string): WebGLShader => {
      const s = gl.createShader(type)!
      gl.shaderSource(s, src)
      gl.compileShader(s)
      if (!gl.getShaderParameter(s, gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(s) ?? 'shader')
      return s
    }
    const prog = gl.createProgram()!
    gl.attachShader(prog, part(gl.VERTEX_SHADER, VERT))
    gl.attachShader(prog, part(gl.FRAGMENT_SHADER, FRAG))
    gl.bindAttribLocation(prog, 0, 'a')
    gl.linkProgram(prog)
    if (!gl.getProgramParameter(prog, gl.LINK_STATUS)) throw new Error('link')
    gl.useProgram(prog)
    for (const n of ['uRes', 'uDpr', 'uTime', 'uScroll', 'uC', 'uR', 'uT', 'uGap', 'uAng', 'uAlpha', 'uOld', 'uTilt', 'uTexRect', 'uGround']) this.u[n] = gl.getUniformLocation(prog, n)
    gl.bindBuffer(gl.ARRAY_BUFFER, gl.createBuffer())
    gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([-1, -1, 3, -1, -1, 3]), gl.STATIC_DRAW)
    gl.enableVertexAttribArray(0)
    gl.vertexAttribPointer(0, 2, gl.FLOAT, false, 0, 0)
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture())
    for (const [k, v] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]] as const) gl.texParameteri(gl.TEXTURE_2D, k, v)
    gl.enable(gl.SCISSOR_TEST)
  }

  resize(): void {
    this.dpr = Math.min(window.devicePixelRatio || 1, 2)
    this.canvas.width = Math.round(innerWidth * this.dpr)
    this.canvas.height = Math.round(innerHeight * this.dpr)
    this.gl.viewport(0, 0, this.canvas.width, this.canvas.height)
  }

  /** What lies behind the ring: these elements' words, as they are set on the page. */
  paint(elements: HTMLElement[]): void {
    const boxes = elements.map((e) => e.getBoundingClientRect())
    if (!boxes.length) return
    const pad = 60
    const left = Math.min(...boxes.map((b) => b.left)) - pad
    const top = Math.min(...boxes.map((b) => b.top)) + scrollY - pad
    const w = Math.max(...boxes.map((b) => b.right)) + pad - left
    const h = Math.max(...boxes.map((b) => b.bottom)) + scrollY + pad - top
    const c = document.createElement('canvas')
    const k = this.dpr
    c.width = Math.ceil(w * k)
    c.height = Math.ceil(h * k)
    const g = c.getContext('2d')!
    g.scale(k, k)
    for (const e of elements) {
      const s = getComputedStyle(e)
      g.font = `${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
      g.letterSpacing = s.letterSpacing === 'normal' ? '0px' : s.letterSpacing
      g.fillStyle = s.color
      g.textBaseline = 'alphabetic'
      // Word by word, where the page really put it: lines wrap on a narrow screen
      const node = e.firstChild
      if (!(node instanceof Text)) continue
      for (const m of node.data.matchAll(/\S+/g)) {
        const range = document.createRange()
        range.setStart(node, m.index)
        range.setEnd(node, m.index + m[0].length)
        const b = range.getBoundingClientRect()
        const f = g.measureText(m[0])
        g.fillText(m[0], b.left - left, b.top + scrollY - top + (b.height - f.fontBoundingBoxAscent - f.fontBoundingBoxDescent) / 2 + f.fontBoundingBoxAscent)
      }
    }
    this.rect = [left, top, w, h]
    const rgb = document.createElement('canvas').getContext('2d', { willReadFrequently: true })!
    rgb.fillStyle = getComputedStyle(this.canvas.closest('[data-ground]') ?? document.body).backgroundColor
    rgb.fillRect(0, 0, 1, 1)
    this.ground = [...rgb.getImageData(0, 0, 1, 1).data].slice(0, 3).map((v) => v / 255)
    const gl = this.gl
    gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false)
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, c)
  }

  draw(time: number): void {
    const { gl, u, ring: r, dpr } = this
    gl.scissor(0, 0, this.canvas.width, this.canvas.height)
    if (this.drawn) {
      gl.clearColor(0, 0, 0, 0)
      gl.clear(gl.COLOR_BUFFER_BIT)
      this.drawn = false
    }
    const reach = r.r * 1.55 + r.t * 3
    if (r.alpha < 0.004 || r.y + reach < 0 || r.y - reach > innerHeight) return
    const x0 = Math.max(0, (r.x - reach) * dpr), x1 = Math.min(this.canvas.width, (r.x + reach) * dpr)
    const y0 = Math.max(0, this.canvas.height - (r.y + reach) * dpr), y1 = Math.min(this.canvas.height, this.canvas.height - (r.y - reach) * dpr)
    if (x1 <= x0 || y1 <= y0) return
    gl.scissor(x0, y0, x1 - x0, y1 - y0)
    gl.uniform2f(u.uRes, this.canvas.width, this.canvas.height)
    gl.uniform1f(u.uDpr, dpr)
    gl.uniform1f(u.uTime, time)
    gl.uniform1f(u.uScroll, scrollY)
    gl.uniform2f(u.uC, r.x, r.y)
    gl.uniform1f(u.uR, r.r)
    gl.uniform1f(u.uT, r.t)
    gl.uniform1f(u.uGap, r.gap)
    gl.uniform1f(u.uAng, r.angle)
    gl.uniform1f(u.uAlpha, r.alpha)
    gl.uniform1f(u.uOld, r.old)
    gl.uniform2f(u.uTilt, r.tiltX, r.tiltY)
    gl.uniform4f(u.uTexRect, this.rect[0], this.rect[1], this.rect[2], this.rect[3])
    gl.uniform3f(u.uGround, this.ground[0], this.ground[1], this.ground[2])
    gl.drawArrays(gl.TRIANGLES, 0, 3)
    this.drawn = true
  }

  end(): void {
    this.gl.getExtension('WEBGL_lose_context')?.loseContext()
  }
}
