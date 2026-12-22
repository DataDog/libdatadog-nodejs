'use strict'

const assert = require('node:assert/strict')

const libdatadog = require('../..')

const { initTestCrashtracker } = require('./test-utils')

const crashtracker = libdatadog.load('crashtracker')

initTestCrashtracker()
crashtracker.beginProfilerSerializing()

const mode = process.argv[2]
let messageReads = 0
if (mode === 'formatter' || mode === 'locked') {
  Object.defineProperty(Error, 'prepareStackTrace', {
    configurable: mode !== 'locked',
    writable: mode !== 'locked',
    value: () => 'CT_PRIVATE_FORMATTER',
  })
}

process.on('uncaughtExceptionMonitor', (e, origin) => {
  const original = Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace')
  const limit = Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit')
  crashtracker.reportUncaughtExceptionMonitor(e, origin)
  assert.deepEqual(Object.getOwnPropertyDescriptor(Error, 'prepareStackTrace'), original)
  assert.deepEqual(Object.getOwnPropertyDescriptor(Error, 'stackTraceLimit'), limit)
  assert.equal(messageReads, 0)
  if (mode === 'formatter' || mode === 'locked') assert.equal(e.stack, 'CT_PRIVATE_FORMATTER')
})

function myFaultyFunction () {
  const error = new TypeError('CT_PRIVATE_MESSAGE\n    at CT_PRIVATE_FRAME (/CT_PRIVATE_FILE.js:1:2)')
  switch (mode) {
    case 'zero-limit': {
      Object.defineProperty(Error, 'stackTraceLimit', { value: 0, writable: false })
      break
    }
    case 'rejection-name': {
      Object.defineProperty(error, 'name', { value: 'UnhandledPromiseRejection' })
      break
    }
    case 'name': {
      Object.defineProperty(error, 'name', { value: 'CT_PRIVATE_NAME' })
      break
    }
    case 'formatted': {
      void error.stack
      break
    }
    case 'getter': {
      Object.defineProperty(error, 'message', {
        get () {
          messageReads++
          return 'CT_PRIVATE_GETTER'
        },
      })
      break
    }
    case 'fake': {
      Object.defineProperty(error, 'stack', {
        get () {
          const prepare = Reflect.get(Error, 'prepareStackTrace')
          return prepare?.(error, [{
            getFunctionName: () => 'CT_PRIVATE_FAKE_FRAME',
            getFileName: () => 'CT_PRIVATE_FAKE_FILE',
            getLineNumber: () => 1,
            getColumnNumber: () => 2,
          }])
        },
      })
      break
    }
  }
  throw error
}

myFaultyFunction()
