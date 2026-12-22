'use strict'

const assert = require('node:assert/strict')

const libdatadog = require('../..')

const { initTestCrashtracker } = require('./test-utils')

const crashtracker = libdatadog.load('crashtracker')

initTestCrashtracker()
crashtracker.beginProfilerSerializing()

let conversions = 0
process.on('uncaughtExceptionMonitor', (e, origin) => {
  const before = conversions
  crashtracker.reportUncaughtExceptionMonitor(e, origin)
  assert.equal(conversions, before)
})

if (process.argv[2] === 'object') {
  throw {
    name: 'TypeError',
    toString () {
      conversions++
      return 'CT_PRIVATE_COERCION'
    },
  }
}
throw 'CT_PRIVATE_THROW'
