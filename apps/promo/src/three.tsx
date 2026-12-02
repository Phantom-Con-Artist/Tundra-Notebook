import { useThree } from '@react-three/fiber'
import { useEffect, useMemo, useState, type ReactNode } from 'react'
import { continueRender, delayRender, staticFile } from 'remotion'
import * as THREE from 'three'

export const SNOW = '#e8eef6'
export const DEEP = '#070b13'

/** Soft boxes in a white room: the light a product is photographed in. Warm on one side and cold on the other, so glass has both. */
export const Studio = ({ night = false }: { night?: boolean }) => {
  const { gl, scene } = useThree()
  // While rendering, not after: a still has no second frame
  useMemo(() => {
    const room = new THREE.Scene()
    room.background = new THREE.Color(night ? '#05070c' : '#8d9cba')
    const box = (w: number, h: number, p: [number, number, number], color: string, power: number): void => {
      const m = new THREE.Mesh(new THREE.PlaneGeometry(w, h), new THREE.MeshBasicMaterial({ color: new THREE.Color(color).multiplyScalar(power), side: THREE.DoubleSide, toneMapped: false }))
      m.position.set(...p)
      m.lookAt(0, 0, 0)
      room.add(m)
    }
    box(9, 2.2, [0, 8, 2], '#ffffff', night ? 5 : 4.2)
    box(1.1, 8, [-8, 1, 2], '#ffd2b0', night ? 4.5 : 3)
    box(1.1, 8, [8, 0, 1], '#a9c8ff', night ? 5 : 3.4)
    box(6, 0.5, [0, -7, 3], '#d5c4ff', 2.2)
    box(0.5, 5, [-4, 2, 8], '#ffffff', 4)
    box(5, 5, [0, 0, -9], night ? '#16203a' : '#ffffff', night ? 1 : 1.5)
    const pmrem = new THREE.PMREMGenerator(gl)
    scene.environment = pmrem.fromScene(room, 0.02).texture
    pmrem.dispose()
  }, [gl, scene, night])
  return null
}

/** Set for this very frame, before it is drawn. */
export const Camera = ({ at, to = [0, 0, 0], roll = 0, fov = 34 }: { at: [number, number, number]; to?: [number, number, number]; roll?: number; fov?: number }) => {
  const { camera } = useThree()
  const c = camera as THREE.PerspectiveCamera
  c.fov = fov
  c.position.set(...at)
  c.up.set(0, 1, 0)
  c.lookAt(...to)
  c.rotateZ(roll)
  c.updateProjectionMatrix()
  c.updateMatrixWorld()
  return null
}

const held = new Map<string, THREE.Texture>()
/** Nothing is drawn before every picture and font is here. */
const everything = async (names: string[]): Promise<void> => {
  const face = '"Ysabeau Office Variable"'
  await Promise.all([
    ...[250, 280, 500, 560, 700, 720].map((w) => document.fonts.load(`${w} 80px ${face}`, 'Aa')),
    document.fonts.load('400 80px "Commit Mono"', 'Aa'),
    ...names.filter((n) => !held.has(n)).map(async (n) => {
      const t = await new THREE.TextureLoader().loadAsync(staticFile(`art/${n}.jpg`))
      t.colorSpace = THREE.SRGBColorSpace
      t.anisotropy = 16
      held.set(n, t)
    })
  ])
}
export const Ready = ({ art: names, children }: { art: string[]; children: ReactNode }) => {
  const [wait] = useState(() => delayRender('pictures and fonts'))
  const [ready, set] = useState(false)
  useEffect(() => {
    void everything(names).then(() => { set(true); continueRender(wait) })
  }, [])
  return ready ? <>{children}</> : null
}
export const art = (n: string): THREE.Texture => held.get(n)!

export function rounded(w: number, h: number, r: number): THREE.ShapeGeometry {
  const s = new THREE.Shape()
  const x = -w / 2, y = -h / 2
  s.moveTo(x + r, y)
  s.lineTo(x + w - r, y).absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false)
  s.lineTo(x + w, y + h - r).absarc(x + w - r, y + h - r, r, 0, Math.PI / 2, false)
  s.lineTo(x + r, y + h).absarc(x + r, y + h - r, r, Math.PI / 2, Math.PI, false)
  s.lineTo(x, y + r).absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false)
  const g = new THREE.ShapeGeometry(s, 14)
  const p = g.attributes.position, uv = g.attributes.uv
  for (let i = 0; i < p.count; i++) uv.setXY(i, (p.getX(i) + w / 2) / w, (p.getY(i) + h / 2) / h)
  return g
}

const shade = ((): THREE.Texture | null => {
  if (typeof document === 'undefined') return null
  const c = document.createElement('canvas')
  c.width = c.height = 256
  const g = c.getContext('2d')!
  g.filter = 'blur(26px)'
  g.fillStyle = 'black'
  g.beginPath()
  g.roundRect(62, 62, 132, 132, 18)
  g.fill()
  return new THREE.CanvasTexture(c)
})()

interface Place { at?: [number, number, number]; turn?: [number, number, number]; scale?: number }
/** A card with a picture on it, its thickness, and the shadow it throws on what lies behind. */
export const Card = ({ map, w, h, r = 0.14, at = [0, 0, 0], turn = [0, 0, 0], scale = 1, o = 1, shadow = 0.34, drop = 0.35, tint }: Place & { map: THREE.Texture; w: number; h: number; r?: number; o?: number; shadow?: number; drop?: number; tint?: string }) => {
  const face = useMemo(() => rounded(w, h, r), [w, h, r])
  const back = useMemo(() => rounded(w + 0.022, h + 0.022, r + 0.011), [w, h, r])
  return (
    <group position={at} rotation={turn} scale={scale}>
      <mesh position={[0, -drop * 0.5, -drop]} renderOrder={1}>
        <planeGeometry args={[w * 1.94, h * 1.94]} />
        <meshBasicMaterial map={shade!} transparent opacity={shadow * o} depthWrite={false} color="#142040" toneMapped={false} />
      </mesh>
      <mesh geometry={back} position={[0, 0, -0.012]} renderOrder={2}><meshBasicMaterial color="#ffffff" transparent={o < 1} opacity={o * 0.9} toneMapped={false} /></mesh>
      <mesh geometry={face} renderOrder={3}><meshBasicMaterial map={map} transparent={o < 1} opacity={o} color={tint ?? '#ffffff'} toneMapped={false} /></mesh>
    </group>
  )
}

export const glass = (old = 0, o: Partial<THREE.MeshPhysicalMaterialParameters> = {}): THREE.MeshPhysicalMaterialParameters => ({
  transmission: 1, thickness: 0.75, ior: 1.36, dispersion: 7, roughness: 0.025, metalness: 0, clearcoat: 1, clearcoatRoughness: 0.03, envMapIntensity: 1.15,
  iridescence: 0.85 * (1 - old), iridescenceIOR: 1.34, iridescenceThicknessRange: [180, 520], specularIntensity: 1,
  color: new THREE.Color('#ffffff').lerp(new THREE.Color('#fff0d2'), old), attenuationColor: new THREE.Color('#b9cdf3').lerp(new THREE.Color('#ffbe5c'), old), attenuationDistance: 1.7 + old * 1.3, ...o
})

/** Light split along the edge, in the order of an ice halo: red within, blue without. */
const RIM = {
  vertexShader: 'varying vec3 n; varying vec3 v; varying vec3 p; void main(){ p = position; n = normalize(normalMatrix*normal); vec4 q = modelViewMatrix*vec4(position,1.); v = normalize(-q.xyz); gl_Position = projectionMatrix*q; }',
  fragmentShader: `varying vec3 n; varying vec3 v; varying vec3 p; uniform float R, t, old, k, turnBy;
    vec3 sp(float x){ return clamp(vec3(1.25*exp(-pow((x-.08)/.3,2.)) + .5*exp(-pow((x-1.)/.2,2.)), 1.05*exp(-pow((x-.44)/.26,2.)), 1.25*exp(-pow((x-.82)/.28,2.))), 0., 1.2); }
    void main(){ float f = pow(1. - abs(dot(normalize(n), normalize(v))), 1.35);
      float s = R > 0. ? clamp((length(p.xy) - R)/t*.5 + .5, 0., 1.) : clamp(p.y/t*.5 + .5, 0., 1.);
      s = clamp(s + .07*sin(atan(p.y,p.x)*2. + turnBy), 0., 1.);
      vec3 c = mix(sp(s), vec3(1.,.63,.12), old*.85); gl_FragColor = vec4(c, f*k); }`
}
const Rim = ({ geometry, R, t, old = 0, k = 0.78, spin = 0, at }: { geometry: THREE.BufferGeometry; R: number; t: number; old?: number; k?: number; spin?: number; at?: [number, number, number] }) => {
  const u = useMemo(() => ({ R: { value: R }, t: { value: t }, old: { value: old }, k: { value: k }, turnBy: { value: spin } }), [])
  Object.assign(u.R, { value: R }); Object.assign(u.t, { value: t }); Object.assign(u.old, { value: old }); Object.assign(u.k, { value: k }); Object.assign(u.turnBy, { value: spin })
  return <mesh geometry={geometry} position={at} scale={1.002} renderOrder={9}><shaderMaterial {...RIM} uniforms={u} transparent depthWrite={false} toneMapped={false} /></mesh>
}

const casts = new Map<string, THREE.Texture>()
/** The shadow of a ring with this opening. */
const cast = (gap: number, thick: number): THREE.Texture => {
  const key = `${gap}:${thick.toFixed(2)}`
  if (!casts.has(key)) {
    const c = document.createElement('canvas')
    c.width = c.height = 384
    const g = c.getContext('2d')!
    g.filter = 'blur(11px)'
    g.lineCap = 'round'
    g.lineWidth = 120 * thick * 2
    g.strokeStyle = 'black'
    g.beginPath()
    g.arc(192, 192, 120, gap, Math.PI * 2 - gap - 0.001)
    g.stroke()
    const t = new THREE.CanvasTexture(c)
    casts.set(key, t)
  }
  return casts.get(key)!
}

/** The ring. `gap` is half its opening, in radians. */
export const Ring = ({ R, t, gap = 0, angle = 0.4, old = 0, at = [0, 0, 0], turn = [0, 0, 0], scale = 1, thickness, rim = 0.8, spin = 0, shadow = 0.3 }: Place & { R: number; t: number; gap?: number; angle?: number; old?: number; thickness?: number; rim?: number; spin?: number; shadow?: number }) => {
  const open = gap > 0.004
  const shape = useMemo(() => new THREE.TorusGeometry(R, t, 64, 220, Math.PI * 2 - (open ? gap * 2 : 0)), [R, t, open, gap])
  const end = useMemo(() => new THREE.SphereGeometry(t, 48, 32), [t])
  const m = useMemo(() => glass(old, thickness ? { thickness } : {}), [old, thickness])
  const p = (a: number): [number, number, number] => [R * Math.cos(a), R * Math.sin(a), 0]
  return (
    <group position={at} rotation={turn} scale={scale}>
      {shadow > 0 && (
        <mesh position={[0, -R * 0.12, -t * 2.6]} rotation={[0, 0, angle]} renderOrder={0}>
          <planeGeometry args={[R * 3.2, R * 3.2]} />
          <meshBasicMaterial map={cast(Math.round(gap * 12) / 12, t / R)} transparent opacity={shadow} depthWrite={false} color={old > 0.5 ? '#8a5a10' : '#2b3d70'} toneMapped={false} />
        </mesh>
      )}
      <group rotation={[0, 0, angle + gap]}>
        <mesh geometry={shape}><meshPhysicalMaterial {...m} /></mesh>
        <Rim geometry={shape} R={R} t={t} old={old} k={rim} spin={spin} />
        {open && [0, Math.PI * 2 - gap * 2].map((a) => <mesh key={a} geometry={end} position={p(a)}><meshPhysicalMaterial {...m} /></mesh>)}
      </group>
    </group>
  )
}

export const Drop = ({ r, at, o = {} }: { r: number; at: [number, number, number]; o?: Partial<THREE.MeshPhysicalMaterialParameters> }) => {
  const m = useMemo(() => glass(0, { thickness: r * 1.6, ...o }), [r])
  const g = useMemo(() => new THREE.SphereGeometry(r, 64, 48), [r])
  return <><mesh position={at} geometry={g}><meshPhysicalMaterial {...m} /></mesh><Rim geometry={g} R={0} t={r} at={at} /></>
}

/** Words that stand in the scene, so that glass can bend them. */
export function useWords(text: string, o: { weight?: number; size?: number; color?: string; family?: string; spacing?: string } = {}): { map: THREE.Texture; w: number; h: number } {
  return useMemo(() => {
    const size = o.size ?? 220
    const c = document.createElement('canvas')
    const g = c.getContext('2d')!
    const font = `${o.weight ?? 280} ${size}px ${o.family ?? '"Ysabeau Office Variable"'}`
    g.font = font
    g.letterSpacing = o.spacing ?? '-4px'
    const w = Math.ceil(g.measureText(text).width) + 40, h = Math.ceil(size * 1.32)
    c.width = w
    c.height = h
    const k = c.getContext('2d')!
    k.font = font
    k.letterSpacing = o.spacing ?? '-4px'
    k.fillStyle = o.color ?? '#141b2c'
    k.textBaseline = 'middle'
    k.fillText(text, 20, h * 0.5)
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 16
    return { map: t, w, h }
  }, [text, o.weight, o.size, o.color, o.family, o.spacing])
}
export const Words = ({ text, height, at = [0, 0, 0], turn = [0, 0, 0], o = 1, ...rest }: Place & { text: string; height: number; o?: number; weight?: number; color?: string; family?: string; spacing?: string }) => {
  const { map, w, h } = useWords(text, rest)
  // Alpha-tested, so that it is drawn before the glass and seen through it
  return <mesh position={at} rotation={turn}><planeGeometry args={[(height * w) / h, height]} /><meshBasicMaterial map={map} alphaTest={o < 1 ? 0 : 0.35} transparent={o < 1} opacity={o} toneMapped={false} /></mesh>
}

export interface CellLook { value: string; state: 'fresh' | 'stale'; caret?: boolean; mark?: number; dark?: boolean }
/** A cell as the app draws it, for a close look. */
export function useCell(look: CellLook): THREE.Texture {
  const key = JSON.stringify(look)
  return useMemo(() => {
    const W = 2000, H = 500, c = document.createElement('canvas')
    c.width = W
    c.height = H
    const g = c.getContext('2d')!
    g.fillStyle = look.dark ? '#211f1d' : '#fffefb'
    g.fillRect(0, 0, W, H)
    const line = look.state === 'stale' ? '#c98a1d' : '#8fcbb0'
    g.lineWidth = look.state === 'stale' ? 14 : 8
    g.strokeStyle = line
    g.beginPath()
    g.roundRect(4, 4, W - 8, H - 8, 56)
    g.stroke()
    const ink = look.dark ? '#efeae0' : '#161d2e'
    const put = (s: string, x: number, y: number, color: string, font = '400 104px "Commit Mono"'): number => {
      g.font = font
      g.fillStyle = color
      g.fillText(s, x, y)
      return x + g.measureText(s).width
    }
    if (look.state === 'stale') { g.fillStyle = '#c98a1d'; g.beginPath(); g.roundRect(52, 100, 14, 124, 7); g.fill() }
    let x = put('threshold = ', 120, 196, ink)
    x = put(look.value, x, 196, look.dark ? '#f2a6a0' : '#96303f')
    if (look.caret) { g.fillStyle = ink; g.fillRect(x + 8, 108, 7, 112) }
    const m = look.mark ?? 0
    if (m > 0) {
      g.globalAlpha = m
      let y = Math.max(x + 60, 1070)
      y = put('CHANGED', y, 192, '#97671a', '700 62px "Ysabeau Office Variable"')
      y = put('  ran:  ', y, 192, '#5b6477', '500 62px "Ysabeau Office Variable"')
      put('0.50', y, 192, '#5b6477', '400 66px "Commit Mono"')
      g.globalAlpha = 1
    }
    put('flagged = risk >= threshold', 120, 360, ink)
    const t = new THREE.CanvasTexture(c)
    t.colorSpace = THREE.SRGBColorSpace
    t.anisotropy = 16
    return t
  }, [key])
}

/** A key of frosted glass. `down` is how far it is pressed. */
export const Key = ({ label, w = 1, at, down = 0, turn = [0, 0, 0], lit = 0 }: Place & { label: string; w?: number; at: [number, number, number]; down?: number; lit?: number }) => {
  const body = useMemo(() => {
    const s = new THREE.Shape(), r = 0.16, x = -w / 2, y = -0.5
    s.moveTo(x + r, y); s.lineTo(x + w - r, y); s.absarc(x + w - r, y + r, r, -Math.PI / 2, 0, false); s.lineTo(x + w, y + 1 - r); s.absarc(x + w - r, y + 1 - r, r, 0, Math.PI / 2, false)
    s.lineTo(x + r, y + 1); s.absarc(x + r, y + 1 - r, r, Math.PI / 2, Math.PI, false); s.lineTo(x, y + r); s.absarc(x + r, y + r, r, Math.PI, Math.PI * 1.5, false)
    return new THREE.ExtrudeGeometry(s, { depth: 0.34, bevelEnabled: true, bevelSize: 0.07, bevelThickness: 0.07, bevelSegments: 10, curveSegments: 20 })
  }, [w])
  return (
    <group position={at} rotation={turn}>
      <group position={[0, 0, -down * 0.28]}>
        <mesh geometry={body}><meshPhysicalMaterial {...glass(lit, { roughness: 0.16, thickness: 0.6, dispersion: 4, color: new THREE.Color('#f4f8ff').lerp(new THREE.Color('#b9f0d4'), lit) })} /></mesh>
        <Words text={label} height={0.42} at={[0, 0, 0.45]} weight={560} color="#1a2236" spacing="0px" o={0.98} />
      </group>
    </group>
  )
}

