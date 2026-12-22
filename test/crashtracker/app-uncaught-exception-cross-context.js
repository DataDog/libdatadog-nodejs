'use strict'

const vm = require('node:vm')

const libdatadog = require('../..')

const { initTestCrashtracker } = require('./test-utils')

const crashtracker = libdatadog.load('crashtracker')

initTestCrashtracker()
crashtracker.beginProfilerSerializing()

/**
 * @param {unknown} error
 * @param {string} origin
 */
function reportUncaughtException (error, origin) {
  crashtracker.reportUncaughtExceptionMonitor(error, origin)
}

function customerVmHandler () {
  vm.runInNewContext(String.raw`throw new TypeError("CT_PRIVATE_VM\n    at CT_PRIVATE_VM_FRAME (/vm.js:1:2)")`)
}

process.on('uncaughtExceptionMonitor', reportUncaughtException)

customerVmHandler()
