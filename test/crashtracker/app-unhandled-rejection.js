'use strict'

const libdatadog = require('../..')

const { initTestCrashtracker } = require('./test-utils')

const crashtracker = libdatadog.load('crashtracker')

initTestCrashtracker()
crashtracker.beginProfilerSerializing()

process.on('uncaughtExceptionMonitor', (e, origin) => {
  crashtracker.reportUncaughtExceptionMonitor(e, origin)
})

async function myAsyncFaultyFunction () {
  const error = new Error('CT_PRIVATE_ASYNC\n    at CT_PRIVATE_ASYNC_FRAME (/async.js:1:2)')
  if (process.argv[2] === 'name') Object.defineProperty(error, 'name', { value: 'CT_PRIVATE_ASYNC_NAME' })
  throw error
}

myAsyncFaultyFunction() // eslint-disable-line unicorn/prefer-top-level-await
