'use strict'

// eslint-disable-next-line n/no-unsupported-features/node-builtins -- Older runtimes use the standalone WASM encoder.
const { constants, zstdCompressSync } = require('node:zlib')

/** @type {typeof import('@datadog/libdatadog-wasm/zstd') | undefined} */
let fallback

/**
 * @param {Uint8Array} body
 * @param {number} level
 */
function compressZstd (body, level) {
  if (typeof zstdCompressSync === 'function') {
    return zstdCompressSync(body, {
      // eslint-disable-next-line n/no-unsupported-features/node-builtins -- Available with zstdCompressSync.
      params: { [constants.ZSTD_c_compressionLevel]: level },
    })
  }

  // eslint-disable-next-line n/no-missing-require -- wasm-bindgen ships this snippet inside the WASM package.
  fallback ??= require('@datadog/libdatadog-wasm/zstd')
  return fallback.zstd_compress(body, level)
}

module.exports = { compressZstd }
