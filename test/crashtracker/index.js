'use strict'

const assert = require('node:assert')
const { existsSync, rmSync } = require('node:fs')
const http = require('node:http')
const path = require('node:path')
const { execSync, exec } = require('node:child_process')

let currentTest
let PORT
const MAX_BODY_SIZE = 10 * 1024 * 1024
const TELEMETRY = '/telemetry/proxy/api/v2/apmtelemetry'
const ERRORS_INTAKE = '/evp_proxy/v4/api/v2/errorsintake'

execSync('yarn install', getExecOptions())

rmSync(path.join(__dirname, 'stdout.log'), { force: true })
rmSync(path.join(__dirname, 'stderr.log'), { force: true })

const timeout = setTimeout(() => {
  const stdoutLog = path.join(__dirname, 'stdout.log')
  const stderrLog = path.join(__dirname, 'stderr.log')
  if (existsSync(stdoutLog)) {
    execSync(`cat ${stdoutLog}`, getExecOptions())
  } else {
    console.error('stdout.log not found (crashtracker-receiver may not have started)')
  }
  if (existsSync(stderrLog)) {
    execSync(`cat ${stderrLog}`, getExecOptions())
  } else {
    console.error('stderr.log not found (crashtracker-receiver may not have started)')
  }

  throw new Error('No crash report received before timing out.')
}, 60_000)

const server = http.createServer((req, res) => {
  if (req.method !== 'POST' || ![TELEMETRY, ERRORS_INTAKE].includes(req.url)) {
    res.writeHead(404).end()
    return
  }

  const chunks = []
  let bodySize = 0
  let bodyTooLarge = false
  req.on('data', (chunk) => {
    if (bodyTooLarge) return

    bodySize += chunk.length
    if (bodySize > MAX_BODY_SIZE) {
      bodyTooLarge = true
      res.writeHead(413).end()
      return
    }

    chunks.push(chunk)
  })
  req.on('end', () => {
    if (bodyTooLarge) return

    const raw = Buffer.concat(chunks, bodySize).toString()
    let body
    try {
      body = JSON.parse(raw)
    } catch {
      res.writeHead(400).end()
      return
    }

    const logPayload = req.url === TELEMETRY ? body?.payload?.logs?.[0] : body?.error
    if (!logPayload) {
      res.writeHead(400).end()
      return
    }

    if (!currentTest && logPayload.is_crash) {
      throw new Error('Received unexpected crash report with no active test.')
    }

    res.writeHead(200).end()

    const tags = (req.url === TELEMETRY ? logPayload.tags : body.ddtags)?.split(',') ?? []
    currentTest?.({ endpoint: req.url, raw, logPayload, tags })
  })
})

server.listen(async () => {
  PORT = server.address().port

  await testReceiverValidation()
  await testSegfault()
  await testWasmOobThenSegfault()
  await testWasmOobThenKilledSegfault()
  await testWasmOobThenKilledSigbus()
  await testWasmOobAppNeedsTrapHandler()
  await testUnhandledError('app-uncaught-exception', 'TypeError', 'myFaultyFunction')
  await testUnhandledError('app-uncaught-exception getter', 'TypeError', 'myFaultyFunction')
  await testUnhandledError('app-uncaught-exception formatter', 'TypeError', 'myFaultyFunction')
  await testUnhandledError('app-uncaught-exception name', 'uncaughtException', 'myFaultyFunction')
  await testUnhandledError('app-uncaught-exception rejection-name', 'UnhandledPromiseRejection', 'myFaultyFunction')
  await testUnhandledError('app-uncaught-exception zero-limit', 'TypeError', 'myFaultyFunction')
  await testUnhandledError('app-uncaught-exception formatted', 'TypeError')
  await testUnhandledError('app-uncaught-exception locked', 'TypeError')
  await testUnhandledError('app-uncaught-exception fake', 'TypeError')
  // vm.runInNewContext decorates the stack before the monitor runs.
  await testUnhandledError('app-uncaught-exception-cross-context', 'TypeError')
  // Only the direct throw has a verifiable identity. Never enter a proxy's stack trap.
  await testUnhandledError('app-uncaught-exception-proxy-error direct', 'TypeError', 'customerProxyHandler')
  await testUnhandledError('app-uncaught-exception-proxy-error', 'TypeError')
  await testUnhandledError('app-uncaught-exception-proxy-error before', 'TypeError')
  await testUnhandledError('app-uncaught-exception-proxy-error delegate', 'TypeError')
  await testUnhandledError('app-uncaught-exception-non-error', 'uncaughtException')
  await testUnhandledError('app-uncaught-exception-non-error object', 'uncaughtException')
  await testUnhandledError('app-unhandled-rejection', 'Error', 'myAsyncFaultyFunction')
  await testUnhandledError('app-unhandled-rejection name', 'unhandledRejection', 'myAsyncFaultyFunction')
  // Node wraps a rejected string before passing it to the monitor.
  await testUnhandledError('app-unhandled-rejection-non-error', 'UnhandledPromiseRejection')

  clearTimeout(timeout)
  server.close()
})

async function testReceiverValidation () {
  console.log('Running test: testReceiverValidation')

  const logPayload = { is_crash: false, padding: '' }
  const body = { payload: { logs: [logPayload] } }
  const baseBody = JSON.stringify(body)
  const paddingSize = MAX_BODY_SIZE - Buffer.byteLength(baseBody)
  logPayload.padding = 'x'.repeat(paddingSize)
  const validBodyText = JSON.stringify(body)
  const validBody = Buffer.from(validBodyText)
  assert.strictEqual(validBody.length, MAX_BODY_SIZE)
  const extraByte = Buffer.from('x')
  const oversizedBody = Buffer.concat([validBody, extraByte])

  const [validStatus, invalidStatus, missingPayloadStatus, oversizedStatus] = await Promise.all([
    sendReceiverRequest(validBody),
    sendReceiverRequest('not JSON'),
    sendReceiverRequest('{}'),
    sendReceiverRequest(oversizedBody),
  ])

  assert.strictEqual(validStatus, 200)
  assert.strictEqual(invalidStatus, 400)
  assert.strictEqual(missingPayloadStatus, 400)
  assert.strictEqual(oversizedStatus, 413)
}

/**
 * @param {string | Buffer} body
 * @returns {Promise<number>}
 */
function sendReceiverRequest (body) {
  return new Promise((resolve, reject) => {
    const request = http.request({
      port: PORT,
      method: 'POST',
      path: TELEMETRY,
      headers: { 'content-type': 'application/json' },
    }, (response) => {
      if (response.statusCode === undefined) {
        response.resume()
        reject(new Error('Receiver response did not include a status code'))
        return
      }

      response.resume()
      response.once('end', () => resolve(response.statusCode))
    })

    request.once('error', reject)
    request.end(body)
  })
}

async function testSegfault () {
  console.log('Running test: testSegfault')

  const { reports } = await runAppCollectingReports('app-seg-fault')
  assert.strictEqual(reports.length, 1)
  const [{ logPayload, tags }] = reports
  const stackTrace = JSON.parse(logPayload.message).error.stack.frames
  const boomFrame = stackTrace.find(frame => frame.function?.toLowerCase().includes('segfaultify'))

  if (existsSync('/etc/alpine-release')) {
    console.log('[segfault] Received crash report. Skipping stack trace test since it is currently unsupported for Alpine.')
  } else {
    assert(boomFrame, '[segfault] Expected stack frame for crashing function not found.')
  }

  assert(tags.includes('profiler_serializing:1'), '[segfault] Expected profiler_serializing:1 tag not found.')
}

// V8 supports its Wasm trap handler on Linux arm64 only from Node 22 (`src/trap-handler/trap-handler.h`).
// Before, out-of-bounds loads are checked inline and raise no signal: there is nothing to filter.
const wasmTrapHandlerSupported = !(process.platform === 'linux' && process.arch === 'arm64'
  && Number(process.versions.node.split('.', 1)[0]) < 22)

async function testWasmOobThenSegfault () {
  console.log('Running test: testWasmOobThenSegfault')
  if (!wasmTrapHandlerSupported) {
    console.log('[wasm-oob] Skipped: no Wasm trap handler in this Node on linux-arm64.')
    return
  }

  const { reports } = await runAppCollectingReports('--allow-natives-syntax app-wasm-oob-then-seg-fault')

  assert.strictEqual(reports.length, 1, `[wasm-oob] Expected 1 crash report, got ${reports.length}.`)
  assert(reports[0].tags.includes('profiler_serializing:1'), '[wasm-oob] Expected the report of the real crash.')
}

async function testWasmOobThenKilledSegfault () {
  console.log('Running test: testWasmOobThenKilledSegfault')
  if (!wasmTrapHandlerSupported) {
    console.log('[wasm-oob-kill] Skipped: no Wasm trap handler in this Node on linux-arm64.')
    return
  }

  const { reports } = await runAppCollectingReports('--allow-natives-syntax app-wasm-oob-then-seg-fault SIGSEGV')

  assert.strictEqual(reports.length, 1, `[wasm-oob-kill] Expected 1 crash report, got ${reports.length}.`)
  assert(reports[0].tags.includes('profiler_serializing:1'), '[wasm-oob-kill] Expected the report of the real crash.')
  assert(reports[0].tags.includes('si_signo_human_readable:SIGSEGV'), '[wasm-oob-kill] Expected a SIGSEGV report.')
  // On macOS, a signal sent by kill carries the si_code of the thread's last real fault, not SI_USER.
  if (process.platform === 'linux') {
    assert(reports[0].tags.includes('si_code_human_readable:SI_USER'), '[wasm-oob-kill] Expected a SIGSEGV sent by kill.')
  }
}

// macOS: SIGBUS is V8's trap signal, and a SIGBUS sent by kill looks kernel-generated (XNU fills its
// siginfo like a fault's), so it reaches V8, which returns false outside Wasm code: still reported.
// Linux: SIGBUS is not V8's trap signal, so the filter reports it without calling V8.
// This checks the report only; the V8 state issue of passing it such a signal has no simple test.
async function testWasmOobThenKilledSigbus () {
  console.log('Running test: testWasmOobThenKilledSigbus')
  if (!wasmTrapHandlerSupported) {
    console.log('[wasm-oob-sigbus] Skipped: no Wasm trap handler in this Node on linux-arm64.')
    return
  }

  const { reports } = await runAppCollectingReports('--allow-natives-syntax app-wasm-oob-then-seg-fault SIGBUS')

  assert.strictEqual(reports.length, 1, `[wasm-oob-sigbus] Expected 1 crash report, got ${reports.length}.`)
  assert(reports[0].tags.includes('profiler_serializing:1'), '[wasm-oob-sigbus] Expected the report of the real crash.')
  assert(reports[0].tags.includes('si_signo_human_readable:SIGBUS'), '[wasm-oob-sigbus] Expected a SIGBUS report.')
}

// Control: the app refuses to run without the trap handler, so the Wasm tests above cannot pass
// without taking the signal path.
async function testWasmOobAppNeedsTrapHandler () {
  console.log('Running test: testWasmOobAppNeedsTrapHandler')
  // Node added this flag in v20.15 and v22.2; V8 has no flag to turn the trap handler off.
  if (!process.allowedNodeEnvironmentFlags.has('--disable-wasm-trap-handler')) {
    console.log('[wasm-oob-control] Skipped: this Node has no --disable-wasm-trap-handler.')
    return
  }

  const { reports, code } = await runAppCollectingReports(
    '--allow-natives-syntax --disable-wasm-trap-handler app-wasm-oob-then-seg-fault',
  )

  assert.strictEqual(code, 1, `[wasm-oob-control] Expected exit code 1, got ${code}.`)
  assert.strictEqual(reports.length, 0, `[wasm-oob-control] Expected no crash report, got ${reports.length}.`)
}

async function testUnhandledError (script, expectedType, expectedFrame) {
  console.log('Running test: testUnhandledError', script)
  // Exception fixtures wait for the receiver before exiting.
  const { events, code, stderr } = await runAppCollectingReports(script, 0)
  assert.strictEqual(code, 1, stderr)
  if (script === 'app-uncaught-exception') assert.match(stderr, /TypeError: CT_PRIVATE_MESSAGE/)

  for (const endpoint of [TELEMETRY, ERRORS_INTAKE]) {
    const received = events.filter(event => event.endpoint === endpoint)
    const pings = received.filter(event => !event.logPayload.is_crash && event.tags.includes('is_crash_ping:true'))
    assert.strictEqual(pings.length, 1, `${endpoint} ping`)
    assert.strictEqual(received.filter(event => event.logPayload.is_crash).length, 1, `${endpoint} report`)
  }
  for (const { endpoint, raw, logPayload } of events) {
    assert.doesNotMatch(raw, /CT_PRIVATE_/)
    const payload = endpoint === TELEMETRY ? JSON.parse(logPayload.message) : logPayload
    const diagnostic = payload.error ?? payload
    assert(diagnostic.message.includes(`type '${expectedType}'. Message: <no message>`), diagnostic.message)
    if (!logPayload.is_crash) continue

    if (expectedFrame) {
      const { frames, incomplete } = diagnostic.stack
      assert.strictEqual(incomplete, false)
      assert.strictEqual(frames[0].function, expectedFrame)
      assert.strictEqual(path.basename(frames[0].file), `${script.split(' ', 1)[0]}.js`)
      assert(frames[0].line > 0 && frames[0].column > 0)
    } else if (endpoint === TELEMETRY) {
      assert.strictEqual(diagnostic.stack.incomplete, true)
      assert.deepStrictEqual(diagnostic.stack.frames, [])
    } else {
      // Errors intake omits empty stacks.
      assert.strictEqual(diagnostic.stack, undefined)
    }
  }
}

function runAppCollectingReports (command, gracePeriod = 2000) {
  return new Promise((resolve, reject) => {
    const events = []
    currentTest = event => events.push(event)

    const child = exec(`node ${command}`, getExecOptions({
      env: { ...process.env, PORT },
    }))
    let stderr = ''
    child.stderr.on('data', (chunk) => {
      stderr += chunk
    })

    child.on('error', (err) => {
      currentTest = undefined
      reject(new Error(`Child process for "${command}" failed to start`, { cause: err }))
    })

    child.on('close', (code) => {
      // Grace period for a crash report sent just before the process died.
      setTimeout(() => {
        currentTest = undefined
        const reports = events.filter(event => event.endpoint === TELEMETRY && event.logPayload.is_crash)
        resolve({ reports, events, code, stderr })
      }, gracePeriod)
    })
  })
}

/**
 * @param {import('node:child_process').ExecOptions} [options]
 * @returns {import('node:child_process').ExecOptions}
 */
function getExecOptions (options) {
  return {
    cwd: __dirname,
    stdio: 'inherit',
    uid: process.getuid(),
    gid: process.getgid(),
    ...options,
  }
}
