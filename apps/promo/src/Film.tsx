import { ThreeCanvas } from '@remotion/three'
import type { ReactNode } from 'react'
import { AbsoluteFill, Easing, Img, Sequence, staticFile, useCurrentFrame, useVideoConfig } from 'remotion'
import * as THREE from 'three'
import { art, Camera, Card, DEEP, Drop, Key, Ready, Ring, SNOW, Studio, useCell, Words } from './three'
import { FONT, go, keys, Kinetic, settle, snap, turnEase } from './type'

export const FPS = 60
const S = { change: 0, doubt: 2.9, ring: 5.8, kept: 9.2, opens: 13.1, again: 17.0, space: 20.6, end: 25.6, stop: 30.4 }
export const LENGTH = Math.round(S.stop * FPS)
const ART = ['plot-old', 'plot-new', 'panel-flow', 'panel-agents', 'panel-git', 'panel-vars', 'panel-vault', 'panel-history', 'stale', 'flow', 'agents', 'vault', 'flow-dark', 'agents-dark', 'variables-dark']
const INK = '#141b2c', PALE = '#f2f0ea'
type V = [number, number, number]
const useT = (): number => useCurrentFrame() / FPS
const wave = (t: number, speed: number, phase = 0): number => Math.sin(t * speed + phase)

const Stage = ({ ground, night = false, children }: { ground: string; night?: boolean; children: ReactNode }) => {
  const { width, height } = useVideoConfig()
  return (
    <ThreeCanvas width={width} height={height} dpr={1.6} gl={{ toneMapping: THREE.NoToneMapping, antialias: true }} style={{ position: 'absolute', inset: 0 }}>
      <color attach="background" args={[ground]} />
      <Studio night={night} />
      {children}
    </ThreeCanvas>
  )
}
/** The edge of a lens: what matters is in the middle. */
const Lens = ({ dark = false }: { dark?: boolean }) => <AbsoluteFill style={{ background: dark ? 'radial-gradient(75% 75% at 50% 48%, transparent 55%, rgba(0,0,0,.62))' : 'radial-gradient(80% 80% at 50% 46%, rgba(255,255,255,.35), transparent 46%, rgba(120,140,180,.2))', pointerEvents: 'none' }} />
const Bloom = ({ o, x = 50, y = 50, size = 60 }: { o: number; x?: number; y?: number; size?: number }) => <AbsoluteFill style={{ opacity: o, mixBlendMode: 'screen', background: `radial-gradient(${size}% ${size * 1.6}% at ${x}% ${y}%, oklch(0.5 0.17 25 / .5), oklch(0.5 0.13 75 / .3) 22%, oklch(0.48 0.12 160 / .22) 40%, oklch(0.44 0.15 255 / .26) 62%, transparent 82%)` }} />

/* 1. One number is changed */
const Change = () => {
  const t = useT()
  const value = t < 1.28 ? '0.50' : t < 1.4 ? '0.5' : t < 1.52 ? '0.' : t < 1.68 ? '0.2' : '0.25'
  const cell = useCell({ value, state: 'fresh', caret: t > 0.9 && (t < 2 || Math.floor(t * 3) % 2 === 0) })
  const push = go(t, 0, 2.9, 0, 1, Easing.bezier(0.2, 0.6, 0.3, 1)), out = go(t, 2.5, 2.9, 0, 1, Easing.in(Easing.cubic))
  return (
    <AbsoluteFill>
      <Stage ground={SNOW}>
        <Camera at={[wave(t, 0.5) * 0.3 + 1.1 - push * 1.1, -0.2 + push * 0.2, 10.4 - push * 2.3 - out * 4]} to={[0.1, -0.25 - out * 0.4, 0]} roll={0.03 - push * 0.03} />
        <Card map={cell} w={7.2} h={1.8} r={0.2} at={[0, -0.95 + (1 - go(t, 0.35, 1.25)) * -3.2, 0.2]} turn={[-0.5 * (1 - go(t, 0.4, 1.5)) - 0.06, 0.16 * (1 - push), 0]} shadow={0.42} drop={0.7} />
        {[[-4.6, 1.5, -1.4, 0.36], [4.7, 2.1, -2, 0.5], [5, -2.2, 0.4, 0.3], [-5, -2.5, -0.6, 0.46], [2.1, 2.9, -2.6, 0.22]].map(([x, y, z, r], i) => <Drop key={i} r={r} at={[x + wave(t, 0.7, i) * 0.16, y + wave(t, 0.9, i * 2) * 0.2 + (1 - go(t, 0.1 + i * 0.07, 1.3 + i * 0.07)) * -5, z]} />)}
      </Stage>
      <Lens />
      <Kinetic text={'You change *one number.*'} at={0.22} until={2.45} size={150} color={INK} style={{ position: 'absolute', left: 0, right: 0, top: 170, textAlign: 'center' }} />
    </AbsoluteFill>
  )
}

/* 2. Doubt */
const Doubt = () => {
  const t = useT()
  const words: Array<[string, number]> = [['plot', 0.3], ['table', 1.0], ['answer', 1.7]]
  const drift = go(t, 0, 2.9, 0, 1, Easing.linear)
  const pen = document.createElement('canvas').getContext('2d')!
  pen.font = `720 150px ${FONT}`
  pen.letterSpacing = '-3.6px'
  const wide = words.map(([w]) => pen.measureText(w).width)
  const cards: Array<{ n: string; w: number; h: number; at: V; turn: V; d: number }> = [
    { n: 'plot-old', w: 4.7, h: 2.0, at: [-4.5, 1.9, -2.4], turn: [0.16, 0.5, 0.06], d: 0 },
    { n: 'panel-vars', w: 2.0, h: 3.76, at: [5.2, 0.7, -2], turn: [0.1, -0.55, -0.05], d: 0.12 },
    { n: 'panel-flow', w: 2.0, h: 3.22, at: [-5.1, -2.1, -0.8], turn: [-0.18, 0.48, 0.05], d: 0.22 },
    { n: 'plot-old', w: 4.1, h: 1.75, at: [3.6, -2.75, -1.2], turn: [-0.3, -0.36, 0.05], d: 0.3 },
    { n: 'panel-vault', w: 4.2, h: 3.3, at: [0.4, 3.5, -5], turn: [0.35, 0.05, 0], d: 0.1 }
  ]
  return (
    <AbsoluteFill style={{ background: DEEP }}>
      <Stage ground={DEEP} night>
        <Camera at={[wave(t, 0.6) * 0.5, 0.1, 8.6 - drift * 1.5]} roll={-0.05 + drift * 0.1} />
        {cards.map((c, i) => <Card key={i} map={art(c.n)} w={c.w} h={c.h} at={[c.at[0] * (1.6 - 0.6 * go(t, c.d, c.d + 1)), c.at[1] + wave(t, 0.8, i) * 0.1, c.at[2] - (1 - go(t, c.d, c.d + 1)) * 9]} turn={c.turn} o={0.36 * go(t, c.d, c.d + 0.5)} tint="#c9d6f0" shadow={0} />)}
        {[[-1.9, 1.7, 1.2, 0.3], [2.4, -1.5, 1.6, 0.42], [3.3, 1.8, 0.4, 0.24], [-3, -0.9, 1.4, 0.2]].map(([x, y, z, r], i) => <Drop key={i} r={r} at={[x + wave(t, 0.8, i) * 0.2, y + wave(t, 1, i * 1.7) * 0.22, z]} />)}
      </Stage>
      <Lens dark />
      <Bloom o={0.16} x={50} y={110} size={70} />
      <div style={{ position: 'absolute', inset: 0, display: 'flex', alignItems: 'center', justifyContent: 'center', gap: 40 }}>
        <Kinetic text="Is the" at={0.12} until={2.5} size={150} color={PALE} />
        <div style={{ position: 'relative', width: keys(t, [0, 0.92, 1.2, 1.62, 1.9], [wide[0], wide[0], wide[1], wide[1], wide[2]]), height: 150 }}>
          {words.map(([w, a], i) => <Kinetic key={w} text={`*${w}*`} at={a} until={i < 2 ? words[i + 1][1] - 0.12 : 2.5} size={150} color={PALE} swap={1} pace={0.02} style={{ position: 'absolute', left: 0, top: 0 }} />)}
        </div>
        <Kinetic text="still true?" at={0.36} until={2.5} size={150} color={PALE} />
      </div>
      <AbsoluteFill style={{ background: SNOW, clipPath: `circle(${go(t, 2.5, 2.92, 0, 120, Easing.bezier(0.7, 0, 0.4, 1))}% at 50% 50%)` }} />
    </AbsoluteFill>
  )
}

/* 3. Drops of ice become a ring */
const Forms = () => {
  const t = useT()
  const N = 14, R = 1.85
  const shut = go(t, 0.55, 1.75, 0, 1, Easing.bezier(0.6, 0, 0.12, 1))
  const gap = Math.PI * (1 - shut)
  const round = go(t, 0, 3.4, 0, 1, Easing.linear)
  return (
    <AbsoluteFill style={{ background: SNOW }}>
      <Stage ground={SNOW}>
        <Camera at={[Math.sin(-0.5 + round * 0.62) * 9.4, 0.7 - round * 0.7, Math.cos(-0.5 + round * 0.62) * 9.4 - go(t, 2.75, 3.4, 0, 3.8, Easing.in(Easing.cubic))]} roll={-0.06 + round * 0.06} />
        {t > 1.45 && <Words text="Tundra" height={1.42} weight={300} at={[0, 0.5, -0.7]} o={go(t, 1.5, 2.0) * 0.999 || 0.001} />}
        {Array.from({ length: N }, (_, i) => {
          const a = 0.4 + gap * 0 + (i / N) * Math.PI * 2, d = i * 0.035
          const k = go(t, d, 0.75 + d, 0, 1, Easing.bezier(0.3, 0, 0.1, 1)), gone = go(t, 0.75 + (i / N) * 0.55, 1.0 + (i / N) * 0.55)
          const far = 1 + (1 - k) * 2.6, sw = a + (1 - k) * 2.4
          return gone < 0.98 && <Drop key={i} r={(0.17 + (i % 3) * 0.07) * (1 - gone * 0.6)} at={[Math.cos(sw) * R * far, 0.5 + Math.sin(sw) * R * far, (1 - k) * (i % 2 ? 4.5 : -4)]} />
        })}
        {shut > 0.015 && <Ring R={R} t={0.27 + 0.05 * Math.exp(-Math.max(0, t - 1.7) * 5) * wave(t, 22)} gap={Math.min(3.1, gap)} angle={Math.PI * 0.6 + shut * 1.5} at={[0, 0.5, 0]} turn={[0.1 * wave(t, 0.9), 0, 0]} spin={t} rim={0.75} />}
      </Stage>
      <Lens />
      <Kinetic text={'It remembers *what ran.*'} at={1.85} until={2.9} size={104} color={INK} style={{ position: 'absolute', left: 0, right: 0, bottom: 74, textAlign: 'center' }} />
    </AbsoluteFill>
  )
}

/* 4. The notebook comes apart: every layer is kept */
const Kept = () => {
  const t = useT()
  const lift = go(t, 0.55, 1.7, 0, 1, Easing.bezier(0.5, 0, 0.1, 1)), orbit = go(t, 0, 3.9, 0, 1, Easing.bezier(0.3, 0.2, 0.4, 1)), home = go(t, 3.2, 3.9, 0, 1, Easing.in(Easing.cubic))
  const cell = useCell({ value: '0.25', state: 'stale', mark: 1 })
  const z = (k: number, n: number): number => k * lift + wave(t, 0.9, n) * 0.06 * lift
  return (
    <AbsoluteFill style={{ background: SNOW }}>
      <Stage ground={SNOW}>
        <Camera at={[-1.6 + orbit * 4.4, -5.3 + orbit * 1.2 + home * 2, 9.2 - orbit * 0.7 - home * 3.5]} to={[0.5, -0.3 - home * 0.4, 0.9 * lift]} roll={0.12 - orbit * 0.2} fov={32} />
        <Card map={art('stale')} w={9.6} h={6} r={0.16} at={[0, (1 - go(t, 0, 0.9)) * -7, 0]} shadow={0.4} drop={0.9} />
        {lift > 0.01 && (
          <>
            <Card map={cell} w={4.6} h={1.15} r={0.14} at={[-0.9, 1.55, z(1.5, 1)]} shadow={0.4 * lift} drop={0.7} o={lift} />
            <Card map={art('plot-old')} w={5.1} h={2.18} at={[-1.2, -1.45, z(1.0, 2)]} shadow={0.4 * lift} drop={0.6} o={lift} />
            <Card map={art('panel-flow')} w={1.95} h={3.14} at={[3.1, 0.6, z(2.3, 3)]} turn={[0, -0.16 * lift, 0]} shadow={0.4 * lift} drop={0.8} o={lift} />
            <Card map={art('panel-history')} w={2.3} h={2.86} at={[-4.6, 0.1, z(2.9, 4)]} turn={[0, 0.2 * lift, 0]} shadow={0.36 * lift} drop={0.8} o={lift} />
            <Ring R={0.42} t={0.1} gap={0.55} old={1} at={[-3.85, 1.6, z(1.7, 1) + 0.15]} />
            <Drop r={0.36} at={[3.0, -2.2, z(2.0, 5)]} /><Drop r={0.22} at={[-2.5, 2.8, z(3, 6)]} /><Drop r={0.28} at={[4.6, 2.5, z(1.6, 7)]} />
          </>
        )}
      </Stage>
      <Lens />
      <AbsoluteFill style={{ background: 'linear-gradient(28deg, #e8eef6 12%, rgba(232,238,246,.86) 26%, transparent 46%)', opacity: go(t, 1.0, 1.5) * go(t, 3.2, 3.6, 1, 0) }} />
      <Kinetic text={'Every run. *Every version.*\n*All of it kept.*'} at={1.15} until={3.2} size={112} color={INK} style={{ position: 'absolute', left: 110, bottom: 96, lineHeight: 1.06 }} />
    </AbsoluteFill>
  )
}

/* 5. The ring opens */
const Opens = () => {
  const t = useT()
  const value = t < 0.75 ? '0.50' : t < 0.84 ? '0.5' : t < 0.93 ? '0.' : t < 1.04 ? '0.2' : '0.25'
  const hit = 1.1, open = go(t, hit, hit + 0.55, 0, 1, snap), mark = go(t, hit + 0.2, hit + 0.5)
  const cell = useCell({ value, state: t > hit ? 'stale' : 'fresh', caret: t < 2.2 && (t < 1.3 || Math.floor(t * 3) % 2 === 0), mark: Math.round(mark * 20) / 20 })
  const flip = go(t, 1.75, 2.3, 0, 1, Easing.bezier(0.5, 0, 0.1, 1)), shake = Math.exp(-Math.max(0, t - hit) * 7) * (t > hit ? 1 : 0)
  const back = go(t, 1.5, 2.5, 0, 1, turnEase)
  return (
    <AbsoluteFill style={{ background: SNOW }}>
      <Stage ground={SNOW}>
        <Camera at={[-1.1 + go(t, 0, 3.9, 0, 1.1, Easing.linear) + wave(t, 60) * shake * 0.06, 0.95 - back * 0.5, 7.4 + back * 3.2]} to={[-0.6 + back * 0.6, 1.0 - back * 0.75, 0]} roll={-0.035 + t * 0.016} />
        <Ring R={1.0} t={0.2} gap={0.02 + open * 0.6} angle={0.3} old={go(t, hit, hit + 0.3)} at={[-3.35, 0.75, 0.3]} turn={[0.12 * wave(t, 1.1), 0.22 + 0.1 * wave(t, 0.8), 0]} spin={t} />
        <Words text="3" height={0.72} weight={500} at={[-3.36, 0.73, 0.3]} color="#1a2236" spacing="0px" />
        <Card map={cell} w={6.4} h={1.6} r={0.18} at={[1.3, 0.75, 0]} shadow={0.42} drop={0.6} turn={[0, -0.03, 0]} />
        <Card map={art('plot-old')} w={5.4} h={2.31} at={[1.1, -1.75 - (1 - go(t, 1.35, 2.1)) * 3, -0.5]} turn={[-0.12, 0, 0]} o={1} tint={new THREE.Color('#ffffff').lerp(new THREE.Color('#e3d6bd'), flip).getStyle()} shadow={0.36} drop={0.6} />
        <Drop r={0.26} at={[4.9, 2.1 + wave(t, 0.8) * 0.15, -0.6]} /><Drop r={0.4} at={[-5, -1.7 + wave(t, 0.7, 2) * 0.2, -0.8]} />
      </Stage>
      <Lens />
      <AbsoluteFill style={{ boxShadow: 'inset 0 0 340px oklch(0.72 0.14 72 / .5)', opacity: go(t, hit, hit + 0.2) * (0.45 + 0.55 * shake) }} />
      {flip > 0.02 && <div style={{ position: 'absolute', left: 590, bottom: 150, translate: '0 0', padding: '12px 30px 14px', borderRadius: 99, background: 'oklch(0.97 0.03 82 / .9)', border: '3px solid oklch(0.72 0.13 72)', color: 'oklch(0.46 0.1 62)', font: `700 42px ${FONT}`, letterSpacing: '0.05em', opacity: flip, scale: String(0.6 + 0.4 * go(t, 1.85, 2.35, 0, 1, snap)), rotate: `${(1 - flip) * -10 - 4}deg` }}>OLD INPUT</div>}
      <Kinetic text={'The ring *opens.*'} at={hit + 0.05} until={3.5} size={150} color={INK} style={{ position: 'absolute', left: 0, right: 0, top: 78, textAlign: 'center' }} />
    </AbsoluteFill>
  )
}

/* 6. Run it. True again */
const Again = () => {
  const t = useT()
  const press = (a: number): number => go(t, a, a + 0.09) * (1 - go(t, 1.3, 1.5))
  const hit = 0.98, shut = go(t, hit + 0.1, hit + 0.6, 0, 1, settle), burst = go(t, hit + 0.1, hit + 1.2, 0, 1, Easing.out(Easing.cubic))
  const leave = go(t, 1.35, 1.85, 0, 1, Easing.in(Easing.cubic)), come = go(t, 1.3, 2.1)
  const swap = t > hit + 0.55
  const cell = useCell({ value: '0.25', state: t > hit + 0.4 ? 'fresh' : 'stale' })
  return (
    <AbsoluteFill style={{ background: SNOW }}>
      <Stage ground={SNOW}>
        <Camera at={[0.4 - go(t, 0, 3.6, 0, 0.8, Easing.linear), -1.5 + come * 1.5, 9.4 - come * 0.4]} to={[0, -0.15, 0]} roll={0.04 - t * 0.02} />
        {leave < 1 && (
          <group position={[0, -0.4 - leave * 6, 0.6 + leave]} rotation={[-0.62, 0, 0]}>
            <Key label="Ctrl" w={1.75} at={[-3.05, 0, (1 - go(t, 0, 0.5, 0, 1, snap)) * -5]} down={press(0.5)} lit={press(0.5) * 0.8} />
            <Key label="Shift" w={2.1} at={[-0.95, 0, (1 - go(t, 0.08, 0.58, 0, 1, snap)) * -5]} down={press(0.7)} lit={press(0.7) * 0.8} />
            <Key label="Enter" w={2.4} at={[1.5, 0, (1 - go(t, 0.16, 0.66, 0, 1, snap)) * -5]} down={press(0.94)} lit={press(0.94) * 0.8} />
          </group>
        )}
        {come > 0 && (
          <group scale={0.66 + come * 0.18} position={[0.3, -0.5, 0]}>
            <Ring R={1.05} t={0.2} gap={0.62 * (1 - shut)} angle={0.3 + shut * 1.2} old={1 - go(t, hit + 0.3, hit + 0.8)} at={[-3.6 - (1 - come) * 5, 0.9, 0.3]} turn={[0.1, 0.25 * wave(t, 0.9), 0]} spin={t * 1.6} rim={0.8} />
            <Words text="4" height={0.74} weight={500} at={[-3.62 - (1 - come) * 5, 0.88, 0.3]} color="#1a2236" spacing="0px" />
            <Card map={cell} w={5.6} h={1.4} r={0.16} at={[1.0 + (1 - come) * 6, 0.95, 0]} shadow={0.4} drop={0.6} />
            <Card map={art(swap && t > 1.95 ? 'plot-new' : 'plot-old')} w={5.6} h={2.39} at={[1.0, -1.5 - (1 - go(t, 1.45, 2.2)) * 4, -0.3]} shadow={0.38} drop={0.6} turn={[0, Math.sin(go(t, 1.75, 2.15, 0, Math.PI, turnEase)) * 0.5, 0]} />
          </group>
        )}
      </Stage>
      <Lens />
      <div style={{ position: 'absolute', left: '50%', top: '50%', width: 400, height: 400, translate: '-50% -50%', scale: String(0.2 + burst * 6), opacity: (1 - burst) * (burst > 0 ? 0.85 : 0), borderRadius: '50%', background: 'radial-gradient(circle, transparent 54%, oklch(0.72 0.18 25 / .8) 58%, oklch(0.84 0.15 80 / .7) 61%, oklch(0.82 0.13 155 / .6) 64%, oklch(0.72 0.15 250 / .6) 68%, transparent 71%)' }} />
      <Kinetic text={'Run it.'} at={0.1} until={1.1} size={150} color={INK} style={{ position: 'absolute', left: 0, right: 0, top: 110, textAlign: 'center' }} />
      <Kinetic text={'*True again.*'} at={1.42} until={3.25} size={150} color={INK} spectrum style={{ position: 'absolute', left: 0, right: 0, top: 70, textAlign: 'center' }} />
      <div style={{ position: 'absolute', left: 150, bottom: 190 }}>
        <Kinetic text={'*3* missed'} at={1.5} until={2.0} size={92} color="#8a6a2c" style={{ position: 'absolute', left: 0, bottom: 0 }} />
        <Kinetic text={'*0* missed'} at={2.12} until={3.25} size={92} color="#1f7a55" swap={1} style={{ position: 'absolute', left: 0, bottom: 0 }} />
      </div>
    </AbsoluteFill>
  )
}

/* 7. Through the whole of it */
const Space = () => {
  const t = useT()
  const fly = go(t, 0, 5, 0, 1, Easing.bezier(0.25, 0.1, 0.5, 1))
  const roll = keys(t, [0, 1.2, 3.6, 5], [0, 0.1, -0.16, -0.9])
  const names: Array<[string, number, number]> = [['flow-dark', 3.8, 2.375], ['panel-vars', 1.9, 3.57], ['agents-dark', 3.8, 2.375], ['panel-git', 2.4, 2.27], ['plot-new', 3.6, 1.53], ['panel-history', 2.2, 2.73], ['panel-flow', 1.95, 3.14], ['variables-dark', 3.8, 2.375], ['panel-vault', 3.2, 2.5], ['panel-agents', 2.0, 2.92]]
  const tiles = Array.from({ length: 34 }, (_, i) => { const [n, w, h] = names[(i * 7) % names.length]; const a = i * 2.399, r = 3.25 + ((i * 37) % 10) / 8; return { n, w, h, a, r, z: 5.5 - i * 1.35 } })
  const ask = 'Add recall at this threshold'
  const typed = ask.slice(0, Math.floor(go(t, 1.35, 2.5, 0, ask.length, Easing.linear)))
  const pill = go(t, 0.85, 1.5, 0, 1, snap), gone = go(t, 4.35, 4.8, 0, 1, Easing.in(Easing.cubic))
  const words: Array<[string, number]> = [['Flow.', 0.1], ['History.', 0.42], ['Git.', 0.74]]
  return (
    <AbsoluteFill style={{ background: DEEP }}>
      <Stage ground={DEEP} night>
        <fog attach="fog" args={[DEEP, 9, 30]} />
        <Camera at={[wave(t, 0.7) * 0.5, wave(t, 0.9, 1) * 0.35, 8 - fly * 27]} to={[wave(t, 0.5) * 0.3, 0, -fly * 27]} roll={roll} fov={46 + go(t, 4.2, 5, 0, 34, Easing.in(Easing.cubic))} />
        {tiles.map((c, i) => <Card key={i} map={art(c.n)} w={c.w} h={c.h} at={[Math.cos(c.a) * c.r * 1.45, Math.sin(c.a) * c.r * 0.92, c.z]} turn={[Math.sin(c.a) * 0.55, -Math.cos(c.a) * 0.72, Math.sin(i) * 0.06]} o={0.97} shadow={0} />)}
        {Array.from({ length: 12 }, (_, i) => <Drop key={i} r={0.2 + (i % 4) * 0.1} at={[Math.cos(i * 1.9) * 3, Math.sin(i * 2.7) * 1.9, 3 - i * 2.6]} />)}
      </Stage>
      <Lens dark />
      <Bloom o={0.2 + 0.12 * wave(t, 1.3)} x={50 + wave(t, 0.6) * 14} y={48} size={44} />
      {words.map(([w, a], i) => <Kinetic key={w} text={`*${w}*`} at={a} until={a + (i < 2 ? 0.24 : 0.34)} size={210} color={PALE} pace={0.012} style={{ position: 'absolute', left: 0, right: 0, top: 430, textAlign: 'center', textShadow: '0 10px 80px #000' }} />)}
      {pill > 0.01 && (
        <div style={{ position: 'absolute', left: '50%', top: '46%', translate: '-50% -50%', scale: String((0.4 + 0.6 * pill) * (1 - gone)), opacity: Math.min(1, pill) * (1 - gone), rotate: `${roll * -14}deg` }}>
          <div style={{ position: 'relative', width: 180 + 1010 * go(t, 1.05, 1.6), height: 172, borderRadius: 99, background: 'linear-gradient(100deg, rgba(255,255,255,.2), rgba(255,255,255,.07) 40%, rgba(255,255,255,.16))', backdropFilter: 'blur(26px) saturate(1.8)', boxShadow: 'inset 0 2px 0 rgba(255,255,255,.65), inset 0 -2px 2px rgba(140,180,255,.35), inset 7px 0 22px rgba(255,140,100,.3), inset -7px 0 24px rgba(110,160,255,.45), 0 60px 140px -30px rgba(0,0,0,.9)', overflow: 'hidden', display: 'flex', alignItems: 'center' }}>
            <Img src={staticFile('mark.svg')} style={{ position: 'absolute', left: 55, width: 70, height: 70, filter: 'invert(1)', rotate: `${t * 40}deg` }} />
            <div style={{ position: 'absolute', left: 178, whiteSpace: 'pre', font: `420 70px ${FONT}`, letterSpacing: '-0.012em', color: '#fff' }}>{typed}<span style={{ opacity: Math.floor(t * 3) % 2 ? 0.9 : 0 }}>|</span></div>
          </div>
        </div>
      )}
      <AbsoluteFill style={{ background: 'linear-gradient(0deg, rgba(4,7,13,.94) 8%, rgba(4,7,13,.72) 24%, transparent 44%)', opacity: go(t, 2.5, 2.95) * go(t, 4.2, 4.6, 1, 0) }} />
      <Kinetic text={'Agents, *in plain sight.*'} at={2.65} until={4.25} size={118} color={PALE} style={{ position: 'absolute', left: 0, right: 0, bottom: 150, textAlign: 'center', textShadow: '0 8px 60px #000' }} />
    </AbsoluteFill>
  )
}

/* 8. The name */
const End = () => {
  const t = useT()
  const wipe = go(t, 0, 0.6, 0, 130, Easing.bezier(0.6, 0, 0.2, 1))
  const up = go(t, 1.15, 1.95, 0, 1, Easing.bezier(0.6, 0, 0.1, 1))
  const pill = 'Free and open source'
  const typed = pill.slice(0, Math.floor(go(t, 2.75, 3.45, 0, pill.length, Easing.linear)))
  return (
    <AbsoluteFill style={{ background: SNOW, clipPath: `circle(${wipe}% at 50% 50%)` }}>
      <Stage ground={SNOW}>
        <Camera at={[Math.sin(0.35 - t * 0.085) * 10, 0.3 - t * 0.06, Math.cos(0.35 - t * 0.085) * 10]} />
        <group position={[0, up * 0.95, 0]} scale={1 - up * 0.36}>
          <Ring R={1.95} t={0.29} gap={Math.PI * (1 - go(t, 0.15, 1.15, 0, 1, Easing.bezier(0.6, 0, 0.1, 1))) * 0.97} angle={t * 0.35} turn={[0.06 * wave(t, 0.9), 0, 0]} spin={t * 1.3} rim={0.8} />
        </group>
        {[[-5, 1.8, -1, 0.42], [5.1, 2.2, -2, 0.56], [5, -2.1, -0.6, 0.34], [-4.9, -2.1, 0.2, 0.5], [2.9, 2.9, -3, 0.3], [-2.6, -2.9, -1, 0.2]].map(([x, y, z, r], i) => <Drop key={i} r={r} at={[x + wave(t, 0.5, i) * 0.14, y + wave(t, 0.7, i * 2) * 0.2 + (1 - go(t, 0.2 + i * 0.06, 1.5 + i * 0.06)) * (i % 2 ? 4 : -4), z]} />)}
      </Stage>
      <Lens />
      <Img src={staticFile('mark.svg')} style={{ position: 'absolute', left: 960 - 95, top: 540 - 95, width: 190, height: 190, opacity: go(t, 0.75, 1.1), scale: String((0.6 + 0.4 * go(t, 0.75, 1.35, 0, 1, snap)) * (1 - up * 0.36)), translate: `0 ${-up * 162}px`, rotate: `${(1 - go(t, 0.75, 1.7)) * -60}deg` }} />
      <Kinetic text={'The *honest* notebook.'} at={1.6} size={148} color={INK} spectrum style={{ position: 'absolute', left: 0, right: 0, top: 610, textAlign: 'center' }} />
      <div style={{ position: 'absolute', left: 0, right: 0, top: 826, display: 'flex', justifyContent: 'center', opacity: go(t, 2.5, 2.8) }}>
        <div style={{ minWidth: 60, padding: '20px 44px 23px', borderRadius: 99, border: '2.5px solid oklch(0.235 0.032 264 / .75)', color: INK, font: `500 48px ${FONT}`, whiteSpace: 'pre', scale: String(0.8 + 0.2 * go(t, 2.5, 3, 0, 1, snap)) }}>{typed || ' '}<span style={{ opacity: t < 3.6 && Math.floor(t * 4) % 2 ? 1 : 0 }}>|</span></div>
      </div>
    </AbsoluteFill>
  )
}

export const Film = () => (
  <Ready art={ART}>
    <AbsoluteFill style={{ background: SNOW }}>
      {([['Change', Change, S.change, S.doubt], ['Doubt', Doubt, S.doubt, S.ring], ['Ring', Forms, S.ring, S.kept], ['Kept', Kept, S.kept, S.opens], ['Opens', Opens, S.opens, S.again], ['Again', Again, S.again, S.space], ['Space', Space, S.space, S.end + 0.6], ['End', End, S.end, S.stop]] as const).map(([name, Part, a, b]) => (
        <Sequence key={name} name={name} from={Math.round(a * FPS)} durationInFrames={Math.round((b - a) * FPS)}><Part /></Sequence>
      ))}
    </AbsoluteFill>
  </Ready>
)
