// Evaluated by Node-API only when reporting an uncaught exception.
(function errorDetails (thrown, isNativeError) {
  'use strict'

  const result = { name: undefined, frames: [] }
  if (!isNativeError && !(thrown instanceof Error)) return result

  try {
    result.name = thrown.name
  } catch {
    // A getter or proxy can throw. The binding supplies a fixed fallback.
  }

  // Never use the value of .stack: multiline messages can look exactly like frames.
  // Interrupt lazy formatting so V8 doesn't cache our result in the application's Error.
  const stop = new Error('Stop stack formatting')
  let sites
  function capture (target) {
    sites = undefined
    try {
      void target.stack
    } catch (error) {
      if (error === stop) return sites
    }
  }

  const original = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  if (original && !original.writable) return result

  try {
    Object.defineProperty(Error, 'prepareStackTrace', {
      configurable: true,
      value (target, frames) {
        // For forwarding proxies V8 receives the underlying Error.
        if (target === stop || target === thrown || !isNativeError) sites = frames
        throw stop
      },
    })
    let sample
    let trace
    try {
      sample = capture(stop)?.[0]
      trace = capture(thrown)
    } finally {
      if (original) Object.defineProperty(Error, 'prepareStackTrace', original)
      else Reflect.deleteProperty(Error, 'prepareStackTrace')
    }

    // Use the native CallSite methods, which reject fabricated receivers.
    if (!sample || !trace) return result
    const site = Object.getPrototypeOf(sample)
    result.frames = Array.from(trace, frame => ({
      function: site.getFunctionName.call(frame),
      file: site.getFileName.call(frame),
      line: site.getLineNumber.call(frame),
      column: site.getColumnNumber.call(frame),
    }))
  } catch {
    // A locked formatter or invalid call site leaves the stack incomplete.
  }
  return result
})
