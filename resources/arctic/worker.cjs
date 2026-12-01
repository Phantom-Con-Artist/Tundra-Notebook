// Runs the conversion engine off the main thread. Pure text in, text out: no files, no network.
const { parentPort } = require('worker_threads')
const engine = require('./arctic_wasm.js')

const ALLOWED = new Set(['ipynbToPy', 'pyToIpynb'])
parentPort.on('message', ({ id, method, args }) => {
  try {
    if (!ALLOWED.has(method)) throw new Error('Unknown request.')
    parentPort.postMessage({ id, ok: true, result: engine[method](...args) })
  } catch (err) {
    parentPort.postMessage({ id, ok: false, error: String((err && err.message) || err) })
  }
})
