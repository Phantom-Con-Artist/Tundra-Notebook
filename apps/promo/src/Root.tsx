import { Composition } from 'remotion'
import '@fontsource-variable/ysabeau-office/wght.css'
import '@fontsource/commit-mono/400.css'
import { Film, FPS, LENGTH } from './Film'

export const Root = () => <Composition id="Film" component={Film} width={1920} height={1080} fps={FPS} durationInFrames={LENGTH} />
