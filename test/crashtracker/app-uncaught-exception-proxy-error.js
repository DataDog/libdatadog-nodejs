'use strict'

const assert = require('node:assert/strict')

const libdatadog = require('../..')

const { initTestCrashtracker } = require('./test-utils')

const crashtracker = libdatadog.load('crashtracker')

initTestCrashtracker()
crashtracker.beginProfilerSerializing()

const mode = process.argv[2]
let stackReads = 0

/**
 * @param {unknown} error
 * @param {string} origin
 */
function reportUncaughtException (error, origin) {
  const before = stackReads
  crashtracker.reportUncaughtExceptionMonitor(error, origin)
  assert.equal(stackReads, before)
}

function CT_PRIVATE_UNRELATED () {
  return new Error('CT_PRIVATE_OTHER_ERROR').stack
}

/**
 * @param {TypeError} target
 * @param {string | symbol} property
 */
function getErrorProperty (target, property) {
  if (property === 'stack') {
    stackReads++
    if (mode === 'delegate') return CT_PRIVATE_UNRELATED()
    if (mode === 'before') CT_PRIVATE_UNRELATED()
  }
  return Reflect.get(target, property, target)
}

function customerProxyHandler () {
  const error = new TypeError('CT_PRIVATE_PROXY\n    at CT_PRIVATE_PROXY_FRAME (/proxy.js:1:2)')
  if (mode === 'direct') throw error
  throw new Proxy(error, { get: getErrorProperty })
}

process.on('uncaughtExceptionMonitor', reportUncaughtException)

customerProxyHandler()
