# Find your contracts

Nothing onchain lists the Splits contracts that pay an address. Split recipients live in event data, not in indexed topics, so no RPC query can filter on them. To find them, read every creation and update event since each factory was deployed, decode it, and keep the ones that name you.

[`scripts/find-contracts.mjs`](../scripts/find-contracts.mjs) does that for one address on one chain. It can also search the [indexer snapshot](snapshot.md) first, which needs no RPC. The rest of this page explains how it works, so you can check a result or do part of it by hand with `cast`.

## Start with the snapshot

```sh
node scripts/find-contracts.mjs --snapshot --address $ME > snapshot-candidates.json
```

This downloads `contracts-by-address.csv.gz` (about 34 MB) from the [snapshot release](snapshot.md) and searches it on every chain the old indexer covered, in a few seconds, with no RPC. If you already have the file, pass it instead: `--snapshot` takes a file (`path/to/contracts-by-address.csv.gz`), the directory it's in, or a URL. The script reads `manifest.json` from the same place.

```json
{
  "source": "snapshot",
  "file": "https://github.com/0xSplits/protocol/releases/download/snapshot-2026-12-11/contracts-by-address.csv.gz",
  "exportedAt": "2026-12-11T21:36:43Z",
  "address": "0x…me",
  "note": "Candidates from the indexer snapshot, …",
  "chains": [
    { "chainId": 8453, "name": "Base", "inSnapshot": true, "snapshotBlock": 69164774, "rows": 2, "liveScan": true },
    { "chainId": 42220, "name": "Celo", "inSnapshot": false, "snapshotBlock": null, "rows": 0, "liveScan": true },
    { "chainId": 81457, "name": "Blast", "inSnapshot": true, "snapshotBlock": 39794730, "rows": 1, "liveScan": false },
    "…"
  ],
  "results": [
    { "chainId": 8453, "chain": "base", "contract": "0x…a", "type": "splitV2.2-push", "role": "recipient", "account": "0x…me", "share": 0.25, "extra": "idx=1;allocation=250000;total=1000000", "match": "address", "snapshotBlock": 69164774 },
    { "chainId": 8453, "chain": "base", "contract": "0x…me", "type": "liquidSplit", "role": "holder", "account": "0x…h", "share": 0.5, "extra": "ownership=500000;split=0x…s", "match": "contract", "snapshotBlock": 69164774 }
  ],
  "warnings": []
}
```

Each result is a row of `contracts-by-address.csv.gz` ([columns](snapshot.md#contracts-by-addresscsvgz)), with `address` renamed `account` as in the live scan. `match` says which column holds your address: `address` when you have `role` in `contract`, `contract` when your address is the contract itself, so you learn its type and who is in it. `snapshotBlock` is the chain's `indexed_through_block`: the row is the state as of that block. `chains` lists every chain the live scan can check and every chain in the snapshot, including those with no rows. `inSnapshot` says whether the old indexer covered the chain, and `liveScan` whether the chain has a file in [`deployments/`](../deployments/README.md), so the live scan can check it. Run outside a clone of this repo, the script can't see `deployments/`: it then lists only the snapshot's chains, with `liveScan: null`. Blast and Holesky don't: the snapshot is the only record there. `--chain-id <id>` keeps one chain, and `--format csv` writes CSV with a `# note` line at the end.

These are candidates, not the current state. Anything that changed after the snapshot's block is missing, and the snapshot isn't exhaustive: it leaves out contracts the indexer never tracked, and `manifest.json` lists known gaps. So run the live scan below on every chain the user might have used, not only the chains with rows: it verifies the candidates and finds contracts created since the snapshot, and contracts on chains the indexer never covered (`inSnapshot: false`). An empty result means the snapshot has no rows for your address, not that you have no contracts.

## Run the live scan

```sh
node scripts/find-contracts.mjs --address $ME > my-contracts.json
```

Run it from the repo root with Node.js 18 or newer, with `RPC_URL` exported as in [setup](README.md#setup) (or pass `--rpc <url>`, which leaves the URL in your shell history). It needs no `npm install`. It reads contract addresses and deploy blocks from `deployments/<chainId>.json` for the chain the RPC is on, prints progress to stderr, and writes the results to stdout. Run it once per chain.

```json
{
  "chainId": 8453,
  "address": "0x…me",
  "toBlock": 69128305,
  "supported": true,
  "complete": true,
  "scanned": ["SplitMain", "PullSplitFactory", "PushSplitFactory", "…"],
  "coverage": [
    { "contract": "SplitMain", "address": "0x2ed6…", "fromBlock": 2293907, "toBlock": 69128305, "reads": 3, "failedReads": 0, "complete": true },
    "…"
  ],
  "results": [
    { "chainId": 8453, "contract": "0x…a", "type": "splitV1", "role": "recipient", "account": "0x…me", "share": 0.3, "match": "address", "depth": 0 },
    { "chainId": 8453, "contract": "0x…b", "type": "splitV2.2-push", "role": "recipient", "account": "0x…me", "share": 0.0025, "match": "address", "depth": 0 },
    { "chainId": 8453, "contract": "0x…c", "type": "splitV2.2-push", "role": "recipient", "account": "0x…b", "share": 0.028561, "match": "address", "depth": 1, "via": ["0x…b"] }
  ],
  "warnings": []
}
```

Each result says that `account` has `role` in `contract`. `share` is the fraction of the split that goes to `account` (`0.3` is 30%), summed if `account` is listed more than once in the split. Results with `depth` 0 name your address directly. Results with `depth` 1 or more are [nested](#nested-contracts): `via` is the chain of your contracts the money passes through on its way to you.

For a nested result, `share` is what that split pays the intermediate `account`, not you. Your effective share is the product of the shares along the way. Above, `0x…c` pays 2.8561% to `0x…b`, and `0x…b` pays 0.25% to you, so you get 0.028561 × 0.0025 ≈ 0.0071% of what `0x…c` distributes.

Results also list contracts you own or control, and other roles such as a swapper's beneficiary. To list just the splits that pay you directly:

```sh
jq -r '.results[] | select(.role == "recipient" and .depth == 0 and .payoutSplitOf == null) | "\(.contract) \(.type) \(.share)"' my-contracts.json
```

| `type` | `role` | Meaning |
|---|---|---|
| `splitV1` | `recipient`, `controller` | A v1 split in SplitMain. The controller can update it. |
| `splitV2.0-push`, `splitV2.1-pull`, … | `recipient`, `owner` | A v2 split, by factory version and push or pull. The owner can update it. |
| `waterfall` | `tranche-recipient`, `non-waterfall-recipient` | A waterfall module. `tranche` is the tranche's index, from 0. |
| `swapper` | `beneficiary`, `owner` | A swapper. |
| `passThroughWallet` | `pass-through`, `owner` | A pass-through wallet. `pass-through` is where it forwards funds. |
| `vesting` | `beneficiary` | A vesting module. |
| `liquidSplit` | `holder` | You hold the liquid split's ERC1155 token. `balance` is how many of its 1,000 units, and `share` is `balance / 1000`. |

A liquid split pays its holders through a v1 split it controls. That split's `recipient` results carry `payoutSplitOf` (the liquid split) and a `note`: they list the holders as of the liquid split's last distribution, so don't read their `share` as current. The current holders and shares are the liquid split's `holder` results. The nested search doesn't follow these rows, but it does follow the payout split itself: money sent straight to it reaches the current holders at the next distribution, so a split that pays a payout split shows up like one that pays the liquid split.

### A contract's own rows

If the address you search is itself a contract the scan found (a split, waterfall, swapper, pass-through wallet, vesting module or liquid split from the factories in `deployments/`), the output also has `contractType`, and its own rows come first in `results` with `"match": "contract"` and no `depth`: who has which role in it now, such as a split's recipients and owner or controller, a swapper's beneficiary and owner, or a liquid split's current holders. Rows with `"match": "address"` are the roles the address has in other contracts, as above. Use this to find out what a contract is before acting on it:

- **A payout split.** If the address is the v1 split behind a factory liquid split, the output also has a top-level `payoutSplitOf` (the liquid split): distribute the liquid split, never this split. `contractType` alone says `splitV1` for it. The scan doesn't know the payout splits of liquid splits made outside the factory, such as Chaos's, so the [payout-split check in splits.md](splits.md#which-version-is-it) stays required before distributing any v1 split.
- **`contractType: null`** means the scan didn't identify the address: it isn't a contract from the factories in `deployments/`, or the scan or reads that would have found it failed. Check `complete` and `warnings` first. Treat null as unknown and stop; it doesn't mean the address is a wallet.

```sh
jq '{contractType, own: [.results[] | select(.match == "contract") | {role, account, share}]}' my-contracts.json
```

Every result is the current state: a split you were removed from is not listed, and owners, controllers, beneficiaries and pass-through addresses are read from the contract now, not from history.

### Options

| Flag | Use |
|---|---|
| `--snapshot [file\|dir\|url]` | Search the [indexer snapshot](#start-with-the-snapshot) instead of scanning. No RPC. |
| `--format csv` | CSV instead of JSON. Warnings, coverage and `complete` follow the rows as lines starting with `#`. |
| `--depth <n>` | How many levels of nested contracts to follow. Default 1. `0` lists only contracts that name your address. |
| `--deployments <file>` | A deployments file other than `deployments/<chainId>.json`. |
| `--contract Name=0x…[@block]` | Add or override a contract, e.g. `--contract SwapperFactory=0xa244…@7778070`. Without `@block`, the script finds the deploy block by binary search with `eth_getCode`. |
| `--to-block <n>` | Stop at this block instead of the latest. Current state (owners, beneficiaries, liquid split holders and balances) is still read at the latest block. |
| `--max-range <n>` | Largest block range for one `eth_getLogs` call. Default 20,000,000. |
| `--batch <n>` | Calls per JSON-RPC batch. Default 50. When the RPC refuses a batch (HTTP 429, a batch-size error), the script waits, honoring `Retry-After`, and halves the batch for the rest of the run, down to single calls. |
| `--no-trace` | Ethereum mainnet only: don't call `debug_traceTransaction` (see [Ethereum mainnet v1](#ethereum-mainnet-v1-splits)). |

### Not found or not checked

The scan reads current state with `eth_call`: a swapper's beneficiary, an owner, a controller, a liquid split balance. If one of those reads fails, the script can't tell whether the contract involves you, so it doesn't count it as "no match". Each failed read is a `warning` that names the contract, the call and the error:

```json
{ "contract": "0x…s", "type": "swapper", "call": "beneficiary()", "warning": "read failed, so this contract was not checked", "error": "-32000: execution reverted" }
```

`coverage` has one entry per factory or SplitMain the script scanned: the block range of its events (`fromBlock` is its deploy block), how many reads it made, and how many failed. If a factory's whole scan fails (for example, `eth_getLogs` keeps failing), its `coverage` entry gets an `error`, a warning says so, and the other factories' results are still returned. `complete` is `true` only when every scan and every read succeeded on a supported chain. When it's `false`, rerun the scan, or check the contracts in `warnings` by hand, before you tell the user they have nothing there.

`complete` covers errors, not wrong answers: an RPC that silently returns no logs for a range it doesn't have (some pruned or lagging nodes do) looks the same as a range with no contracts. If a result looks thin, compare it with the snapshot or try another RPC.

When the nested search stops at `--depth` with contracts it could still follow, the output has `"truncatedAtDepth": { "depth": 1, "contracts": 3 }` (a `# truncatedAtDepth` line in CSV). This is information, not a warning: every contract the scan read was checked, and only payers further out weren't searched. Raise `--depth` to go further. It's left out with `--depth 0`, where you asked for direct matches only.

A chain with no file in `deployments/` (such as Blast or Holesky) isn't supported: the script prints `"supported": false` with no results and points to the snapshot.

### Time and RPC cost

On an RPC that accepts large `eth_getLogs` ranges, a scan is roughly a hundred to a few thousand requests per chain (about 140 for an address with 764 results on Zora; Ethereum mainnet v1 adds thousands) and takes roughly 1–3 minutes on Alchemy's pay-as-you-go plan, which accepts unlimited `eth_getLogs` block ranges on the major chains. Alchemy's free tier caps each `eth_getLogs` call at 10 blocks, which makes a full scan impractical. Ethereum mainnet v1 adds a `debug_traceTransaction` call for each split it can't rebuild from transaction input. On a public RPC that caps each `eth_getLogs` call at a small block range, a scan can take hours, and some public endpoints prune old logs and fail with errors such as `pruned history unavailable`.

### What it doesn't find

- **Contracts not made by the factories in `deployments/`.** A split, swapper or liquid split deployed some other way doesn't appear in factory events. For example, some liquid splits were deployed directly rather than through `LiquidSplitFactory`: the snapshot lists them, and [splits.md](splits.md#liquid-splits-not-made-by-the-factory) covers them.
- **Diversifiers and recoups as such.** A diversifier is a pass-through wallet that forwards to a split of swappers, and a recoup is a waterfall in front of splits. The script finds those parts: the diversifier's owner shows up as the pass-through wallet's owner, and a recoup shows up as a waterfall and its splits.
- **Pending control transfers.** A v1 split whose controller has started to hand control to you (`InitiateControlTransfer`) isn't yours until you call `acceptControl`, so it isn't listed.

## How it works

The sections below show each step with `cast` and `jq`. Set these first. Run from the repo root.

```sh
DEPLOYMENTS=deployments/$(cast chain-id --rpc-url $RPC_URL).json
addr()  { jq -r ".contracts[\"$1\"].address" $DEPLOYMENTS; }
block() { jq -r ".contracts[\"$1\"].deployBlock" $DEPLOYMENTS; }
TO=$(cast block-number --rpc-url $RPC_URL)
me=$(echo ${ME#0x} | tr 'A-F' 'a-f')      # your address as it appears in log data: lowercase, no 0x
```

On Ethereum, pass-through wallets were created by two factories, `PassThroughWalletFactory` and `PassThroughWalletFactoryAlt`, so scan both.

### Scan logs in chunks

`cast logs` makes one `eth_getLogs` call, so a scan from a deploy block to today usually fails. This function splits the range, halves the chunk when the RPC returns an error, and prints one log per line once every block has been read:

```sh
# getlogs FROM TO <cast logs arguments...>
getlogs() {
  local from=$1 to=$2 step=${STEP:-100000} end out tmp; shift 2
  case $from in ''|*[!0-9]*) echo "getlogs: UNCHECKED: start block '$from' is not a block number" >&2; return 1 ;; esac
  case $to in ''|*[!0-9]*) echo "getlogs: UNCHECKED: end block '$to' is not a block number" >&2; return 1 ;; esac
  [ "$from" -le "$to" ] || { echo "getlogs: UNCHECKED: start block $from is after end block $to" >&2; return 1; }
  tmp=$(mktemp) || return 1
  while [ "$from" -le "$to" ]; do
    end=$(( from + step - 1 )); [ "$end" -gt "$to" ] && end=$to
    if out=$(cast logs --from-block "$from" --to-block "$end" "$@" --json --rpc-url "$RPC_URL" 2>/dev/null) &&
       printf '%s' "$out" | jq -c '.[]' >> "$tmp"; then
      echo "  $end / $to" >&2
      from=$(( end + 1 ))
    elif [ "$step" -gt 1 ]; then
      step=$(( step / 2 ))
    else
      echo "getlogs: UNCHECKED blocks $from-$to: eth_getLogs keeps failing at block $from, so no logs were printed" >&2
      rm -f "$tmp"; return 1
    fi
  done
  cat "$tmp"; rm -f "$tmp"
}
```

If a range keeps failing, or a bound isn't a block number (for example `TO=$(cast block-number ...)` failed, or a `deployBlock` is `null`), `getlogs` prints no logs at all, says `UNCHECKED` on stderr and returns 1. Its output is then unchecked, not empty. Where a result is acted on, capture it first (`if LOGS=$(getlogs ...); then ...`) and report the failure, as the [withdraw](withdraw.md#which-tokens) and [liquid split](splits.md#liquid-split) recipes do. The recipes on this page pipe `getlogs` straight into `jq` to stay short: a failure still prints its `UNCHECKED` line, but the rest of the pipe carries on with what it has, so if you see one, that recipe's result is incomplete. Fix the RPC or range and run it again.

An RPC can also answer a range with an empty list instead of an error. `getlogs` can't tell that from a range with no events; see `complete` in [Not found or not checked](#not-found-or-not-checked).

`STEP` sets the starting chunk. Use your provider's documented limit if you know it. Unlike the script, this function never grows the chunk again, so a large `STEP` that fails once stays halved.

In `cast logs "<event signature>" <values...>`, the values filter the event's parameters in order, and every parameter counts, indexed or not. Pass `""` for each one you skip. The commands below are written that way.

### Latest state wins

A v1 split can be updated by its controller and a v2 split by its owner, and each update replaces the whole recipient list. Group the events by split and keep only the last one, by block number and then log index. If your address is in that last event, you are a recipient now. If it is only in earlier events, you were removed.

### v1 splits

On every chain except Ethereum mainnet, SplitMain's events carry the recipients. Mainnet's events are [shorter](#ethereum-mainnet-v1-splits). Elsewhere they are:

```
CreateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address controller)
UpdateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee)
ControlTransfer(address indexed split, address indexed previousController, address indexed newController)
```

Collect both events, keep the latest per split, and print the splits whose latest event names you:

```sh
SM=$(addr SplitMain); FROM=$(block SplitMain)
getlogs $FROM $TO --address $SM "CreateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address controller)" > v1.jsonl
getlogs $FROM $TO --address $SM "UpdateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee)" >> v1.jsonl

jq -s -r --arg me "$me" '
  group_by(.topics[1])
  | map(max_by([(.blockNumber | length), .blockNumber, (.logIndex | length), .logIndex]))
  | .[] | select(.data | contains($me)) | "0x" + .topics[1][26:]' v1.jsonl
```

`contains` matches your address anywhere in the event data, which in a `CreateSplit` includes the controller. To see the recipients of one split, decode its latest event:

```sh
cast abi-decode -i "f(address[],uint32[],uint32,address)" <data of a CreateSplit>
cast abi-decode -i "f(address[],uint32[],uint32)" <data of an UpdateSplit>
```

Allocations are out of 1,000,000 (`50000` is 5%).

**Controller.** The first controller is in `CreateSplit`, and later ones in `ControlTransfer`. Collect the candidates, then confirm each with `getController`:

```sh
CREATE=$(cast keccak "CreateSplit(address,address[],uint32[],uint32,address)")
{
  jq -r --arg c "$CREATE" --arg me "$me" 'select(.topics[0] == $c and .data[218:258] == $me) | "0x" + .topics[1][26:]' v1.jsonl
  getlogs $FROM $TO --address $SM "ControlTransfer(address indexed split, address indexed previousController, address indexed newController)" "" "" $ME \
    | jq -r '"0x" + .topics[1][26:]'
} | sort -u | while read SPLIT; do
  echo "$SPLIT $(cast call $SM 'getController(address)(address)' $SPLIT --rpc-url $RPC_URL)"
done
```

Keep the lines that end in your address.

### Ethereum mainnet v1 splits

Ethereum's SplitMain emits only the split address:

```
CreateSplit(address indexed split)
UpdateSplit(address indexed split)
```

Onchain it stores only a hash of each split's recipients, allocations and fee. The recipients themselves exist only in the input of the transaction that created or last updated the split. There are about 4,400 v1 splits on Ethereum, so finding yours means rebuilding all of them. That is too slow to do by hand, so let the script do it. This is how:

1. **List every split** with the two events above, and keep the latest event per split.
2. **Read the transaction** behind each latest event (`eth_getTransactionByHash`). When it was sent straight to SplitMain, its input is one of:

   ```
   createSplit(address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address controller)
   updateSplit(address split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee)
   updateAndDistributeETH(address split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address distributorAddress)
   updateAndDistributeERC20(address split, address token, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address distributorAddress)
   ```

   When it went through a Safe (`execTransaction`), a multisend or a multicall, the SplitMain call is still copied byte for byte inside the outer input. The script searches the input for these four selectors and decodes from each match.
3. **Check the hash.** SplitMain's `getHash(split)` returns `keccak256(abi.encodePacked(accounts, percentAllocations, distributorFee))`. A decoded call counts only if its hash matches. This rules out a different split's call in the same transaction, and anything that only looks like a call.
4. **Trace what's left.** When a contract built the arguments itself, for example a liquid split updating its own split, they aren't in the transaction input. The script calls `debug_traceTransaction` with the `callTracer`, takes every call made to SplitMain, and checks the hash again. Your RPC must support `debug_traceTransaction` for this step. Alchemy's does; many providers offer it only on paid plans.

Any split the script can't rebuild is listed under `warnings` with its transaction hash. With `--no-trace`, every split that needs a trace is a warning.

To rebuild one split by hand, follow [splits.md](splits.md#v1-on-ethereum-mainnet).

**Controller.** `getController(split)` works on Ethereum as on other chains. The script calls it for every v1 split.

### v2 splits

Each factory emits `SplitCreated` with the first recipients and the owner. Three versions of the event exist, and a factory can emit more than one:

```
SplitCreated(address indexed split, (address[],uint256[],uint256,uint16) splitParams, address owner, address creator)                 # v2.0, v2.1
SplitCreated(address indexed split, (address[],uint256[],uint256,uint16) splitParams, address owner, address creator, bytes32 salt)   # v2.1, v2.2
SplitCreated(address indexed split, (address[],uint256[],uint256,uint16) splitParams, address owner, address creator, uint256 nonce)  # v2.2
```

`splitParams` is `(recipients, allocations, totalAllocation, distributionIncentive)`. A recipient's share is its allocation divided by `totalAllocation`.

Updates come from the split itself, as `SplitUpdated((address[],uint256[],uint256,uint16))`. v2.1 and v2.2 splits also emit it once at creation; v2.0 splits don't. Since every split emits it from its own address, scan it without `--address` and keep only events from splits the factories created:

```sh
SPLIT='(address[],uint256[],uint256,uint16)'
: > v2.jsonl
for F in PullSplitFactory PushSplitFactory PullSplitFactoryV2.1 PushSplitFactoryV2.1 PullSplitFactoryV2.2 PushSplitFactoryV2.2; do
  [ "$(addr $F)" = null ] && continue
  for SIG in "SplitCreated(address indexed,$SPLIT,address,address)" "SplitCreated(address indexed,$SPLIT,address,address,bytes32)" "SplitCreated(address indexed,$SPLIT,address,address,uint256)"; do
    getlogs $(block $F) $TO --address $(addr $F) "$SIG" >> v2.jsonl
  done
done
getlogs $(block PullSplitFactory) $TO "SplitUpdated($SPLIT)" >> v2.jsonl

jq -s -r --arg me "$me" '
  (map(select(.topics | length == 2) | {key: .topics[1][26:], value: true}) | from_entries) as $splits
  | map(. + {split: (if (.topics | length) == 2 then .topics[1][26:] else .address[2:] end)})
  | map(select($splits[.split]))
  | group_by(.split)
  | map(max_by([(.blockNumber | length), .blockNumber, (.logIndex | length), .logIndex]))
  | .[] | select(.data | contains($me)) | "0x" + .split' v2.jsonl
```

Use the earliest factory deploy block for the `SplitUpdated` scan (`PullSplitFactory` here; check the file if a chain has no v2.0). As with v1, `contains` also matches the owner and creator fields of a `SplitCreated`. Decode a split's latest event to see whether you are a recipient:

```sh
cast abi-decode -i "f($SPLIT,address,address,bytes32)" <data of a SplitCreated>   # use the matching last type
cast abi-decode -i "f($SPLIT)" <data of a SplitUpdated>
```

**Owner.** v2 splits emit `OwnershipTransferred(address indexed oldOwner, address indexed newOwner)` when created and when ownership moves. Many other contracts emit the same event, so keep only addresses that are v2 splits, then confirm with `owner()`:

```sh
getlogs $(block PullSplitFactory) $TO "OwnershipTransferred(address indexed oldOwner, address indexed newOwner)" "" $ME \
  | jq -r '.address' | sort -u | while read A; do
    echo "$A $(cast call $A 'owner()(address)' --rpc-url $RPC_URL)"
  done
```

Keep the lines that end in your address and whose first address is in the factories' `SplitCreated` list. The same scan also turns up swappers, pass-through wallets and liquid splits you own, and contracts that have nothing to do with Splits.

### Waterfalls

Waterfall modules can't be changed, so the creation event is the final state:

```
CreateWaterfallModule(address indexed waterfallModule, address token, address nonWaterfallRecipient, address[] recipients, uint256[] thresholds)
```

```sh
getlogs $(block WaterfallModuleFactory) $TO --address $(addr WaterfallModuleFactory) \
  "CreateWaterfallModule(address indexed waterfallModule, address token, address nonWaterfallRecipient, address[] recipients, uint256[] thresholds)" \
  | jq -r --arg me "$me" 'select(.data | contains($me)) | "0x" + .topics[1][26:]'
```

`contains` also matches the `token` field, which matters only if your address is a token. Decode with `cast abi-decode -i "f(address,address,address[],uint256[])" <data>`.

### Swappers and pass-through wallets

Owners can change a swapper's beneficiary and a pass-through wallet's destination at any time, and those events don't index the new address. Read the current value from every instance instead:

```sh
getlogs $(block SwapperFactory) $TO --address $(addr SwapperFactory) \
  "CreateSwapper(address indexed swapper, (address,bool,address,address,address,uint32,((address,address),uint32)[]) params)" \
  | jq -r '"0x" + .topics[1][26:]' | while read S; do
    echo "$S beneficiary=$(cast call $S 'beneficiary()(address)' --rpc-url $RPC_URL) owner=$(cast call $S 'owner()(address)' --rpc-url $RPC_URL)"
  done | grep -i ${ME#0x}

getlogs $(block PassThroughWalletFactory) $TO --address $(addr PassThroughWalletFactory) \
  "CreatePassThroughWallet(address indexed passThroughWallet, (address,bool,address) params)" \
  | jq -r '"0x" + .topics[1][26:]' | while read W; do
    echo "$W passThrough=$(cast call $W 'passThrough()(address)' --rpc-url $RPC_URL) owner=$(cast call $W 'owner()(address)' --rpc-url $RPC_URL)"
  done | grep -i ${ME#0x}
```

Base has about 6,000 swappers, so this loop makes 12,000 calls there. The script batches them.

### Vesting modules

The beneficiary is indexed and can't change, so one filtered scan is enough:

```sh
getlogs $(block VestingModuleFactory) $TO --address $(addr VestingModuleFactory) \
  "CreateVestingModule(address indexed vestingModule, address indexed beneficiary, uint256 vestingPeriod)" "" $ME \
  | jq -r '"0x" + .topics[1][26:]'
```

### Liquid splits

A liquid split's recipients are whoever holds its ERC1155 token (id `0`), in proportion to their balance. Holders change with every token transfer, so check your balance in each one:

```sh
getlogs $(block LiquidSplitFactory) $TO --address $(addr LiquidSplitFactory) "CreateLS1155Clone(address indexed ls)" \
  | jq -r '"0x" + .topics[1][26:]' | while read LS; do
    echo "$LS $(cast call $LS 'balanceOf(address,uint256)(uint256)' $ME 0 --rpc-url $RPC_URL)"
  done | grep -v ' 0$'
```

Each liquid split also controls a v1 split, its `payoutSplit()`, which it updates to match the holders whenever it distributes. So a holder can also show up as a recipient of that v1 split, as of the last distribution. The script reads `payoutSplit()` from every liquid split and marks those rows with `payoutSplitOf`.

Contracts can hold liquid split tokens too. The script lists everyone who ever received each liquid split's token from its `TransferSingle` and `TransferBatch` logs, then, at each level of the [nested search](#nested-contracts), reads `balanceOf` only for the accounts on that list.

To find liquid splits that weren't made by the factory, look for ERC1155 `TransferSingle` and `TransferBatch` events with your address as `to` (`cast logs "TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 amount)" "" "" $ME`). That returns every ERC1155 token you ever received, not only liquid splits, so check each contract before you trust it.

## Nested contracts

A split can pay another split, a swapper, or any other contract. If one of your splits is a recipient of a second split, part of the second split's money reaches you through the first. To find these, repeat the search with each contract you found as the address: a split that names your split as a recipient pays you indirectly.

The script does this from the events it has already read. The only extra RPC calls are liquid split balances, for accounts that ever received a liquid split's token. It follows only roles that move money (`recipient`, `tranche-recipient`, `non-waterfall-recipient`, `beneficiary`, `pass-through`, `holder`), not `owner` or `controller`. So if you hold a liquid split's tokens, a split that lists the liquid split as a recipient, or a pass-through wallet that forwards to it, shows up at depth 1. The default `--depth 1` goes one level: contracts that pay into contracts that pay you. Raise it to go further.

To get the money out of a nested split, distribute the outer split first, then the inner one. See [splits.md](splits.md#nested-splits).
