'use strict'

/* eslint-disable unicorn/prefer-event-target -- Node stream mocks use EventEmitter. */

const assert = require('node:assert/strict')
const { AsyncLocalStorage } = require('node:async_hooks')
const crypto = require('node:crypto')
const { EventEmitter } = require('node:events')
const http = require('node:http')
const https = require('node:https')
const { test } = require('node:test')

const { RemoteConfigFetcher, setStorage } = require('../remote-config')

const CONFIG_PATH = 'datadog/2/ASM_FEATURES/asm-features-1/config'

function fetcherOptions () {
  return {
    clientId: 'client-id',
    runtimeId: 'runtime-id',
    service: 'service',
    env: 'env',
    appVersion: '1.0.0',
    tags: [],
    processTags: [],
    language: 'nodejs',
    tracerVersion: '1.0.0',
    url: 'https://datadoghq.com',
    timeoutMs: 5000,
    apiKey: 'api-key',
    hostname: 'host',
  }
}

test('keeps remote config out of the universal WASM entry point', () => {
  const wasm = require('../wasm')

  assert.strictEqual(wasm.RemoteConfigFetcher, undefined)
  assert.strictEqual(wasm.setStorage, undefined)
  assert.strictEqual(typeof RemoteConfigFetcher, 'function')
})

test('verifies agent files using Node hashes before applying them', async (t) => {
  const bytes = Buffer.from('{"enabled":true}')
  const sha256 = '26b3426b2593763c96d0890b4a77a0bbf66d13fc512b0c6b138a23c290f30a2a'
  const sha512 = '5f9fd1cb13b3e55727341631d1bc18a0ae93a33d29179b7c4d681f5818cfb3d5e84a'
    + 'eb978790501575b426b831f272f5ff5e2b4cc5eb8cf00cce8bf4372e7d71'
  const sha512Path = CONFIG_PATH.replace('asm-features-1', 'asm-features-2')
  const mismatchedPath = CONFIG_PATH.replace('asm-features-1', 'asm-features-3')
  const hashesByPath = {
    [CONFIG_PATH]: { sha256, sha512: '0'.repeat(128) },
    [sha512Path]: { sha512 },
    [mismatchedPath]: { sha256: '0'.repeat(64), sha512 },
  }
  const paths = Object.keys(hashesByPath)
  const targets = Object.fromEntries(paths.map(path => [
    path,
    { custom: { v: 1 }, hashes: hashesByPath[path], length: bytes.length },
  ]))
  const body = JSON.stringify({
    targets: Buffer.from(JSON.stringify({
      signed: { custom: { opaque_backend_state: '' }, targets, version: 1 },
    })).toString('base64'),
    client_configs: paths,
    target_files: paths.map(path => ({ path, raw: bytes.toString('base64') })),
  })

  const requests = []
  const server = http.createServer((incoming, response) => {
    let requestBody = ''
    incoming.setEncoding('utf8')
    incoming.on('data', (chunk) => {
      requestBody += chunk
    })
    incoming.once('end', () => {
      requests.push(JSON.parse(requestBody))
      response.setHeader('connection', 'close')
      response.end(body)
    })
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  t.after(() => new Promise(resolve => server.close(resolve)))

  const options = {
    ...fetcherOptions(),
    apiKey: undefined,
    url: `http://127.0.0.1:${server.address().port}`,
  }
  const fetcher = new RemoteConfigFetcher(options)
  const { createHash } = crypto
  let failSha512 = false
  const digest = t.mock.method(crypto, 'createHash', (algorithm) => {
    if (failSha512 && algorithm === 'sha512') {
      throw new Error('SHA-512 unavailable')
    }
    return createHash(algorithm)
  })

  const changes = await fetcher.fetchChanges()
  assert.strictEqual(changes.length, 2)
  assert.deepStrictEqual(new Set(changes.map(change => change.path)), new Set([CONFIG_PATH, sha512Path]))
  const algorithms = digest.mock.calls.map(call => call.arguments[0])
  assert.strictEqual(algorithms.length, 3)
  assert.strictEqual(algorithms.filter(algorithm => algorithm === 'sha256').length, 2)
  assert(algorithms.includes('sha512'))

  failSha512 = true
  const failingFetcher = new RemoteConfigFetcher(options)
  const partialChanges = await failingFetcher.fetchChanges()
  assert.deepStrictEqual(partialChanges.map(change => change.path), [CONFIG_PATH])
  await failingFetcher.fetchChanges()
  assert.match(requests[2].client.state.error, /SHA-512 unavailable/)
})

test('exports agentless remote config from the dedicated entry point', async () => {
  const requests = []
  const storage = new AsyncLocalStorage()
  const storageValue = {}
  const observedStorageValues = []
  const originalRequest = https.request

  /** @param {() => void} callback */
  function runInStorage (callback) {
    storage.run(storageValue, callback)
  }

  /**
   * @param {import('node:https').RequestOptions} options
   * @param {(response: import('node:http').IncomingMessage) => void} onResponse
   */
  function request (options, onResponse) {
    observedStorageValues.push(storage.getStore())
    const outgoing = new EventEmitter()
    const chunks = []

    /**
     * @param {string | Uint8Array} chunk
     */
    outgoing.write = function write (chunk) {
      chunks.push(Buffer.from(chunk))
    }
    outgoing.end = () => {
      requests.push({ body: Buffer.concat(chunks), options })
      queueMicrotask(() => {
        const response = new EventEmitter()
        response.statusCode = 200
        response.rawHeaders = []
        onResponse(response)
        response.emit('end')
      })
    }
    return outgoing
  }
  https.request = request
  setStorage(runInStorage)

  try {
    const fetcher = new RemoteConfigFetcher(fetcherOptions())
    assert.deepStrictEqual(
      fetcher.setProductCapabilities(['ASM_FEATURES'], ['ASM_ACTIVATION']),
      [],
    )
    fetcher.setExtraServices(['extra-service'])

    await assert.rejects(fetcher.fetchChanges())
    assert.strictEqual(observedStorageValues.some(value => value !== storageValue), false)
    assert(observedStorageValues.length > 0)

    let configRequest
    for (const request of requests) {
      if (request.options.path === '/api/v0.1/configurations') {
        configRequest = request
        break
      }
    }
    assert(configRequest)
    assert.strictEqual(configRequest.options.headers['dd-api-key'], 'api-key')
    assert.strictEqual(configRequest.options.method, 'POST')
    assert(configRequest.body.length > 0)
  } finally {
    setStorage(runWithoutStorage)
    https.request = originalRequest
  }
})

test('rejects an aborted agentless remote config response', async () => {
  const originalRequest = https.request
  let requestCount = 0

  /**
   * @param {import('node:https').RequestOptions} requestOptions
   * @param {(response: import('node:http').IncomingMessage) => void} onResponse
   */
  function request (requestOptions, onResponse) {
    assert.strictEqual(typeof requestOptions.method, 'string')
    requestCount++
    const outgoing = new EventEmitter()
    outgoing.write = () => {}
    outgoing.end = () => {
      queueMicrotask(() => {
        const response = new EventEmitter()
        response.statusCode = 200
        response.rawHeaders = []
        onResponse(response)
        response.emit('aborted')
      })
    }
    return outgoing
  }

  https.request = request
  try {
    const fetcher = new RemoteConfigFetcher(fetcherOptions())

    await assert.rejects(fetcher.fetchChanges(), /response aborted/)
    assert(requestCount > 0)
  } finally {
    https.request = originalRequest
  }
})

/** @param {() => void} callback */
function runWithoutStorage (callback) {
  callback()
}

test('keeps the WASM remote config validation contract', () => {
  const fetcher = new RemoteConfigFetcher(fetcherOptions())

  assert.deepStrictEqual(
    fetcher.setProductCapabilities(
      ['ASM_FEATURES', 'NOT_A_PRODUCT'],
      ['ASM_ACTIVATION', 'NOT_A_CAPABILITY'],
    ),
    ['NOT_A_PRODUCT', 'NOT_A_CAPABILITY'],
  )
  assert.throws(
    () => fetcher.setConfigState(CONFIG_PATH, 42),
    /Unknown apply state 42/,
  )
  assert.strictEqual(typeof setStorage, 'function')
})
