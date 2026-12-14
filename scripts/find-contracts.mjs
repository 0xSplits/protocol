#!/usr/bin/env node
// find-contracts.mjs: list every Splits contract an address is involved in.
//
// Usage:
//   node scripts/find-contracts.mjs --snapshot --address $ME [options]
//   RPC_URL=https://... node scripts/find-contracts.mjs --address $ME [options]
//
// Two modes:
//   --snapshot   Look the address up in the indexer snapshot (guides/snapshot.md): every chain the hosted
//                indexer covered, as of a fixed block per chain, with no RPC. Fast, but the rows are
//                candidates to verify: anything that changed after the snapshot is missing.
//   (default)    Scan one chain through an RPC for the current state (guides/find-your-contracts.md).
//
// The RPC URL comes from the RPC_URL environment variable, so an API key in it stays out of your
// shell history and the process list. --rpc <url> also works and wins over RPC_URL.
//
// Options:
//   --address <0x...>        The address to search for (required).
//   --format json|csv        Output format on stdout. Default: json.
//
// Snapshot mode:
//   --snapshot [file|dir|url]
//                            Search contracts-by-address.csv.gz from the snapshot release. With no value it
//                            downloads it from GitHub (about 34 MB). With a file, directory or URL, it reads
//                            that, and manifest.json from the same place.
//   --chain-id <id>          Only rows on this chain.
//
// Live scan (RPC):
//   --rpc <url>              RPC endpoint, if RPC_URL isn't set. It must serve logs back to the oldest deploy block.
//   --chain-id <id>          Expected chain id. Checked against the RPC. Default: whatever the RPC reports.
//   --deployments <file>     Deployments file. Default: ../deployments/<chainId>.json next to this script.
//                            Scans SplitMain, the v2 split factories, and the waterfall, swapper, pass-through
//                            wallet, vesting and liquid split factories, including any `<Name>Alt` entries.
//   --contract Name=0x..[@block]
//                            Add or override one contract (repeatable), e.g. --contract SplitMain=0x2ed6...@4123412.
//                            Without @block the deploy block is found by binary search over eth_getCode,
//                            which needs an archive node.
//   --depth <n>              Nested search depth. 0 = only contracts that name the address directly.
//                            1 (default) = also contracts that pay into those contracts, and so on.
//   --to-block <n>           Scan events up to this block instead of the latest. Current state (owner,
//                            beneficiary, pass-through, controller, liquid split balances) is still read at
//                            the latest block.
//   --max-range <n>          Largest block range for one eth_getLogs request. Default: 20000000.
//   --batch <n>              JSON-RPC batch size for eth_call and friends. Default: 50. Halved for the rest of the run, down
//                            to single requests, whenever the RPC refuses a batch (HTTP 429 and the like).
//   --no-trace               Ethereum mainnet v1 only: don't call debug_traceTransaction for splits whose
//                            recipients can't be recovered from transaction input.
//
// Needs Node.js 18 or newer. No npm install: this file has no dependencies.
// See guides/find-your-contracts.md for what it does and how to check its results by hand.
// Progress goes to stderr, results to stdout:
//   RPC_URL=https://... node scripts/find-contracts.mjs --address $ME > my-contracts.json
//
// Everything here reads public data. It sends no transactions.
// Network access: a live scan only contacts the RPC URL you give it, and never prints that URL.
// --snapshot with no file only downloads the snapshot release from github.com.

import { readFileSync, readdirSync, existsSync, statSync, createReadStream } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { Readable, pipeline } from 'node:stream'
import { createGunzip } from 'node:zlib'

// ---------------------------------------------------------------------------
// keccak-256 (Ethereum's, not NIST SHA3), for event topics, selectors and
// the SplitMain v1 split hash check.
// ---------------------------------------------------------------------------

const KECCAK_RC = [
  0x0000000000000001n, 0x0000000000008082n, 0x800000000000808an, 0x8000000080008000n,
  0x000000000000808bn, 0x0000000080000001n, 0x8000000080008081n, 0x8000000000008009n,
  0x000000000000008an, 0x0000000000000088n, 0x0000000080008009n, 0x000000008000000an,
  0x000000008000808bn, 0x800000000000008bn, 0x8000000000008089n, 0x8000000000008003n,
  0x8000000000008002n, 0x8000000000000080n, 0x000000000000800an, 0x800000008000000an,
  0x8000000080008081n, 0x8000000000008080n, 0x0000000080000001n, 0x8000000080008008n,
]
// KECCAK_ROT[x][y]
const KECCAK_ROT = [
  [0, 36, 3, 41, 18],
  [1, 44, 10, 45, 2],
  [62, 6, 43, 15, 61],
  [28, 55, 25, 21, 56],
  [27, 20, 39, 8, 14],
]
const M64 = (1n << 64n) - 1n
const rotl = (v, n) => (n === 0 ? v : ((v << BigInt(n)) | (v >> BigInt(64 - n))) & M64)

function keccakF(A) {
  const C = new Array(5)
  const B = new Array(25)
  for (let round = 0; round < 24; round++) {
    for (let x = 0; x < 5; x++) C[x] = A[x] ^ A[x + 5] ^ A[x + 10] ^ A[x + 15] ^ A[x + 20]
    for (let x = 0; x < 5; x++) {
      const D = C[(x + 4) % 5] ^ rotl(C[(x + 1) % 5], 1)
      for (let y = 0; y < 5; y++) A[x + 5 * y] ^= D
    }
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++) B[y + 5 * ((2 * x + 3 * y) % 5)] = rotl(A[x + 5 * y], KECCAK_ROT[x][y])
    for (let x = 0; x < 5; x++)
      for (let y = 0; y < 5; y++)
        A[x + 5 * y] = B[x + 5 * y] ^ (~B[((x + 1) % 5) + 5 * y] & M64 & B[((x + 2) % 5) + 5 * y])
    A[0] ^= KECCAK_RC[round]
  }
}

function keccak256(bytes) {
  const rate = 136
  const padLen = rate - (bytes.length % rate)
  const msg = new Uint8Array(bytes.length + padLen)
  msg.set(bytes)
  msg[bytes.length] ^= 0x01
  msg[msg.length - 1] ^= 0x80
  const A = new Array(25).fill(0n)
  for (let off = 0; off < msg.length; off += rate) {
    for (let i = 0; i < rate / 8; i++) {
      let lane = 0n
      for (let b = 7; b >= 0; b--) lane = (lane << 8n) | BigInt(msg[off + i * 8 + b])
      A[i] ^= lane
    }
    keccakF(A)
  }
  let out = ''
  for (let i = 0; i < 4; i++) {
    let lane = A[i]
    for (let b = 0; b < 8; b++) {
      out += Number(lane & 0xffn).toString(16).padStart(2, '0')
      lane >>= 8n
    }
  }
  return '0x' + out
}

const keccakText = (s) => keccak256(new TextEncoder().encode(s))
const topicOf = (sig) => keccakText(sig)
const selectorOf = (sig) => keccakText(sig).slice(0, 10)

// ---------------------------------------------------------------------------
// Minimal ABI decoding. Types: 'address', 'uint', 'bool', 'bytes32',
// '<type>[]', and tuples written as JS arrays of types.
// ---------------------------------------------------------------------------

const isDynamic = (t) => (Array.isArray(t) ? t.some(isDynamic) : t.endsWith('[]'))
const headSize = (t) => (!isDynamic(t) && Array.isArray(t) ? t.reduce((s, x) => s + headSize(x), 0) : 32)

function readWord(buf, pos) {
  if (pos < 0 || pos + 32 > buf.length) throw new Error('abi: out of bounds')
  return BigInt('0x' + (buf.subarray(pos, pos + 32).toString('hex') || '0'))
}

function decodeValue(t, buf, pos) {
  if (Array.isArray(t)) return decodeTuple(t, buf, pos)
  if (t.endsWith('[]')) {
    const inner = t.slice(0, -2)
    const len = readWord(buf, pos)
    if (len > 10000n) throw new Error('abi: array too long')
    const start = pos + 32
    return decodeTuple(new Array(Number(len)).fill(inner), buf, start)
  }
  const w = readWord(buf, pos)
  if (t === 'address') {
    if (w >> 160n) throw new Error('abi: bad address')
    return '0x' + w.toString(16).padStart(40, '0')
  }
  if (t === 'bool') return w !== 0n
  if (t === 'bytes32') return '0x' + w.toString(16).padStart(64, '0')
  return w // uint
}

function decodeTuple(types, buf, base) {
  const out = []
  let head = base
  for (const t of types) {
    if (isDynamic(t)) {
      const off = readWord(buf, head)
      if (off > BigInt(buf.length)) throw new Error('abi: bad offset')
      out.push(decodeValue(t, buf, base + Number(off)))
    } else {
      out.push(decodeValue(t, buf, head))
    }
    head += headSize(t)
  }
  return out
}

const decodeHex = (types, hex) => decodeTuple(types, Buffer.from(hex.replace(/^0x/, ''), 'hex'), 0)
const topicAddr = (topic) => '0x' + topic.slice(26).toLowerCase()
const pad32 = (addr) => '0x' + addr.toLowerCase().replace(/^0x/, '').padStart(64, '0')

// ---------------------------------------------------------------------------
// Events and functions, checked against the contract sources.
// ---------------------------------------------------------------------------

const SPLIT_V2 = ['address[]', 'uint[]', 'uint', 'uint'] // (recipients, allocations, totalAllocation, distributionIncentive)
const SPLIT_V2_SIG = '(address[],uint256[],uint256,uint16)'

const T = {
  // SplitMain (v1). Ethereum mainnet's SplitMain emits only the split address.
  v1CreateFull: topicOf('CreateSplit(address,address[],uint32[],uint32,address)'),
  v1UpdateFull: topicOf('UpdateSplit(address,address[],uint32[],uint32)'),
  v1CreateBare: topicOf('CreateSplit(address)'),
  v1UpdateBare: topicOf('UpdateSplit(address)'),
  v1ControlTransfer: topicOf('ControlTransfer(address,address,address)'),
  // Split factories v2.0, v2.1, v2.2 (three SplitCreated overloads across versions)
  v2Created: topicOf(`SplitCreated(address,${SPLIT_V2_SIG},address,address)`),
  v2CreatedSalt: topicOf(`SplitCreated(address,${SPLIT_V2_SIG},address,address,bytes32)`),
  v2CreatedNonce: topicOf(`SplitCreated(address,${SPLIT_V2_SIG},address,address,uint256)`),
  v2Updated: topicOf(`SplitUpdated(${SPLIT_V2_SIG})`),
  ownershipTransferred: topicOf('OwnershipTransferred(address,address)'),
  waterfallCreated: topicOf('CreateWaterfallModule(address,address,address,address[],uint256[])'),
  swapperCreated: topicOf(
    'CreateSwapper(address,(address,bool,address,address,address,uint32,((address,address),uint32)[]))',
  ),
  ptwCreated: topicOf('CreatePassThroughWallet(address,(address,bool,address))'),
  vestingCreated: topicOf('CreateVestingModule(address,address,uint256)'),
  liquidCreated: topicOf('CreateLS1155Clone(address)'),
  transferSingle: topicOf('TransferSingle(address,address,address,uint256,uint256)'),
  transferBatch: topicOf('TransferBatch(address,address,address,uint256[],uint256[])'),
}

const SEL = {
  createSplit: selectorOf('createSplit(address[],uint32[],uint32,address)'),
  updateSplit: selectorOf('updateSplit(address,address[],uint32[],uint32)'),
  updateAndDistributeETH: selectorOf('updateAndDistributeETH(address,address[],uint32[],uint32,address)'),
  updateAndDistributeERC20: selectorOf('updateAndDistributeERC20(address,address,address[],uint32[],uint32,address)'),
  getHash: selectorOf('getHash(address)'),
  getController: selectorOf('getController(address)'),
  owner: selectorOf('owner()'),
  beneficiary: selectorOf('beneficiary()'),
  passThrough: selectorOf('passThrough()'),
  balanceOf1155: selectorOf('balanceOf(address,uint256)'),
  payoutSplit: selectorOf('payoutSplit()'),
}

// argument layouts after the selector, and where split/accounts/allocations/fee sit
const V1_CALLS = [
  { sel: SEL.createSplit, types: ['address[]', 'uint[]', 'uint', 'address'], split: null, acc: 0, alloc: 1, fee: 2, ctrl: 3 },
  { sel: SEL.updateSplit, types: ['address', 'address[]', 'uint[]', 'uint'], split: 0, acc: 1, alloc: 2, fee: 3 },
  { sel: SEL.updateAndDistributeETH, types: ['address', 'address[]', 'uint[]', 'uint', 'address'], split: 0, acc: 1, alloc: 2, fee: 3 },
  { sel: SEL.updateAndDistributeERC20, types: ['address', 'address', 'address[]', 'uint[]', 'uint', 'address'], split: 0, acc: 2, alloc: 3, fee: 4 },
]

const V2_FACTORY_LABELS = {
  PullSplitFactory: 'splitV2.0-pull',
  PushSplitFactory: 'splitV2.0-push',
  'PullSplitFactoryV2.1': 'splitV2.1-pull',
  'PushSplitFactoryV2.1': 'splitV2.1-push',
  'PullSplitFactoryV2.2': 'splitV2.2-pull',
  'PushSplitFactoryV2.2': 'splitV2.2-push',
}

const SCANNED = ['SplitMain', ...Object.keys(V2_FACTORY_LABELS), 'WaterfallModuleFactory', 'SwapperFactory',
  'PassThroughWalletFactory', 'VestingModuleFactory', 'LiquidSplitFactory']
// `PassThroughWalletFactoryAlt`, `SplitMainAlt2` -> base name; null for contracts this script doesn't scan
const baseName = (key) => {
  const b = key.replace(/Alt\d*$/, '')
  return SCANNED.includes(b) ? b : null
}

// Roles through which money reaches an address. Only these are followed for nested contracts;
// owner and controller are not.
const PAYEE_ROLES = new Set(['recipient', 'tranche-recipient', 'non-waterfall-recipient', 'beneficiary', 'pass-through', 'holder'])

// A liquid split's token: id 0, 1,000 units in all (LS1155CloneImpl's TOTAL_SUPPLY).
const LIQUID_SUPPLY = 1000

const SNAPSHOT_TAG = 'snapshot-2026-12-11'
const SNAPSHOT_URL = `https://github.com/0xSplits/protocol/releases/download/${SNAPSHOT_TAG}/`
const SNAPSHOT_FILE = 'contracts-by-address.csv.gz'

// ---------------------------------------------------------------------------
// CLI
// ---------------------------------------------------------------------------

function parseArgs(argv) {
  const o = { contracts: [], depth: 1, format: 'json', maxRange: 20_000_000, batch: 50, trace: true }
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    const next = () => {
      if (i + 1 >= argv.length) die(`missing value for ${a}`)
      return argv[++i]
    }
    // non-negative integer; `min` 1 for counts that can't be zero
    const int = (min = 0) => {
      const v = next()
      if (!/^\d+$/.test(v) || Number(v) < min) die(`${a} must be an integer >= ${min}`)
      return Number(v)
    }
    if (a === '--rpc') o.rpc = next()
    else if (a === '--address') o.address = next().toLowerCase()
    else if (a === '--chain-id') o.chainId = int(1)
    else if (a === '--deployments') o.deployments = next()
    else if (a === '--contract') o.contracts.push(next())
    else if (a === '--depth') o.depth = int()
    else if (a === '--format') o.format = next()
    else if (a === '--to-block') o.toBlock = int()
    else if (a === '--max-range') o.maxRange = int(1)
    else if (a === '--batch') o.batch = int(1)
    else if (a === '--no-trace') o.trace = false
    // the file or URL is optional, so a following flag is not taken as its value
    else if (a === '--snapshot') o.snapshot = i + 1 < argv.length && !argv[i + 1].startsWith('--') ? argv[++i] : true
    else if (a === '-h' || a === '--help') {
      process.stdout.write(readFileSync(fileURLToPath(import.meta.url), 'utf8').split('\nimport ')[0])
      process.exit(0)
    } else die(`unknown argument ${a.startsWith('-') ? a.split('=')[0] : '(a value with no flag before it; not shown in case it is a URL)'}`)
  }
  if (!/^0x[0-9a-f]{40}$/.test(o.address || '')) die('--address must be a 0x-prefixed 20-byte address')
  if (!['json', 'csv'].includes(o.format)) die('--format must be json or csv')
  if (o.snapshot) return o // no RPC in snapshot mode
  o.rpc = o.rpc || process.env.RPC_URL
  if (!o.rpc) die('set RPC_URL or pass --rpc <url>, or use --snapshot to search the indexer snapshot without an RPC')
  // The RPC URL often contains an API key, so error messages never repeat it.
  let url
  try {
    url = new URL(o.rpc)
  } catch {
    die('the RPC URL is not a valid URL')
  }
  if (!['http:', 'https:'].includes(url.protocol)) die('the RPC URL must start with http:// or https://')
  if (url.username || url.password) {
    // fetch() rejects URLs with user:password@, so send them as a Basic auth header instead
    o.rpcHeaders = { authorization: 'Basic ' + Buffer.from(`${decodeURIComponent(url.username)}:${decodeURIComponent(url.password)}`).toString('base64') }
    url.username = url.password = ''
    o.rpc = url.href
  }
  return o
}

function die(msg) {
  process.stderr.write(`error: ${msg}\n`)
  process.exit(1)
}

const log = (msg) => process.stderr.write(msg + '\n')

// ---------------------------------------------------------------------------
// RPC with retries, JSON-RPC batching and adaptive eth_getLogs ranges
// ---------------------------------------------------------------------------

let RPC_URL
let RPC_HEADERS = {}
let BATCH = 50 // shrinks for the rest of the run when the RPC refuses a batch
let batchShrinkLogged = false
let requestCount = 0
const sleep = (ms) => new Promise((r) => setTimeout(r, ms))
// Hide the RPC URL, and any API key in its path or query, in text we print.
const redact = (s) => {
  if (!RPC_URL) return String(s)
  const u = new URL(RPC_URL)
  return [RPC_URL, u.pathname + u.search, u.search]
    .filter((x) => x.length > 1)
    .reduce((out, x) => out.split(x).join('<rpc>'), String(s))
}

class RpcError extends Error {
  constructor(err) {
    super(`${err.code}: ${err.message}`)
    this.rpc = err
  }
}

// The RPC refused a batch: rate limited, too large, or answered with something other than an array.
// rpcMany retries it in smaller batches.
class BatchRejected extends Error {
  constructor(msg, res) {
    super(msg)
    this.res = res // for its Retry-After header
  }
}

// \b so that words such as "generate" and "separate" don't count as "rate".
const rateLimited = (j) =>
  j && j.error && (j.error.code === 429 || /\brate\b|rate.?limit|limit exceeded|too many requests|\bcapacity\b|\bbatch\b/i.test(j.error.message || '')) &&
  !/block range|response size|range|revert/i.test(j.error.message || '')

// A failed call that may succeed if tried again: an error other than a revert or an unsupported
// method (e.g. "header not found"), or an empty answer.
const transient = (r) =>
  r.error ? r.error.code !== 3 && r.error.code !== -32601 && !/revert|method|not supported|unsupported/i.test(r.error.message || '') : r.result == null

// Wait before a retry: the server's Retry-After if it sent one, else exponential backoff with jitter.
function backoff(attempt, res) {
  const after = res?.headers.get('retry-after')
  let ms = after ? (/^\d+$/.test(after) ? Number(after) * 1000 : Date.parse(after) - Date.now()) : NaN
  if (!(ms >= 0)) ms = Math.min(30000, 500 * 2 ** attempt) * (0.5 + Math.random())
  return sleep(Math.min(ms, 60000))
}

async function post(body) {
  const batch = Array.isArray(body)
  for (let attempt = 0; ; attempt++) {
    requestCount++
    let res
    try {
      res = await fetch(RPC_URL, { method: 'POST', headers: { 'content-type': 'application/json', ...RPC_HEADERS }, body: JSON.stringify(body) })
    } catch (e) {
      // A dropped connection on a batch is often the provider refusing it: let rpcMany shrink it.
      if (batch) throw new BatchRejected(`network error: ${e.cause?.code || e.cause?.message || e.message}`)
      if (attempt >= 6) throw e
      await backoff(attempt)
      continue
    }
    // Some providers answer a batch that is too big with 429, 413 or a 5xx: let rpcMany shrink it.
    if (batch && (res.status === 429 || res.status === 413 || (res.status >= 500 && attempt >= 2)))
      throw new BatchRejected(`HTTP ${res.status}`, res)
    if (res.status === 429 || res.status >= 500) {
      if (attempt >= 8) throw new Error(`HTTP ${res.status} from RPC`)
      await backoff(attempt, res)
      continue
    }
    const text = await res.text()
    let json
    try {
      json = JSON.parse(text)
    } catch {
      if (batch) throw new BatchRejected(`non-JSON answer, HTTP ${res.status}`, res)
      throw new Error(`RPC returned non-JSON (HTTP ${res.status}): ${redact(text.slice(0, 200))}`)
    }
    if (batch && (!Array.isArray(json) || json.some(rateLimited)))
      throw new BatchRejected(redact(Array.isArray(json) ? json.find(rateLimited).error.message : json.error?.message || 'not an array'), res)
    if (!batch && rateLimited(json) && attempt < 8) {
      await backoff(attempt, res)
      continue
    }
    return json
  }
}

let rpcId = 1
async function rpc(method, params) {
  const json = await post({ jsonrpc: '2.0', id: rpcId++, method, params })
  if (json.error) throw new RpcError(json.error)
  return json.result
}

const SINGLE_CONCURRENCY = 8

async function single(c) {
  try {
    return { result: await rpc(...c) }
  } catch (e) {
    return { error: e.rpc || { message: String(e.message) } }
  }
}

// Runs many calls; returns results in order, with `{ error }` for calls that failed.
async function rpcMany(calls, label) {
  const results = new Array(calls.length)
  let done = 0
  let lastLog = Date.now()
  const tick = () => {
    if (label && (Date.now() - lastLog > 5000 || done === calls.length) && calls.length > BATCH) {
      lastLog = Date.now()
      log(`  ${label}: ${done}/${calls.length}`)
    }
  }
  // cap: a smaller size for retrying a refused slice, so one small refused batch doesn't drop BATCH to 1
  for (let i = 0, rejected = 0, cap = Infinity; i < calls.length; ) {
    const slice = calls.slice(i, i + (BATCH > 1 ? Math.min(BATCH, cap) : SINGLE_CONCURRENCY))
    if (BATCH > 1 && slice.length > 1) {
      const body = slice.map(([method, params], j) => ({ jsonrpc: '2.0', id: i + j, method, params }))
      let json
      try {
        json = await post(body)
      } catch (e) {
        if (!(e instanceof BatchRejected)) throw e
        // Use smaller batches for the rest of the run, down to single requests, and retry this slice smaller.
        BATCH = Math.max(1, Math.floor(BATCH / 2))
        cap = Math.max(1, Math.floor(slice.length / 2))
        if (!batchShrinkLogged) log(`  RPC refused a batch (${e.message}); using smaller batches, down to single requests if needed`)
        batchShrinkLogged = true
        await backoff(rejected++, e.res)
        continue
      }
      rejected = 0
      cap = Infinity
      const byId = new Map(json.filter((r) => r && typeof r === 'object').map((r) => [r.id, r]))
      for (let j = 0; j < slice.length; j++) {
        const r = byId.get(i + j)
        results[i + j] = !r ? { error: { message: 'missing in batch response' } } : r.error ? { error: r.error } : { result: r.result }
      }
    } else {
      // single requests, a few at a time
      const res = await Promise.all(slice.map(single))
      res.forEach((r, j) => (results[i + j] = r))
    }
    i += slice.length
    done += slice.length
    tick()
  }
  // Try each call that failed for a reason other than a revert once more, on its own.
  const again = results.flatMap((r, i) => (transient(r) ? [i] : []))
  for (let k = 0; k < again.length; k += SINGLE_CONCURRENCY) {
    const idx = again.slice(k, k + SINGLE_CONCURRENCY)
    const res = await Promise.all(idx.map((i) => single(calls[i])))
    idx.forEach((i, j) => (results[i] = res[j]))
  }
  return results
}

let MAX_RANGE = 20_000_000
// eth_getLogs over [from, to] in chunks. Halves the chunk on any RPC error (most
// providers cap the block range or the number of logs) and grows it again while
// responses stay small.
async function getLogs(filter, from, to, label) {
  const out = []
  let span = Math.min(MAX_RANGE, 100_000)
  let cur = from
  let reqs = 0
  let lastLog = 0
  let failedSpan = Infinity // don't grow back into a range size that just failed
  let okSinceFail = 0
  let hardCap = Infinity // a fixed range limit the provider told us about
  let failures = 0
  while (cur <= to) {
    const end = Math.min(to, cur + span - 1)
    try {
      reqs++
      const logs = await rpc('eth_getLogs', [{ ...filter, fromBlock: '0x' + cur.toString(16), toBlock: '0x' + end.toString(16) }])
      for (const l of logs) out.push(l) // not push(...logs): that overflows the stack past ~100k logs
      cur = end + 1
      if (++okSinceFail >= 20) failedSpan = Infinity
      if (logs.length < 1000 && span * 2 < failedSpan) span = Math.min(MAX_RANGE, hardCap, span * 2)
    } catch (e) {
      if (!(e instanceof RpcError)) throw e
      if (span <= 1) throw new Error(`${label}: eth_getLogs failed on a single block ${cur}: ${e.message}`)
      const msg = e.rpc?.message || ''
      // An error that isn't about the range or the size of the answer may be the provider struggling:
      // wait a little before trying a smaller range.
      if (!/range|limit|size|exceed|too (many|large|big)|max/i.test(msg)) await backoff(Math.min(failures++, 4))
      failedSpan = span
      okSinceFail = 0
      span = Math.max(1, Math.floor(span / 2))
      // Use the provider's hint when it gives one: a range that will work ("[0x0, 0xa8c927]"),
      // or its fixed limit ("limited to a 10,000 range").
      const suggested = msg.match(/\[(0x[0-9a-f]+),\s*(0x[0-9a-f]+)\]/i)
      // (?![\dkm]) so that "10K logs" isn't read as 10
      const limit = msg.match(/(\d[\d,]*)(?![\dkm])\s*(?:-\s*)?(?:blocks?\s*)?range/i) || msg.match(/range[^\d]{0,20}(\d[\d,]*)(?![\dkm])/i)
      if (suggested) {
        const n = parseInt(suggested[2], 16) - parseInt(suggested[1], 16) + 1
        if (n > 0 && n < failedSpan) span = n
      } else if (limit) {
        const n = Number(limit[1].replace(/,/g, ''))
        if (n > 0 && n < failedSpan) span = hardCap = n
      }
    }
    if (Date.now() - lastLog > 5000) {
      lastLog = Date.now()
      const pct = to > from ? Math.floor(((cur - from) / (to - from + 1)) * 100) : 100
      log(`  ${label}: ${Math.min(pct, 100)}% (${out.length} logs, ${reqs} requests)`)
    }
  }
  log(`  ${label}: done, ${out.length} logs in ${reqs} requests`)
  return out
}

const byPosition = (a, b) => {
  const d = parseInt(a.blockNumber, 16) - parseInt(b.blockNumber, 16)
  return d !== 0 ? d : parseInt(a.logIndex, 16) - parseInt(b.logIndex, 16)
}

const call = (to, data, block = 'latest') => ['eth_call', [{ to, data }, block]]
const resultAddr = (r) => (r && r.result && r.result.length >= 66 ? '0x' + r.result.slice(-40).toLowerCase() : null)

// Why a read failed, or null if it returned at least `minLength` hex characters (66: one word).
function readError(r, minLength = 66) {
  if (r.error) return redact(r.error.code !== undefined ? `${r.error.code}: ${r.error.message}` : r.error.message)
  if (!r.result || r.result.length < minLength) return `no data returned (${r.result ?? 'null'})`
  return null
}

// Count reads against the scanned contract `key`, and record each failed one as a warning, so a read
// that failed is reported as "not checked" rather than taken as "no match". `items[i]` names the
// contract and call behind `results[i]`. Returns whether each read succeeded.
function checkReads(ctx, key, items, results, minLength, keys) {
  return results.map((r, i) => {
    const cov = ctx.coverage.get(keys ? keys[i] : key)
    const error = readError(r, minLength)
    cov.reads++
    if (!error) return true
    cov.failedReads++
    ctx.warnings.push({ ...items[i], warning: 'read failed, so this contract was not checked', error })
    return false
  })
}

const csvCell = (v) => {
  const s = Array.isArray(v) ? v.join(' ') : String(v ?? '')
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

// ---------------------------------------------------------------------------
// Contract addresses and deploy blocks
// ---------------------------------------------------------------------------

async function findDeployBlock(address, latest) {
  const code = async (b) => (await rpc('eth_getCode', [address, '0x' + b.toString(16)])) !== '0x'
  if (!(await code(latest))) return null
  let lo = 0
  let hi = latest
  try {
    if (await code(0)) return 0
    while (hi - lo > 1) {
      const mid = Math.floor((lo + hi) / 2)
      if (await code(mid)) hi = mid
      else lo = mid
    }
  } catch {
    // e.g. not an archive node, or history the RPC doesn't serve. Scanning from block 0 instead
    // can take hundreds of thousands of eth_getLogs calls, so stop and ask for the block.
    return undefined
  }
  return hi
}

const deploymentsFile = (chainId) => join(dirname(fileURLToPath(import.meta.url)), '..', 'deployments', `${chainId}.json`)

// Returns null when there is no deployments file for the chain and no --contract flags.
async function loadContracts(opts, chainId, latest) {
  const contracts = {}
  const file = opts.deployments || deploymentsFile(chainId)
  if (existsSync(file)) {
    const json = JSON.parse(readFileSync(file, 'utf8'))
    if (json.chainId !== undefined && Number(json.chainId) !== chainId)
      die(`${file} is for chain ${json.chainId}, but the RPC is chain ${chainId}`)
    for (const [name, c] of Object.entries(json.contracts || {}))
      if (c && c.address) contracts[name] = { address: c.address.toLowerCase(), deployBlock: c.deployBlock }
    log(`Loaded ${Object.keys(contracts).length} contracts from ${file}`)
  } else if (opts.deployments) {
    die(`${file} not found`)
  } else if (!opts.contracts.length) {
    return null
  } else {
    log(`No deployments file at ${file}; using --contract flags only`)
  }
  for (const spec of opts.contracts) {
    const m = spec.match(/^([^=]+)=(0x[0-9a-fA-F]{40})(?:@(\d+))?$/)
    if (!m) die(`bad --contract ${spec}; expected Name=0xaddress[@block]`)
    contracts[m[1]] = { address: m[2].toLowerCase(), deployBlock: m[3] !== undefined ? Number(m[3]) : undefined }
  }
  for (const spec of opts.contracts) {
    const name = spec.split('=')[0]
    if (!baseName(name)) log(`warning: --contract ${name} is not a contract this script scans; ignoring it (scanned: ${SCANNED.join(', ')}, optionally with an Alt suffix)`)
  }
  for (const name of Object.keys(contracts)) if (!baseName(name)) delete contracts[name]
  for (const [name, c] of Object.entries(contracts)) {
    if (c.deployBlock === undefined || c.deployBlock === null) {
      log(`Finding deploy block of ${name} ${c.address}`)
      c.deployBlock = await findDeployBlock(c.address, latest)
      if (c.deployBlock === undefined)
        die(
          `the RPC can't read code at old blocks, so the deploy block of ${name} ${c.address} can't be found. ` +
            `Pass it yourself: --contract ${name}=${c.address}@<block>`,
        )
      if (c.deployBlock) log(`  deployed at block ${c.deployBlock}`)
      if (c.deployBlock === null) {
        log(`  ${name} has no code on this chain; skipping`)
        delete contracts[name]
      }
    }
  }
  return contracts
}

// ---------------------------------------------------------------------------
// Scanners. Each returns "edges": { contract, type, role, account, ... } meaning
// `account` has `role` in `contract`, as of the latest state.
// ---------------------------------------------------------------------------

function v1Edges(split, accounts, allocations, type) {
  return accounts.map((a, i) => ({
    contract: split,
    type,
    role: 'recipient',
    account: a,
    share: Number(allocations[i]) / 1e6,
  }))
}

// SplitMain v1 on chains whose events carry the recipients.
async function scanSplitMain(c, key, to, target, ctx) {
  const edges = []
  const logs = await getLogs(
    { address: c.address, topics: [[T.v1CreateFull, T.v1UpdateFull, T.v1CreateBare, T.v1UpdateBare]] },
    c.deployBlock,
    to,
    'SplitMain CreateSplit/UpdateSplit',
  )
  logs.sort(byPosition)
  const latest = new Map() // split -> log
  const createdController = new Map()
  let bare = 0
  for (const l of logs) {
    const split = topicAddr(l.topics[1])
    latest.set(split, l)
    if (l.topics[0] === T.v1CreateFull) createdController.set(split, decodeHex(['address[]', 'uint[]', 'uint', 'address'], l.data)[3])
    if (l.topics[0] === T.v1CreateBare || l.topics[0] === T.v1UpdateBare) bare++
  }
  log(`  ${latest.size} v1 splits`)

  if (bare > 0) {
    // Ethereum mainnet: recover the arguments from transaction input.
    edges.push(...(await recoverBareSplits(c, key, latest, ctx)))
  } else {
    for (const [split, l] of latest) {
      const create = l.topics[0] === T.v1CreateFull
      const args = decodeHex(create ? ['address[]', 'uint[]', 'uint', 'address'] : ['address[]', 'uint[]', 'uint'], l.data)
      edges.push(...v1Edges(split, args[0], args[1], 'splitV1'))
    }
  }

  // Controller: candidates from creation and ControlTransfer to the target, then confirm with getController.
  const ctl = await getLogs(
    { address: c.address, topics: [T.v1ControlTransfer, null, null, pad32(target)] },
    c.deployBlock,
    to,
    'SplitMain ControlTransfer to address',
  )
  const candidates = new Set(ctl.map((l) => topicAddr(l.topics[1])))
  for (const [split, ctrl] of createdController) if (ctrl === target) candidates.add(split)
  if (latest.has(target)) candidates.add(target) // the address is itself a v1 split: report its controller
  const list = [...candidates]
  const res = await rpcMany(list.map((s) => call(c.address, SEL.getController + pad32(s).slice(2))), 'getController')
  checkReads(ctx, key, list.map((s) => ({ contract: s, type: 'splitV1', call: `${key}.getController(split)` })), res)
  list.forEach((s, i) => {
    const ctrl = resultAddr(res[i])
    if (ctrl === target || (s === target && ctrl && ctrl !== '0x0000000000000000000000000000000000000000')) edges.push({ contract: s, type: 'splitV1', role: 'controller', account: ctrl })
  })
  return edges
}

// Find every SplitMain call (by selector) anywhere inside a hex blob. Works for
// direct calls, Safe execTransaction, multisend and most multicalls, because the
// inner calldata is copied verbatim into the outer input.
function scanCalldata(hex) {
  const h = hex.replace(/^0x/, '').toLowerCase()
  const found = []
  for (const spec of V1_CALLS) {
    const sel = spec.sel.slice(2)
    let idx = h.indexOf(sel)
    while (idx !== -1) {
      if (idx % 2 === 0) {
        try {
          const args = decodeHex(spec.types, h.slice(idx + 8))
          const acc = args[spec.acc]
          const alloc = args[spec.alloc]
          const sum = alloc.reduce((s, x) => s + x, 0n)
          const sorted = acc.every((a, i) => i === 0 || a > acc[i - 1])
          if (acc.length >= 2 && acc.length === alloc.length && sum === 1_000_000n && sorted && args[spec.fee] <= 100_000n) {
            found.push({
              split: spec.split === null ? null : args[spec.split],
              accounts: acc,
              allocations: alloc,
              fee: args[spec.fee],
              controller: spec.ctrl !== undefined ? args[spec.ctrl] : undefined,
              create: spec.split === null,
            })
          }
        } catch {
          // not a real call at this offset
        }
      }
      idx = h.indexOf(sel, idx + 1)
    }
  }
  return found
}

// keccak256(abi.encodePacked(address[] accounts, uint32[] percentAllocations, uint32 distributorFee)).
// encodePacked pads each array element to 32 bytes; the trailing uint32 is 4 bytes.
function v1Hash(accounts, allocations, fee) {
  const parts = [
    ...accounts.map((a) => a.slice(2).padStart(64, '0')),
    ...allocations.map((x) => x.toString(16).padStart(64, '0')),
    fee.toString(16).padStart(8, '0'),
  ]
  return keccak256(Buffer.from(parts.join(''), 'hex'))
}

function collectTraceCalls(frame, splitMain, out) {
  if (!frame) return
  if ((frame.to || '').toLowerCase() === splitMain && frame.input) out.push(frame.input)
  for (const c of frame.calls || []) collectTraceCalls(c, splitMain, out)
}

async function recoverBareSplits(c, key, latest, ctx) {
  log(`  This SplitMain's events don't include recipients (Ethereum mainnet). Recovering them from transaction input.`)
  const splits = [...latest.keys()]
  const txHashes = [...new Set(splits.map((s) => latest.get(s).transactionHash))]
  const txRes = await rpcMany(txHashes.map((h) => ['eth_getTransactionByHash', [h]]), 'eth_getTransactionByHash')
  const txs = new Map(txHashes.map((h, i) => [h, txRes[i].result]))
  const txErrors = new Map(txHashes.map((h, i) => [h, readError(txRes[i], 2)]))

  const hashRes = await rpcMany(splits.map((s) => call(c.address, SEL.getHash + pad32(s).slice(2))), 'getHash')
  const onchainHash = new Map(splits.map((s, i) => [s, hashRes[i].result]))
  const hashErrors = new Map(splits.map((s, i) => [s, readError(hashRes[i])]))

  const resolved = new Map()
  const unresolved = []
  const pick = (split, l, candidates) => {
    const isCreate = l.topics[0] === T.v1CreateBare
    for (const cand of candidates) {
      if (cand.create !== isCreate) continue
      if (!cand.create && cand.split !== split) continue
      if (v1Hash(cand.accounts, cand.allocations, cand.fee) === onchainHash.get(split)) return cand
    }
    return null
  }
  let direct = 0
  for (const split of splits) {
    const l = latest.get(split)
    const tx = txs.get(l.transactionHash)
    if (!tx) {
      unresolved.push(split)
      continue
    }
    const cand = pick(split, l, scanCalldata(tx.input))
    if (cand) {
      resolved.set(split, cand)
      if ((tx.to || '').toLowerCase() === c.address) direct++
    } else unresolved.push(split)
  }
  log(`  ${resolved.size} splits recovered from transaction input (${direct} direct calls), ${unresolved.length} need traces`)

  if (unresolved.length && ctx.trace) {
    const hashes = [...new Set(unresolved.map((s) => latest.get(s).transactionHash))]
    const tr = await rpcMany(
      hashes.map((h) => ['debug_traceTransaction', [h, { tracer: 'callTracer' }]]),
      'debug_traceTransaction',
    )
    const traceInputs = new Map()
    let traceErrors = 0
    hashes.forEach((h, i) => {
      if (tr[i].error) traceErrors++
      const inputs = []
      collectTraceCalls(tr[i].result, c.address, inputs)
      traceInputs.set(h, inputs)
    })
    if (traceErrors) log(`  debug_traceTransaction failed for ${traceErrors} transactions (${tr.find((r) => r.error)?.error?.message})`)
    for (let i = unresolved.length - 1; i >= 0; i--) {
      const split = unresolved[i]
      const l = latest.get(split)
      const cands = (traceInputs.get(l.transactionHash) || []).flatMap(scanCalldata)
      const cand = pick(split, l, cands)
      if (cand) {
        resolved.set(split, cand)
        unresolved.splice(i, 1)
      }
    }
    log(`  after traces: ${unresolved.length} unresolved`)
  }
  // An unresolved split wasn't checked, so it counts as a failed read.
  const cov = ctx.coverage.get(key)
  cov.reads += splits.length
  cov.failedReads += unresolved.length
  ctx.warnings.push(
    ...unresolved.map((s) => {
      const tx = latest.get(s).transactionHash
      const error = txErrors.get(tx) ? `eth_getTransactionByHash: ${txErrors.get(tx)}` : hashErrors.get(s) ? `getHash: ${hashErrors.get(s)}` : undefined
      return { contract: s, type: 'splitV1', warning: 'recipients not recovered; check this split by hand', tx, ...(error ? { error } : {}) }
    }),
  )

  // Ethereum mainnet controllers: creation input isn't always the latest tx, so check every split.
  const ctrlRes = await rpcMany(splits.map((s) => call(c.address, SEL.getController + pad32(s).slice(2))), 'getController (all)')
  checkReads(ctx, key, splits.map((s) => ({ contract: s, type: 'splitV1', call: `${key}.getController(split)` })), ctrlRes)
  const edges = []
  splits.forEach((s, i) => {
    const ctrl = resultAddr(ctrlRes[i])
    if (ctrl && ctrl !== '0x0000000000000000000000000000000000000000') ctx.v1Controllers.set(s, ctrl)
  })
  for (const [split, cand] of resolved) edges.push(...v1Edges(split, cand.accounts, cand.allocations, 'splitV1'))
  return edges
}

async function scanSplitsV2(factories, to, target, ctx) {
  const edges = []
  const addrs = factories.map((f) => f.address)
  const from = Math.min(...factories.map((f) => f.deployBlock))
  const factoryOf = new Map(factories.map((f) => [f.address, f]))
  const created = await getLogs(
    { address: addrs, topics: [[T.v2Created, T.v2CreatedSalt, T.v2CreatedNonce]] },
    from,
    to,
    'v2 SplitCreated',
  )
  const splits = new Map() // split -> { type, key, latest, params, owner }
  for (const l of created) {
    const split = topicAddr(l.topics[1])
    const args = decodeHex([SPLIT_V2, 'address', 'address'], l.data)
    const f = factoryOf.get(l.address.toLowerCase())
    splits.set(split, { type: f.label, key: f.key, latest: l, params: args[0], owner: args[1] })
  }
  log(`  ${splits.size} v2 splits`)

  // SplitUpdated is emitted by each split, so scan by topic across all addresses and keep known splits.
  const updated = await getLogs({ topics: [T.v2Updated] }, from, to, 'v2 SplitUpdated (all emitters)')
  for (const l of updated) {
    const s = splits.get(l.address.toLowerCase())
    if (!s) continue
    if (byPosition(l, s.latest) > 0) {
      s.latest = l
      s.params = decodeHex([SPLIT_V2], l.data)[0]
    }
  }
  for (const [split, s] of splits) {
    const [recipients, allocations, total] = s.params
    recipients.forEach((r, i) =>
      edges.push({ contract: split, type: s.type, role: 'recipient', account: r, share: Number(allocations[i]) / Number(total) }),
    )
  }

  // Owner: candidates from creation and OwnershipTransferred to the target, then confirm with owner().
  const owned = await getLogs({ topics: [T.ownershipTransferred, null, pad32(target)] }, from, to, 'OwnershipTransferred to address')
  const candidates = new Set(owned.map((l) => l.address.toLowerCase()).filter((a) => splits.has(a)))
  for (const [split, s] of splits) if (s.owner === target) candidates.add(split)
  if (splits.has(target)) candidates.add(target) // the address is itself a v2 split: report its owner
  const list = [...candidates]
  const res = await rpcMany(list.map((s) => call(s, SEL.owner)), 'owner()')
  list.forEach((s, i) => checkReads(ctx, splits.get(s).key, [{ contract: s, type: splits.get(s).type, call: 'owner()' }], [res[i]]))
  list.forEach((s, i) => {
    const owner = resultAddr(res[i])
    if (owner === target || (s === target && owner && owner !== '0x0000000000000000000000000000000000000000')) edges.push({ contract: s, type: splits.get(s).type, role: 'owner', account: owner })
  })
  return edges
}

async function scanWaterfalls(c, to) {
  const logs = await getLogs({ address: c.address, topics: [T.waterfallCreated] }, c.deployBlock, to, 'CreateWaterfallModule')
  const edges = []
  for (const l of logs) {
    const wf = topicAddr(l.topics[1])
    const [, nonWaterfallRecipient, recipients] = decodeHex(['address', 'address', 'address[]', 'uint[]'], l.data)
    recipients.forEach((r, i) => edges.push({ contract: wf, type: 'waterfall', role: 'tranche-recipient', account: r, tranche: i }))
    edges.push({ contract: wf, type: 'waterfall', role: 'non-waterfall-recipient', account: nonWaterfallRecipient })
  }
  return edges
}

// Swappers and pass-through wallets are mutable; read current owner/beneficiary/passThrough for every one.
async function scanOwnedModules(c, key, to, topic, type, label, fns, ctx) {
  const logs = await getLogs({ address: c.address, topics: [topic] }, c.deployBlock, to, label)
  const list = [...new Set(logs.map((l) => topicAddr(l.topics[1])))]
  log(`  ${list.length} ${type} contracts; reading current state`)
  const calls = list.flatMap((a) => fns.map(([sel]) => call(a, sel)))
  const res = await rpcMany(calls, `${type} state`)
  checkReads(ctx, key, list.flatMap((a) => fns.map(([, , name]) => ({ contract: a, type, call: name }))), res)
  const edges = []
  list.forEach((a, i) =>
    fns.forEach(([, role], j) => {
      const acct = resultAddr(res[i * fns.length + j])
      if (acct) edges.push({ contract: a, type, role, account: acct })
    }),
  )
  return edges
}

async function scanVesting(c, to) {
  const logs = await getLogs({ address: c.address, topics: [T.vestingCreated] }, c.deployBlock, to, 'CreateVestingModule')
  return logs.map((l) => ({ contract: topicAddr(l.topics[1]), type: 'vesting', role: 'beneficiary', account: topicAddr(l.topics[2]) }))
}

// Liquid splits. List them, everyone who ever received one of their tokens (from TransferSingle and
// TransferBatch logs), and the v1 split each one controls (`payoutSplit`), whose recipients are the
// holders as of its last distribution. Current balances are read later, in liquidHolders, only for
// the accounts the nested search reaches, since contracts found along the way can hold tokens too.
// Transfers are read up to `head`, the latest block, even with --to-block, since balances are read there.
async function scanLiquid(c, key, to, head, ctx) {
  const logs = await getLogs({ address: c.address, topics: [T.liquidCreated] }, c.deployBlock, to, 'CreateLS1155Clone')
  const list = logs.map((l) => topicAddr(l.topics[1]))
  log(`  ${list.length} liquid splits`)
  // Payout splits first, so their rows are labeled even if the transfer scan below fails.
  const res = await rpcMany(list.map((ls) => call(ls, SEL.payoutSplit)), 'payoutSplit()')
  const ok = checkReads(ctx, key, list.map((ls) => ({ contract: ls, type: 'liquidSplit', call: 'payoutSplit()' })), res)
  const holders = new Map(list.map((ls) => [ls, new Set()]))
  list.forEach((ls, i) => {
    ctx.liquidSplits.push({ address: ls, key, holders: holders.get(ls) })
    if (ok[i]) {
      ctx.payoutSplits.set(resultAddr(res[i]), ls)
      ctx.payoutSplitOf.set(ls, resultAddr(res[i]))
    }
  })
  for (let i = 0; i < logs.length; i += 100) {
    const chunk = logs.slice(i, i + 100)
    const transfers = await getLogs(
      { address: chunk.map((l) => topicAddr(l.topics[1])), topics: [[T.transferSingle, T.transferBatch]] },
      Math.min(...chunk.map((l) => parseInt(l.blockNumber, 16))),
      head,
      'liquid split token transfers',
    )
    for (const l of transfers) holders.get(l.address.toLowerCase())?.add(topicAddr(l.topics[3]))
  }
  return []
}

// Holder edges for `accounts`: the current balance of each account that ever received a liquid
// split's token. share = balance / 1,000.
async function liquidHolders(accounts, ctx, only) {
  const pairs = []
  for (const ls of ctx.liquidSplits)
    if (!only || ls.address === only) for (const a of accounts) if (ls.holders.has(a)) pairs.push({ ls, account: a })
  if (!pairs.length) return []
  const res = await rpcMany(
    pairs.map((p) => call(p.ls.address, SEL.balanceOf1155 + pad32(p.account).slice(2) + '0'.repeat(64))),
    'liquid split balances',
  )
  ctx.holderReads += pairs.length
  const ok = checkReads(ctx, null, pairs.map((p) => ({ contract: p.ls.address, type: 'liquidSplit', call: 'balanceOf(account, 0)', account: p.account })), res, 66, pairs.map((p) => p.ls.key))
  const edges = []
  pairs.forEach((p, i) => {
    const bal = ok[i] ? BigInt(res[i].result) : 0n
    if (bal > 0n)
      edges.push({ contract: p.ls.address, type: 'liquidSplit', role: 'holder', account: p.account, share: Number(bal) / LIQUID_SUPPLY, balance: bal.toString() })
  })
  return edges
}

// ---------------------------------------------------------------------------
// Snapshot mode: search the indexer snapshot's contracts-by-address.csv.gz,
// on every chain it covers, with no RPC.
// ---------------------------------------------------------------------------

const isUrl = (s) => /^https?:\/\//i.test(s)

// Where to read the CSV and manifest.json from: the release on GitHub, a URL, a file or a directory.
function snapshotSources(src) {
  if (src === true) return { csv: SNAPSHOT_URL + SNAPSHOT_FILE, manifest: SNAPSHOT_URL + 'manifest.json' }
  if (isUrl(src)) return { csv: src, manifest: new URL('manifest.json', src).href }
  if (!existsSync(src)) die(`--snapshot ${src}: no such file or directory`)
  const csv = statSync(src).isDirectory() ? join(src, SNAPSHOT_FILE) : src
  if (!existsSync(csv)) die(`${csv} not found`)
  return { csv, manifest: join(dirname(csv), 'manifest.json') }
}

async function download(loc) {
  let res
  try {
    res = await fetch(loc)
  } catch (e) {
    throw new Error(`downloading ${loc} failed: ${e.cause?.message || e.message}`)
  }
  if (!res.ok) throw new Error(`downloading ${loc} failed: HTTP ${res.status}`)
  return res
}

async function openSource(loc) {
  if (!isUrl(loc)) return createReadStream(loc)
  try {
    return Readable.fromWeb((await download(loc)).body)
  } catch (e) {
    die(`${e.message}. Download the release files another way (see guides/snapshot.md) and pass --snapshot <file>.`)
  }
}

async function readManifest(loc, warnings) {
  try {
    return isUrl(loc) ? await (await download(loc)).json() : JSON.parse(readFileSync(loc, 'utf8'))
  } catch (e) {
    warnings.push({ warning: `could not read ${loc} (${e.message}), so snapshotBlock is missing; check indexed_through_block in the release's manifest.json` })
    return null
  }
}

async function snapshotMode(opts) {
  const target = opts.address
  const src = snapshotSources(opts.snapshot)
  const warnings = []
  const manifest = await readManifest(src.manifest, warnings)
  const chainInfo = new Map((manifest?.chains || []).map((c) => [Number(c.chain_id), c]))
  log(`Searching ${src.csv} for ${target}${opts.chainId ? ` on chain ${opts.chainId}` : ''}`)

  const results = []
  let header = null
  const onLine = (line) => {
    if (!header) return void (header = line.split(','))
    if (!line.includes(target)) return
    const row = Object.fromEntries(line.split(',').map((v, i) => [header[i], v]))
    const chainId = Number(row.chain_id)
    if (opts.chainId && chainId !== opts.chainId) return
    const match = row.address === target ? (row.contract === target ? 'address,contract' : 'address') : row.contract === target ? 'contract' : null
    if (!match) return // the address is only in `extra`, e.g. a liquid split's split=
    results.push({
      chainId,
      chain: row.chain,
      contract: row.contract,
      type: row.type,
      role: row.role,
      account: row.address,
      ...(row.share !== '' ? { share: Number(row.share) } : {}),
      ...(row.extra ? { extra: row.extra } : {}),
      match,
      snapshotBlock: chainInfo.get(chainId)?.indexed_through_block ?? null,
    })
  }

  // Stream and gunzip without holding the whole file. pipeline() passes a read error or a truncated
  // download on to `gunzip`, so the loop below throws instead of stopping early.
  const gunzip = createGunzip()
  pipeline(await openSource(src.csv), gunzip, () => {})
  gunzip.setEncoding('utf8')
  let rest = ''
  try {
    for await (const chunk of gunzip) {
      const lines = (rest + chunk).split('\n')
      rest = lines.pop()
      for (const l of lines) onLine(l.replace(/\r$/, ''))
    }
  } catch (e) {
    die(`reading ${src.csv} failed: ${e.message}. Is it a complete ${SNAPSHOT_FILE}? Download it again and check SHA256SUMS.`)
  }
  if (rest) onLine(rest)
  if (!header) throw new Error(`${src.csv} is empty`)

  // Every chain the live scan can check (a file in deployments/) and every chain in the snapshot, with or
  // without rows: a chain with no rows can still have contracts the snapshot doesn't list.
  const rows = new Map()
  for (const r of results) rows.set(r.chainId, (rows.get(r.chainId) || 0) + 1)
  const deployments = new Map()
  const dir = dirname(deploymentsFile(1))
  if (existsSync(dir)) {
    for (const f of readdirSync(dir).filter((f) => /^\d+\.json$/.test(f))) {
      const json = JSON.parse(readFileSync(join(dir, f), 'utf8'))
      deployments.set(Number(f.slice(0, -5)), json.name)
    }
  } else {
    log(`No deployments folder at ${dir}, so this lists only the snapshot's chains and liveScan is null. Clone https://github.com/0xSplits/protocol and run the script from it for the full chain list and the live scan.`)
  }
  const chains = [...new Set([...deployments.keys(), ...chainInfo.keys()])]
    .filter((id) => !opts.chainId || id === opts.chainId)
    .sort((a, b) => a - b)
    .map((chainId) => ({
      chainId,
      name: chainInfo.get(chainId)?.name ?? deployments.get(chainId) ?? null,
      inSnapshot: chainInfo.has(chainId),
      snapshotBlock: chainInfo.get(chainId)?.indexed_through_block ?? null,
      rows: rows.get(chainId) || 0,
      // whether the live scan can check this chain (Blast and Holesky can't: they have shut down)
      liveScan: deployments.size ? deployments.has(chainId) : null,
    }))
  const note =
    'Candidates from the indexer snapshot, as of each chain\'s snapshotBlock. Verify each one on the chain before you rely on it. ' +
    'Then run the live scan (without --snapshot) on every chain the user might have used, including chains with no rows here: ' +
    'contracts created since the snapshot, and chains the indexer never covered (inSnapshot false), only show up in the live scan. ' +
    'The snapshot is not exhaustive: it misses contracts the indexer never tracked, and manifest.json lists known gaps.'
  const asContract = results.filter((r) => r.match !== 'address').length
  log(`Found ${results.length} rows on ${rows.size} chains (${results.length - asContract} name the address, ${asContract} are the address's own contract).`)
  log(note)

  if (opts.format === 'csv') {
    const cols = ['chainId', 'chain', 'contract', 'type', 'role', 'account', 'share', 'extra', 'match', 'snapshotBlock']
    const lines = [cols.join(',')]
    for (const r of results) lines.push(cols.map((c) => csvCell(r[c])).join(','))
    lines.push(`# note,${csvCell(note)}`)
    for (const w of warnings) lines.push(`# warning,${csvCell(w.warning)}`)
    process.stdout.write(lines.join('\n') + '\n')
  } else {
    const out = { source: 'snapshot', file: src.csv, exportedAt: manifest?.exported_at ?? null, address: target, note, chains, results, warnings }
    process.stdout.write(JSON.stringify(out, null, 2) + '\n')
  }
}

// ---------------------------------------------------------------------------
// Main
// ---------------------------------------------------------------------------

function writeScan(opts, out) {
  if (opts.format === 'csv') {
    const cols = ['chainId', 'contract', 'type', 'role', 'account', 'share', 'tranche', 'balance', 'depth', 'via', 'payoutSplitOf', 'match']
    const lines = [cols.join(',')]
    for (const r of out.results) lines.push(cols.map((c) => csvCell(c === 'via' ? (r.via || []).join(' > ') : r[c])).join(','))
    for (const w of out.warnings)
      lines.push(['# warning', w.contract, w.type, w.call, w.warning, w.error, w.tx].map(csvCell).join(','))
    for (const c of out.coverage)
      lines.push(['# coverage', c.contract, c.address, c.fromBlock, c.toBlock, `${c.reads - c.failedReads}/${c.reads} reads ok`, c.complete, c.error].map(csvCell).join(','))
    if (out.contractType) lines.push(`# contractType,${out.contractType}`)
    if (out.payoutSplitOf) lines.push(`# payoutSplitOf,${out.payoutSplitOf}`)
    if (out.truncatedAtDepth) lines.push(`# truncatedAtDepth,${out.truncatedAtDepth.depth},${out.truncatedAtDepth.contracts}`)
    lines.push(`# complete,${out.complete}`)
    process.stdout.write(lines.join('\n') + '\n')
  } else {
    process.stdout.write(JSON.stringify(out, null, 2) + '\n')
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2))
  if (opts.snapshot) return snapshotMode(opts)
  RPC_URL = opts.rpc
  RPC_HEADERS = opts.rpcHeaders || {}
  BATCH = opts.batch
  MAX_RANGE = opts.maxRange
  const started = Date.now()

  const chainId = parseInt(await rpc('eth_chainId', []), 16)
  if (opts.chainId && opts.chainId !== chainId) die(`--chain-id ${opts.chainId} but the RPC is chain ${chainId}`)
  const head = parseInt(await rpc('eth_blockNumber', []), 16)
  const latest = opts.toBlock ?? head
  log(`Chain ${chainId}, scanning to block ${latest}, address ${opts.address}`)

  const target = opts.address
  const contracts = await loadContracts(opts, chainId, latest)
  if (!contracts) {
    const warning =
      `chain ${chainId} is not supported: there is no deployments/${chainId}.json, so this script doesn't know its Splits contracts. ` +
      `Search the indexer snapshot instead (--snapshot; see guides/snapshot.md), or pass the contracts with --contract.`
    log(warning)
    writeScan(opts, { chainId, address: target, toBlock: latest, supported: false, complete: false, scanned: [], coverage: [], results: [], warnings: [{ warning }] })
    return
  }
  const supported = !!opts.deployments || existsSync(deploymentsFile(chainId))
  const ctx = {
    trace: opts.trace,
    warnings: [],
    v1Controllers: new Map(),
    coverage: new Map(),
    liquidSplits: [],
    payoutSplits: new Map(), // payout split -> liquid split
    payoutSplitOf: new Map(), // liquid split -> payout split
    holderReads: 0,
  }
  if (!supported)
    ctx.warnings.push({ warning: `no deployments/${chainId}.json: only the contracts passed with --contract were scanned` })
  const jobs = []
  const scanned = []
  // Every deployment of a contract kind, including secondary ones such as `PassThroughWalletFactoryAlt`.
  const all = (base) => Object.entries(contracts).filter(([k]) => baseName(k) === base)
  const scan = (key, c) => {
    scanned.push(key)
    ctx.coverage.set(key, { contract: key, address: c.address, fromBlock: c.deployBlock, toBlock: latest, reads: 0, failedReads: 0 })
  }
  // If one scanner fails (e.g. eth_getLogs keeps failing), keep the others' results and report it.
  const guard = (keys, job) =>
    job.catch((e) => {
      const error = redact(e.message)
      for (const k of keys) ctx.coverage.get(k).error = error
      ctx.warnings.push({ contract: keys.join(' '), warning: 'scan failed, so the contracts this factory created were not checked', error })
      log(`  ${keys.join(', ')}: scan failed (${error}); continuing without it`)
      return []
    })

  for (const [key, c] of all('SplitMain')) {
    scan(key, c)
    jobs.push(guard([key], scanSplitMain(c, key, latest, target, ctx)))
  }
  const factories = Object.entries(V2_FACTORY_LABELS).flatMap(([base, label]) =>
    all(base).map(([key, c]) => ({ ...c, key, label })),
  )
  if (factories.length) {
    for (const f of factories) scan(f.key, f)
    jobs.push(guard(factories.map((f) => f.key), scanSplitsV2(factories, latest, target, ctx)))
  }
  for (const [key, c] of all('WaterfallModuleFactory')) {
    scan(key, c)
    jobs.push(guard([key], scanWaterfalls(c, latest)))
  }
  for (const [key, c] of all('SwapperFactory')) {
    scan(key, c)
    jobs.push(
      guard([key], scanOwnedModules(c, key, latest, T.swapperCreated, 'swapper', `CreateSwapper (${key})`, [
        [SEL.beneficiary, 'beneficiary', 'beneficiary()'],
        [SEL.owner, 'owner', 'owner()'],
      ], ctx)),
    )
  }
  for (const [key, c] of all('PassThroughWalletFactory')) {
    scan(key, c)
    jobs.push(
      guard([key], scanOwnedModules(c, key, latest, T.ptwCreated, 'passThroughWallet', `CreatePassThroughWallet (${key})`, [
        [SEL.passThrough, 'pass-through', 'passThrough()'],
        [SEL.owner, 'owner', 'owner()'],
      ], ctx)),
    )
  }
  for (const [key, c] of all('VestingModuleFactory')) {
    scan(key, c)
    jobs.push(guard([key], scanVesting(c, latest)))
  }
  for (const [key, c] of all('LiquidSplitFactory')) {
    scan(key, c)
    jobs.push(guard([key], scanLiquid(c, key, latest, head, ctx)))
  }
  if (!jobs.length) die('no Splits contracts to scan; pass --deployments or --contract')

  const edges = (await Promise.all(jobs)).flat()
  // Ethereum mainnet v1: controllers were read for every split
  for (const [s, ctrl] of ctx.v1Controllers)
    if ((ctrl === target || s === target) && !edges.some((e) => e.contract === s && e.role === 'controller'))
      edges.push({ contract: s, type: 'splitV1', role: 'controller', account: ctrl })
  // A liquid split's v1 split lists the holders as of the liquid split's last distribution, not now.
  for (const e of edges)
    if (e.role === 'recipient' && ctx.payoutSplits.has(e.contract)) {
      e.payoutSplitOf = ctx.payoutSplits.get(e.contract)
      e.note = 'recipients as of the liquid split\'s last distribution, not current shares; current holders are its token holders'
    }

  // The address may be a contract the scan found. Report its own rows (its type and who has which role
  // in it) apart from the roles the address has in other contracts, as snapshot mode does.
  // A liquid split's own holders are read here and kept out of `edges`, so the nested search below
  // doesn't read them a second time and add the two together.
  const ownLs = ctx.liquidSplits.find((ls) => ls.address === target)
  const ownHolders = ownLs ? await guard([ownLs.key], liquidHolders([...ownLs.holders], ctx, target)) : []
  const own = []
  const ownSeen = new Map()
  for (const e of [...edges, ...ownHolders]) {
    if (e.contract !== target) continue
    const key = `${e.role}|${e.account}|${e.tranche ?? ''}`
    const prev = ownSeen.get(key)
    if (prev) {
      if (typeof prev.share === 'number' && typeof e.share === 'number') prev.share = Number((prev.share + e.share).toFixed(12))
      continue
    }
    const row = { chainId, ...e, match: 'contract' }
    ownSeen.set(key, row)
    own.push(row)
  }
  const contractType = ownLs ? 'liquidSplit' : (own[0]?.type ?? null)
  // A v1 split that is a factory liquid split's payout split: distribute the liquid split, never this.
  const payoutSplitOf = ctx.payoutSplits.get(target)

  // Direct matches, then contracts that pay into a found contract (up to --depth levels).
  const results = []
  const seen = new Map() // key -> result, to merge an account listed more than once in one split
  const balancesRead = new Set()
  let frontier = new Map([[target, null]]) // account -> via chain
  for (let depth = 0; depth <= opts.depth && frontier.size; depth++) {
    // Liquid split holders: any account at this level can hold liquid split tokens.
    const fresh = [...frontier.keys()].filter((a) => !balancesRead.has(a))
    fresh.forEach((a) => balancesRead.add(a))
    if (ctx.liquidSplits.length && fresh.length)
      edges.push(...(await guard([...new Set(ctx.liquidSplits.map((ls) => ls.key))], liquidHolders(fresh, ctx))))
    const next = new Map()
    for (const e of edges) {
      if (!frontier.has(e.account)) continue
      if (depth > 0 && !PAYEE_ROLES.has(e.role)) continue
      if (depth > 0 && e.payoutSplitOf) continue // stale; the holder edges carry the current state
      // Each waterfall tranche is its own result; a split recipient listed twice gets one result with the summed share.
      const key = `${e.contract}|${e.role}|${e.account}|${e.tranche ?? ''}`
      const prev = seen.get(key)
      if (prev) {
        if (prev.depth === depth && typeof prev.share === 'number' && typeof e.share === 'number')
          prev.share = Number((prev.share + e.share).toFixed(12))
        continue
      }
      const via = depth === 0 ? undefined : [...(frontier.get(e.account) || []), e.account]
      const result = { chainId, ...e, match: 'address', depth, ...(via ? { via } : {}) }
      seen.set(key, result)
      results.push(result)
      if (!PAYEE_ROLES.has(e.role) || e.payoutSplitOf) continue
      const add = (a, path) => {
        if (a !== target && !next.has(a) && !frontier.has(a)) next.set(a, path)
      }
      add(e.contract, via || [])
      // Money sent straight to a liquid split's payout split also reaches its holders.
      if (e.role === 'holder' && ctx.payoutSplitOf.has(e.contract)) add(ctx.payoutSplitOf.get(e.contract), [...(via || []), e.contract])
    }
    frontier = next
  }
  // --depth stopped the search with contracts whose payers weren't looked for. That doesn't make the
  // scan incomplete: deeper levels are indirect.
  const truncatedAtDepth = frontier.size && opts.depth > 0 ? { depth: opts.depth, contracts: frontier.size } : undefined
  if (truncatedAtDepth)
    log(`Stopped at --depth ${opts.depth}; ${frontier.size} contracts found at that depth may have payers one level further (raise --depth to follow them).`)

  const coverage = [...ctx.coverage.values()].map((c) => ({ ...c, complete: c.failedReads === 0 && !c.error }))
  const complete = supported && coverage.every((c) => c.complete)
  const secs = ((Date.now() - started) / 1000).toFixed(1)
  if (contractType) log(`${target} is itself a ${contractType} with ${own.length} roles (rows with "match": "contract").`)
  if (payoutSplitOf) log(`${target} is the payout split of liquid split ${payoutSplitOf}: distribute the liquid split, not this split.`)
  log(`Found ${results.length} roles in ${new Set(results.map((r) => r.contract)).size} contracts. ${requestCount} HTTP requests (${ctx.holderReads} liquid split balance reads), ${secs}s.`)
  if (ctx.warnings.length) log(`${ctx.warnings.length} warnings (see "warnings" in the output)`)
  if (!complete) log('Incomplete: some contracts were not checked (see "warnings" and "coverage"). A missing contract may be one of them.')

  writeScan(opts, { chainId, address: target, toBlock: latest, supported, complete, truncatedAtDepth, contractType, payoutSplitOf, scanned, coverage, results: [...own, ...results], warnings: ctx.warnings })
}

main().catch((e) => {
  process.stderr.write(`error: ${redact(e instanceof RpcError ? `RPC error ${e.message}` : e.stack || e.message)}\n`)
  process.exit(1)
})
