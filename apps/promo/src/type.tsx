import type { CSSProperties } from 'react'
import { Easing, interpolate, useCurrentFrame, useVideoConfig } from 'remotion'

export const FONT = '"Ysabeau Office Variable", sans-serif'
export const settle = Easing.bezier(0.16, 1, 0.3, 1)
export const turnEase = Easing.bezier(0.7, 0, 0.16, 1)
export const snap = Easing.bezier(0.3, 1.5, 0.5, 1)
export const go = (f: number, a: number, b: number, from = 0, to = 1, easing: (n: number) => number = settle): number => interpolate(f, [a, b], [from, to], { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing })
export const keys = (f: number, at: number[], v: number[], easing: (n: number) => number = turnEase): number => interpolate(f, at, v, { extrapolateLeft: 'clamp', extrapolateRight: 'clamp', easing })

/** Type that arrives letter by letter: thin words and heavy ones. `*word*` is heavy. Times are in seconds. */
export const Kinetic = ({ text, at, until = 999, size, color = '#141b2c', style = {}, pace = 0.026, heavy = 720, thin = 250, swap = 0, spectrum = false }: { text: string; at: number; until?: number; size: number; color?: string; style?: CSSProperties; pace?: number; heavy?: number; thin?: number; swap?: number; spectrum?: boolean }) => {
  const f = useCurrentFrame(), { fps } = useVideoConfig()
  const t = f / fps
  if (t < at - 0.02 || t > until + 0.34) return null
  let n = 0
  return (
    <div style={{ fontFamily: FONT, fontSize: size, color, letterSpacing: '-0.024em', lineHeight: 1, whiteSpace: 'pre', ...style }}>
      {text.split('\n').map((line, l) => (
        <div key={l}>
          {line.split(/(\*[^*]+\*)/).filter(Boolean).map((part, p) => {
            const bold = part.startsWith('*')
            return (
              <span key={p} style={{ fontWeight: bold ? heavy : thin }}>
                {[...part.replaceAll('*', '')].map((ch, i) => {
                  const a = at + n++ * pace
                  const y = go(t, a, a + 0.5), gone = go(t, until + i * 0.006, until + 0.26 + i * 0.006, 0, 1, Easing.in(Easing.cubic))
                  return (
                    <span key={i} style={{ display: 'inline-block', whiteSpace: 'pre', opacity: go(t, a, a + 0.16, 0, 1, Easing.linear) * (1 - gone), transform: `translateY(${(1 - y) * (swap ? 0.72 : 0.5) - gone * 0.42}em) rotateX(${(1 - y) * -58}deg) scale(${0.86 + 0.14 * y})`, transformOrigin: '50% 100%', filter: `blur(${(1 - y) * 14 + gone * 12}px)`, ...(bold && spectrum ? { backgroundImage: 'linear-gradient(100deg,#e2533f,#e0a03a 24%,#35b184 46%,#3f86e8 70%,#8a5fe6)', backgroundSize: '520% 100%', backgroundPosition: `${(i / Math.max(1, part.length - 3)) * 100}% 0`, WebkitBackgroundClip: 'text', color: 'transparent', paddingBottom: '0.24em', marginBottom: '-0.24em' } : {}) }}>{ch}</span>
                  )
                })}
              </span>
            )
          })}
        </div>
      ))}
    </div>
  )
}
