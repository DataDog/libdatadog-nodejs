'use strict'

const crypto = require('node:crypto')

/**
 * @param {'sha256' | 'sha512'} algorithm
 * @param {Uint8Array} contents
 */
function hashFile (algorithm, contents) {
  return crypto.createHash(algorithm).update(contents).digest('hex')
}

module.exports = { hashFile }
