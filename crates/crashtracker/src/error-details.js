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

  // A proxy can forward .stack to any Error. Node-API cannot verify its target.
  if (!isNativeError) return result

  // Never use the value of .stack: multiline messages can look exactly like frames.
  // Interrupt lazy formatting so V8 doesn't cache our result in the application's Error.
  const stop = new Error('Stop stack formatting')
  const original = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  if (original && !original.writable) return result

  try {
    let sites
    Object.defineProperty(Error, 'prepareStackTrace', {
      configurable: true,
      value (target, frames) {
        if (target !== thrown) return original?.value?.call(Error, target, frames)
        sites = frames
        throw stop
      },
    })
    try {
      // Older V8 materializes the stack when reading the descriptor. Newer V8
      // exposes a getter. Only invoke V8's own getter, never an application's.
      // Its identity is independent of the current Error.stackTraceLimit.
      const stack = Object.getOwnPropertyDescriptor(thrown, 'stack')
      if (stack?.get && stack.get === Object.getOwnPropertyDescriptor(stop, 'stack')?.get) {
        stack.get.call(thrown)
      }
    } catch (error) {
      if (error !== stop) return result
    } finally {
      if (original) Object.defineProperty(Error, 'prepareStackTrace', original)
      else Reflect.deleteProperty(Error, 'prepareStackTrace')
    }

    if (!sites) return result
    result.frames = sites.map(frame => ({
      function: frame.getFunctionName(),
      file: frame.getFileName(),
      line: frame.getLineNumber(),
      column: frame.getColumnNumber(),
    }))
  } catch {
    // A locked formatter or invalid call site leaves the stack incomplete.
  }
  return result
})
