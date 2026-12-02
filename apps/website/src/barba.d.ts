/** Barba ships no types. Only what this site uses. */
declare module '@barba/core' {
  interface Page { container: HTMLElement; namespace?: string; html: string }
  interface Data { current: Page; next: Page }
  interface Transition {
    name: string
    custom?: (d: Data) => boolean
    leave?: (d: Data) => unknown
    beforeEnter?: (d: Data) => unknown
    enter?: (d: Data) => unknown
    after?: (d: Data) => unknown
  }
  const barba: { init: (o: { timeout?: number; preventRunning?: boolean; prevent?: (d: { el: HTMLElement; href: string }) => boolean; transitions: Transition[] }) => void }
  export default barba
}
