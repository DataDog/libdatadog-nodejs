'use strict'

const assert = require('node:assert')

const libdatadog = require('../..')

const { initTestCrashtracker } = require('./test-utils')

const crashtracker = libdatadog.load('crashtracker')

// Module with 1 page (64 KiB) of memory and `load(addr: i32) -> i32` doing `i32.load`.
const wasm = new Uint8Array([
  0x00,
  0x61,
  0x73,
  0x6D,
  0x01,
  0x00,
  0x00,
  0x00, // magic, version
  0x01,
  0x06,
  0x01,
  0x60,
  0x01,
  0x7F,
  0x01,
  0x7F, // type: (i32) -> i32
  0x03,
  0x02,
  0x01,
  0x00, // function: type 0
  0x05,
  0x03,
  0x01,
  0x00,
  0x01, // memory: min 1 page
  0x07,
  0x08,
  0x01,
  0x04,
  0x6C,
  0x6F,
  0x61,
  0x64,
  0x00,
  0x00, // export "load"
  0x0A,
  0x09,
  0x01,
  0x07,
  0x00,
  0x20,
  0x00,
  0x28,
  0x02,
  0x00,
  0x0B, // code: local.get 0; i32.load
])
const { load } = new WebAssembly.Instance(new WebAssembly.Module(wasm)).exports

// Without V8's trap handler, out-of-bounds loads are checked inline and never raise a signal, so
// this test would pass without the filter. Needs `--allow-natives-syntax` (V8 test function).
assert.ok(new Function('return %IsWasmTrapHandlerEnabled()')(), 'Wasm trap handler is disabled')

initTestCrashtracker()

// V8 turns these out-of-bounds faults into catchable errors: crashtracker must not report them.
for (let i = 0; i < 3; i++) {
  assert.throws(() => load(65_536 * (i + 1)), WebAssembly.RuntimeError)
}

// The real crash is the only one reported; the tag tells it apart from a Wasm fault report.
crashtracker.beginProfilerSerializing()
const killSignal = process.argv[2] // optional: 'SIGSEGV' or 'SIGBUS'
if (killSignal) {
  // Signal sent by a process, not a fault: it must be reported.
  process.kill(process.pid, killSignal)
} else {
  require('@datadog/segfaultify').segfaultify()
}
