# Splits

Read a split's recipients and balances, distribute it, create one, and change one you own. This covers v1 (`SplitMain`) and v2 (v2.0, v2.1 and v2.2, push and pull). For how the contracts work and every function, see [docs/split-v2.md](../docs/split-v2.md) and [docs/split-v1.md](../docs/split-v1.md).

Run these from the repo root, in bash or zsh, with `jq` installed.

```sh
export SPLIT=0x...    # the split's address
DEPLOYMENTS=deployments/$(cast chain-id --rpc-url $RPC_URL).json
SPLIT_MAIN=$(jq -r '.contracts.SplitMain.address' $DEPLOYMENTS)
```

## Which version is it?

```sh
cast code $SPLIT --rpc-url $RPC_URL                                        # 0x means nothing is deployed here: wrong chain?
cast call $SPLIT_MAIN "getHash(address)(bytes32)" $SPLIT --rpc-url $RPC_URL  # nonzero: a v1 split
cast call $SPLIT "FACTORY()(address)" --rpc-url $RPC_URL                    # returns an address: a v2 split
```

For a v2 split, look the factory up in the deployments file. The key tells you push or pull and the version (`PullSplitFactory` is v2.0, `PullSplitFactoryV2.1`, `PullSplitFactoryV2.2`, and the same for `PushSplitFactory`):

```sh
FACTORY=$(cast call $SPLIT "FACTORY()(address)" --rpc-url $RPC_URL)
jq -r --arg f "$FACTORY" '.contracts | to_entries[] | select((.value.address|ascii_downcase) == ($f|ascii_downcase)) | "\(.key) deployBlock=\(.value.deployBlock)"' $DEPLOYMENTS
```

`cast call $SPLIT "eip712Domain()(bytes1,string,string,uint256,address,bytes32,uint256[])"` is a second check. Its name and version are `splitWallet` `2` (v2.0), `splitWallet` `2.1` (v2.1), or `PullSplit`/`PushSplit` `2.2` (v2.2).

If neither matches, the address is not a split on this chain. It may be another Splits contract; see [find-your-contracts.md](find-your-contracts.md). If you can't tell what it is, stop and report it as unknown. Don't call distribute on a guess.

For a v1 split, check it isn't the payout split of a [liquid split](#liquid-split). Those look like normal v1 splits, but their recipients are the token holders at the last distribution. Distributing one through `SplitMain` sends its funds to those old holders, and can't be undone.

```sh
LS_CHECK=failed
CONTROLLER=$(cast call $SPLIT_MAIN "getController(address)(address)" $SPLIT --rpc-url $RPC_URL) &&
CODE=$(cast code $CONTROLLER --rpc-url $RPC_URL) && {
  if [ "$CODE" = 0x ]; then LS_CHECK=no
  elif OUT=$(cast call $CONTROLLER "payoutSplit()(address)" --rpc-url $RPC_URL 2>&1); then
    if [ "$(echo $OUT | tr 'A-F' 'a-f')" = "$(echo $SPLIT | tr 'A-F' 'a-f')" ]; then LS_CHECK=yes; else LS_CHECK=no; fi
  elif echo "$OUT" | grep -qi revert; then LS_CHECK=no
  fi
}
echo "payout split of a liquid split: $LS_CHECK (controller $CONTROLLER)"
```

- **`yes`:** stop. Distribute the liquid split (`LS=$CONTROLLER`) with its own `distributeFunds` instead.
- **`no`:** a normal v1 split. Carry on.
- **`failed`, or nothing printed:** an RPC call failed, so the check didn't run. Run it again. Don't distribute until it prints `yes` or `no`.

The snapshot marks these splits with `parent=liquidSplit`, and `scripts/find-contracts.mjs` with `payoutSplitOf`.

## Read a split

A split stores only a hash of its recipients, allocations and distributor fee. The values themselves are in event logs (v2, and v1 on most chains) or in the calldata of the transaction that set them (v1 on Ethereum mainnet). Every recipe below ends by hashing what it found and comparing with the hash onchain. If they match, you have the current recipients, in the exact order distribute and update calls need.

Try the sources in this order and stop at the first that matches the hash:

1. [The indexer snapshot](#from-the-snapshot), if the chain is in it. One download, no RPC scan.
2. The split's own logs: [v2](#v2), or [v1 on most chains](#v1-on-every-chain-except-ethereum-mainnet). Each looks up only this split's events.
3. [v1 on Ethereum mainnet](#v1-on-ethereum-mainnet): the input or trace of the transaction that last set the split. `scripts/find-contracts.mjs` uses the same method.

If nothing matches, stop and tell the user. Don't distribute with recipients you couldn't match.

### From the snapshot

Download `split-recipients.csv.gz` and `splits.csv.gz` from the [snapshot release](snapshot.md#download), then, in the folder you downloaded them to:

```sh
CHAIN_ID=$(cast chain-id --rpc-url $RPC_URL)
S=$(echo $SPLIT | tr 'A-F' 'a-f')
ROWS=$(gzip -dc split-recipients.csv.gz | awk -F, -v c=$CHAIN_ID -v s=$S '$1 == c && $3 == s' | sort -t, -k5,5n)
RECIPIENTS="[$(echo "$ROWS" | cut -d, -f6 | paste -sd, -)]"
ALLOCATIONS="[$(echo "$ROWS" | cut -d, -f7 | paste -sd, -)]"
TOTAL=$(echo "$ROWS" | head -1 | cut -d, -f8)
FEE=$(gzip -dc splits.csv.gz | awk -F, -v c=$CHAIN_ID -v s=$S '$1 == c && $3 == s { print $9 }')
```

The rows are sorted by `idx`, the onchain order. Then check the hash:

```sh
# v1
ACCOUNTS=$RECIPIENTS
cast keccak $(cast abi-encode --packed "f(address[],uint32[],uint32)" "$ACCOUNTS" "$ALLOCATIONS" $FEE)
cast call $SPLIT_MAIN "getHash(address)(bytes32)" $SPLIT --rpc-url $RPC_URL      # must equal the line above

# v2
T="(address[],uint256[],uint256,uint16)"
SPLIT_STRUCT="($RECIPIENTS,$ALLOCATIONS,$TOTAL,$FEE)"
cast keccak $(cast abi-encode "f($T)" "$SPLIT_STRUCT")
cast call $SPLIT "splitHash()(bytes32)" --rpc-url $RPC_URL                       # must equal the line above
```

If the hashes differ, the split changed after the snapshot: use its logs instead.

### v2

```sh
T="(address[],uint256[],uint256,uint16)"    # the Split struct: recipients, allocations, totalAllocation, distributionIncentive
FROM=$(jq -r --arg f "$FACTORY" '.contracts[] | select((.address|ascii_downcase) == ($f|ascii_downcase)) | .deployBlock' $DEPLOYMENTS)

# v2.1 and later record the block of the last create or update; v2.0 doesn't, so scan from the factory's deploy block
B=$(cast call $SPLIT "updateBlockNumber()(uint256)" --rpc-url $RPC_URL 2>/dev/null | cut -d' ' -f1)
DATA=$(cast logs --json --address $SPLIT --from-block ${B:-$FROM} --to-block ${B:-latest} "SplitUpdated($T)" --rpc-url $RPC_URL | jq -r 'last | .data // empty')

if [ -n "$DATA" ]; then
  JSON=$(cast decode-abi --input --json "f($T)" $DATA)
else    # a v2.0 split that was never updated: the struct is in the factory's SplitCreated event
  DATA=$(cast logs --json --address $FACTORY --from-block $FROM "SplitCreated(address indexed split, $T splitParams, address owner, address creator)" $SPLIT --rpc-url $RPC_URL | jq -r 'last | .data')
  JSON=$(cast decode-abi --input --json "f($T,address,address)" $DATA)
fi

SPLIT_STRUCT=$(echo "$JSON" | jq -r '.[0] | "([\(.[0] | join(","))],[\(.[1] | map(tostring) | join(","))],\(.[2]),\(.[3]))"')
echo "$SPLIT_STRUCT"

# check: these two must be equal
cast keccak $(cast abi-encode "f($T)" "$SPLIT_STRUCT")
cast call $SPLIT "splitHash()(bytes32)" --rpc-url $RPC_URL
```

`SPLIT_STRUCT` looks like `([0xAAAA…,0xBBBB…],[70,30],100,0)`: recipient `0xAAAA…` gets 70/100 and `0xBBBB…` 30/100, after a distributor fee of `0` (scaled by `1e6`, so `10000` is 1%). Recipients can be in any order.

If your provider limits `eth_getLogs` ranges, the v2.0 scans need chunking; see [find-your-contracts.md](find-your-contracts.md).

Owner and pause state:

```sh
cast call $SPLIT "owner()(address)" --rpc-url $RPC_URL     # 0x0: immutable
cast call $SPLIT "paused()(bool)" --rpc-url $RPC_URL       # true: only the owner can distribute
```

### v1, on every chain except Ethereum mainnet

`CreateSplit` and `UpdateSplit` include the full split. Take the latest `UpdateSplit`, or `CreateSplit` if it was never updated:

```sh
FROM=$(jq -r '.contracts.SplitMain.deployBlock' $DEPLOYMENTS)

DATA=$(cast logs --json --address $SPLIT_MAIN --from-block $FROM "UpdateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee)" $SPLIT --rpc-url $RPC_URL | jq -r 'last | .data // empty')
[ -z "$DATA" ] && DATA=$(cast logs --json --address $SPLIT_MAIN --from-block $FROM "CreateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address controller)" $SPLIT --rpc-url $RPC_URL | jq -r 'last | .data')

# the first three fields are the same in both events
read -r ACCOUNTS ALLOCATIONS FEE <<< "$(cast decode-abi --input --json "f(address[],uint32[],uint32)" $DATA |
  jq -r '"[\(.[0] | join(","))] [\(.[1] | map(tostring) | join(","))] \(.[2])"')"
echo "$ACCOUNTS $ALLOCATIONS $FEE"
```

Then [check the hash](#check-a-v1-split) and read the controller.

### v1 on Ethereum mainnet

The mainnet `SplitMain` was deployed before the recipients were added to its events: there, `CreateSplit(address indexed split)` and `UpdateSplit(address indexed split)` carry only the split address. The recipients are in the arguments of the call that last set the split: `createSplit`, `updateSplit`, `updateAndDistributeETH` or `updateAndDistributeERC20`.

1. Find that transaction:

   ```sh
   FROM=$(jq -r '.contracts.SplitMain.deployBlock' $DEPLOYMENTS)
   TX=$(cast logs --json --address $SPLIT_MAIN --from-block $FROM "UpdateSplit(address indexed split)" $SPLIT --rpc-url $RPC_URL | jq -r 'last | .transactionHash // empty')
   [ -z "$TX" ] && TX=$(cast logs --json --address $SPLIT_MAIN --from-block $FROM "CreateSplit(address indexed split)" $SPLIT --rpc-url $RPC_URL | jq -r 'last | .transactionHash')
   ```

2. Get the calldata of the calls it made to `SplitMain`. If the transaction was sent to `SplitMain` directly, that's the transaction input. If it went through another contract (a Safe, a factory, a liquid split), the call to `SplitMain` is an internal call; a `callTracer` trace lists it:

   ```sh
   lc() { echo "$1" | tr '[:upper:]' '[:lower:]'; }
   if [ "$(lc $(cast tx $TX to --rpc-url $RPC_URL))" = "$(lc $SPLIT_MAIN)" ]; then
     CALLS=$(cast tx $TX input --rpc-url $RPC_URL)
   else
     CALLS=$(cast rpc debug_traceTransaction $TX '{"tracer":"callTracer"}' --rpc-url $RPC_URL |
       jq -r --arg sm "$(lc $SPLIT_MAIN)" '.. | objects | select(.to? == $sm) | .input')
   fi
   ```

3. Decode each call and keep the one whose hash matches the split's stored hash. A transaction can touch several splits, so the hash is what tells you which call is this split's:

   ```sh
   WANT=$(cast call $SPLIT_MAIN "getHash(address)(bytes32)" $SPLIT --rpc-url $RPC_URL)
   echo "$CALLS" | while read -r IN; do
     case ${IN:0:10} in
       0x7601f782) SIG="createSplit(address[],uint32[],uint32,address)"; I=0 ;;
       0xecef0ace) SIG="updateSplit(address,address[],uint32[],uint32)"; I=1 ;;
       0xa5e3909e) SIG="updateAndDistributeETH(address,address[],uint32[],uint32,address)"; I=1 ;;
       0x77b1e4e9) SIG="updateAndDistributeERC20(address,address,address[],uint32[],uint32,address)"; I=2 ;;
       *) continue ;;
     esac
     read -r ACCOUNTS ALLOCATIONS FEE <<< "$(cast decode-calldata --json "$SIG" "$IN" |
       jq -r --argjson i $I '"[\(.[$i] | join(","))] [\(.[$i+1] | map(tostring) | join(","))] \(.[$i+2])"')"
     GOT=$(cast keccak $(cast abi-encode --packed "f(address[],uint32[],uint32)" "$ACCOUNTS" "$ALLOCATIONS" $FEE))
     [ "$GOT" = "$WANT" ] && echo "ACCOUNTS=$ACCOUNTS ALLOCATIONS=$ALLOCATIONS FEE=$FEE"
   done
   ```

   The loop runs in a subshell, so set the three printed variables yourself before moving on.

If your RPC doesn't support `debug_traceTransaction`:

- **`cast run $TX --rpc-url $RPC_URL`** replays the transaction locally and prints a trace with decoded internal calls. Look for the line `0x2ed6c4B5…::updateSplit(...)` (or `createSplit`, `updateAndDistribute…`) and copy the arrays and fee. It needs an RPC with historical state (an archive node), and it can be slow for busy blocks. `--quick` skips replaying the earlier transactions in the block.
- **A Safe transaction** (`cast tx $TX input` starts with `0x6a761202`) carries the inner call in its `data` argument:

  ```sh
  cast decode-calldata --json "execTransaction(address,uint256,bytes,uint8,uint256,uint256,uint256,address,address,bytes)" $(cast tx $TX input --rpc-url $RPC_URL) | jq -r '.[0], .[3], .[2]'
  ```

  If the first line is `SplitMain` and the second is `0`, the third is the `SplitMain` calldata: use it as `CALLS` in step 3. If the operation is `1`, the Safe called a MultiSend contract with several calls packed together; use a trace instead.

### Check a v1 split

```sh
cast keccak $(cast abi-encode --packed "f(address[],uint32[],uint32)" "$ACCOUNTS" "$ALLOCATIONS" $FEE)
cast call $SPLIT_MAIN "getHash(address)(bytes32)" $SPLIT --rpc-url $RPC_URL           # must equal the line above
cast call $SPLIT_MAIN "getController(address)(address)" $SPLIT --rpc-url $RPC_URL     # 0x0: immutable
cast call $SPLIT_MAIN "getNewPotentialController(address)(address)" $SPLIT --rpc-url $RPC_URL   # nonzero: a control transfer is pending
```

`ALLOCATIONS` are out of `1000000`, and `FEE` is scaled the same way (`10000` is 1%). The controller in the `CreateSplit` event is the one the split was created with; `getController` is the current one.

### Balances waiting to be distributed

v1, per token:

```sh
cast call $SPLIT_MAIN "getETHBalance(address)(uint256)" $SPLIT --rpc-url $RPC_URL
cast call $SPLIT_MAIN "getERC20Balance(address,address)(uint256)" $SPLIT $TOKEN --rpc-url $RPC_URL
```

For a split address these return the funds sitting in the split plus anything already credited to the split inside `SplitMain` (for example, its share as a recipient of another split). That total, less 1 or 2 units left behind for gas, is what the next distribute splits.

v2, per token (`0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE` for the native token):

```sh
cast call $SPLIT "getSplitBalance(address)(uint256,uint256)" $TOKEN --rpc-url $RPC_URL
```

The first number is the balance in the split's own wallet, the second its balance in the Warehouse. The next distribute splits both, less 1 unit of each. A small balance after a distribution is what was left behind, not new funds: the 1 unit kept for gas, plus any remainder from rounding each recipient's share down.

### Which tokens?

Nothing onchain lists the ERC20s a split holds. Run [the `Transfer` scan](README.md#which-erc20s-does-an-address-hold) with `ADDR=$SPLIT`, and `CREATED_BY` set to `SplitMain` for a v1 split or to the factory's key from [Which version is it?](#which-version-is-it) for a v2 split. Check the tokens you care about with the balance calls above. Funds credited to the split by another split don't appear here: for v2, scan the Warehouse instead (see [withdraw.md](withdraw.md#which-tokens), with `ACCOUNT=$SPLIT`); for v1, see the `DistributeERC20` approach in the same section.

## Distribute

Nothing distributes a split on its own. Splits used to run a bot that distributed splits; it is turned off. A distributor fee gives other people a reason to distribute, but nobody has to, so if funds are sitting in a split, distribute it yourself.

Anyone can distribute any split; the funds always go to the recipients. The split's distributor fee, if any, goes to the address you pass as the distributor, so pass your own. Simulate with `cast call --from $ME`, then send the same arguments with `cast send`.

Before you send, check:

1. **You know the version**, and a v1 split isn't a liquid split's payout split ([Which version is it?](#which-version-is-it)).
2. **The recipients match the onchain hash** ([Read a split](#read-a-split)). Pass them exactly as read, in the same order.
3. **A v2 split isn't paused**, or the sender is its owner: `cast call $SPLIT "paused()(bool)"`. A paused split can only be distributed by its owner. If that isn't the user, stop and say so.
4. **The token isn't stuck by the [USDT problem](#usdt-in-older-pull-splits)**, for a v2.0 or v2.1 pull split.

### v2

```sh
cast call $SPLIT "distribute($T,address,address)" "$SPLIT_STRUCT" $TOKEN $ME --from $ME --rpc-url $RPC_URL
cast send $SPLIT "distribute($T,address,address)" "$SPLIT_STRUCT" $TOKEN $ME --rpc-url $RPC_URL --account my-wallet
```

`$T` and `$SPLIT_STRUCT` come from [reading the split](#v2). To pass the struct by hand, write it as one quoted tuple, with the arrays in brackets: `"([0xAAAA…,0xBBBB…],[70,30],100,0)"`. Use `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE` as `$TOKEN` for the native token.

- **Pull split:** the shares are credited to each recipient in the Warehouse. They then [withdraw](withdraw.md).
- **Push split:** the shares are sent straight to the recipients. For ERC20s, one recipient that can't receive the token makes the whole call revert. For the native token, a recipient that can't receive is credited in the Warehouse instead.
- **Distributor fee:** on a pull split it is credited to the distributor in the Warehouse; on a push split it is sent.
- **Reverts with `0x9e87fac8` (`Paused()`):** the owner has paused the split. Only the owner can distribute it.
- **Reverts with `InvalidSplit()`:** the struct doesn't match `splitHash`. Read it again.

To distribute a fixed amount rather than the whole balance, use the five-argument `distribute`; see [docs/split-v2.md](../docs/split-v2.md#split-functions).

#### USDT in older pull splits

A v2.0 or v2.1 pull split can fail the first time it distributes mainnet USDT or a similar token; [the docs explain why](../docs/README.md#v20-v21-v22). v2.2, push splits, and tokens the split has distributed before are not affected.

- **v2.1:** deposit the split's balance into the Warehouse first, then distribute as usual. Anyone can call `depositToWarehouse` (only the owner while the split is paused). Use the first number from `getSplitBalance`, minus 1:

  ```sh
  AMOUNT=$(cast call $SPLIT "getSplitBalance(address)(uint256,uint256)" $TOKEN --rpc-url $RPC_URL | head -1 | cut -d' ' -f1)
  cast call $SPLIT "depositToWarehouse(address,uint256)" $TOKEN $(echo "$AMOUNT - 1" | bc) --from $ME --rpc-url $RPC_URL    # simulate
  cast send $SPLIT "depositToWarehouse(address,uint256)" $TOKEN $(echo "$AMOUNT - 1" | bc) --rpc-url $RPC_URL --account my-wallet
  ```

  If `AMOUNT` is 0 or 1 there is nothing to deposit. The deposit uses about 2.7 million gas. Show the user the cost before they send it.
- **v2.0:** only the owner can fix it, by approving the Warehouse from the split. Then anyone can distribute:

  ```sh
  OWNER=$(cast call $SPLIT "owner()(address)" --rpc-url $RPC_URL)    # 0x0: nobody can fix it
  WAREHOUSE=$(jq -r '.contracts.SplitsWarehouse.address' $DEPLOYMENTS)
  CALLS="[($TOKEN,0,$(cast calldata 'approve(address,uint256)' $WAREHOUSE $(cast max-uint)))]"
  cast call $SPLIT "execCalls((address,uint256,bytes)[])" "$CALLS" --from $OWNER --rpc-url $RPC_URL    # simulate
  cast send $SPLIT "execCalls((address,uint256,bytes)[])" "$CALLS" --rpc-url $RPC_URL --account owner-wallet
  ```

  With no owner, nobody can distribute that token from the split. Report it; don't retry.

### v1

ETH and ERC20s have separate functions. Pass the split address, the three values from [reading the split](#v1-on-every-chain-except-ethereum-mainnet), and the distributor:

```sh
# ETH (the chain's native token)
cast call $SPLIT_MAIN "distributeETH(address,address[],uint32[],uint32,address)" $SPLIT "$ACCOUNTS" "$ALLOCATIONS" $FEE $ME --from $ME --rpc-url $RPC_URL
cast send $SPLIT_MAIN "distributeETH(address,address[],uint32[],uint32,address)" $SPLIT "$ACCOUNTS" "$ALLOCATIONS" $FEE $ME --rpc-url $RPC_URL --account my-wallet

# an ERC20
cast call $SPLIT_MAIN "distributeERC20(address,address,address[],uint32[],uint32,address)" $SPLIT $TOKEN "$ACCOUNTS" "$ALLOCATIONS" $FEE $ME --from $ME --rpc-url $RPC_URL
cast send $SPLIT_MAIN "distributeERC20(address,address,address[],uint32[],uint32,address)" $SPLIT $TOKEN "$ACCOUNTS" "$ALLOCATIONS" $FEE $ME --rpc-url $RPC_URL --account my-wallet
```

By hand, the arrays look like `"[0xAAAA…,0xBBBB…]" "[500000,500000]"`, in the same order as the split.

The shares, and the distributor fee, are credited inside `SplitMain`. Recipients then [withdraw](withdraw.md). A revert with selector `0xdd5ff457` (`InvalidSplit__InvalidHash`) means the accounts, allocations or fee don't match the split.

### Liquid split

A [liquid split](../docs/liquid-split.md) pays the current holders of its ERC-1155 token through a v1 split it controls (`payoutSplit()`). Distribute it with the liquid split's own `distributeFunds`, which sets that split's recipients to the holders you pass and distributes in one step. Don't distribute `payoutSplit` through `SplitMain` ([why](#which-version-is-it)).

`distributeFunds` needs the full holder list described in [the accounts list](../docs/liquid-split.md#the-accounts-list). Start from the snapshot's holders (`liquid-split-holders.csv.gz`, from the [snapshot release](snapshot.md#download)) and check their balances now:

```sh
export LS=0x...    # the liquid split's address
CHAIN_ID=$(cast chain-id --rpc-url $RPC_URL)
CANDIDATES=$(gzip -dc liquid-split-holders.csv.gz | awk -F, -v c=$CHAIN_ID -v l=$(echo $LS | tr 'A-F' 'a-f') '$1 == c && $3 == l { print $4 }')

HOLDERS=$(echo "$CANDIDATES" | while read -r A; do
  B=$(cast call $LS "balanceOf(address,uint256)(uint256)" $A 0 --rpc-url $RPC_URL | cut -d' ' -f1)
  [ "$B" != 0 ] && echo "$A $B"
done | LC_ALL=C sort -u)
echo "$HOLDERS" | awk '{ s += $2 } END { print "total", s }'    # must be 1000, the full supply
ACCOUNTS="[$(echo "$HOLDERS" | cut -d' ' -f1 | paste -sd, -)]"
```

A total of 1000 proves no holder is missing. If it's less, tokens moved after the snapshot: take the candidates from the token's transfer events instead, with the [`getlogs` function](find-your-contracts.md#scan-logs-in-chunks), and run the `HOLDERS` lines again:

```sh
FROM=$(jq -r '.contracts.LiquidSplitFactory.deployBlock' $DEPLOYMENTS)
TO=$(cast block-number --rpc-url $RPC_URL)
CANDIDATES=$( { getlogs $FROM $TO --address $LS "TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 amount)"
                getlogs $FROM $TO --address $LS "TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] amounts)"
              } | jq -r '.topics[3]' | sort -u | while read -r T; do cast parse-bytes32-address $T | tr 'A-F' 'a-f'; done)
```

If the total still isn't 1000, stop. Then distribute, with `0x0000000000000000000000000000000000000000` for ETH or an ERC20's address:

```sh
cast call $LS "distributeFunds(address,address[],address)" $TOKEN "$ACCOUNTS" $ME --from $ME --rpc-url $RPC_URL    # simulate
cast send $LS "distributeFunds(address,address[],address)" $TOKEN "$ACCOUNTS" $ME --rpc-url $RPC_URL --account my-wallet
```

The holders' shares are credited in `SplitMain`, like any v1 split; they then [withdraw](withdraw.md).

### Nested splits

A split's recipient can be another split, or another Splits contract. Pay out the outer contract first, then the inner one. What the inner contract got decides what comes in between:

- **Tokens, sent to its address.** Push splits, a waterfall's `waterfallFunds`, pass-through wallets and vesting releases send tokens. Pay out the inner contract next. One exception: a push split credits a recipient's native-token share in the Warehouse when the recipient can't receive it ([v2 distribute](#v2-1)). Withdraw that credit to the recipient first ([withdraw.md](withdraw.md)), then pay it out.
- **A credit its own distribute picks up.** A v1 split inside a v1 split is credited in `SplitMain`, and a v2 split inside a v2 pull split in the Warehouse. Distributing the inner split includes that credit. Nothing else to do.
- **Any other credit.** A v1 split credits every recipient in `SplitMain`, and a pull split in the Warehouse; a waterfall's pull flow holds balances in the waterfall. No other inner contract can reach it: withdraw it to the inner contract's address first (`SplitMain.withdraw`, `SplitsWarehouse.withdraw` or the waterfall's `withdraw`; anyone can call them, see [withdraw.md](withdraw.md)), then pay it out. This covers a v2 split inside a v1 split, a v1 split inside a pull split, and a swapper, waterfall, pass-through wallet or vesting module paid by a v1 or pull split.

## Create a split

Use v2. The latest version is v2.2. Use a pull split unless you have a few recipients you trust to accept every token you'll send: pull splits cost less gas and one bad recipient can't block the others. See [push vs pull](../docs/split-v2.md#push-vs-pull).

```sh
FACTORY=$(jq -r '.contracts["PullSplitFactoryV2.2"].address' $DEPLOYMENTS)    # or PushSplitFactoryV2.2
T="(address[],uint256[],uint256,uint16)"

# recipients, allocations, totalAllocation, distributionIncentive
SPLIT_STRUCT="([0xAAAA…,0xBBBB…],[60,40],100,0)"
OWNER=$ME    # 0x0000000000000000000000000000000000000000 for an immutable split

cast call $FACTORY "createSplit($T,address,address)(address)" "$SPLIT_STRUCT" $OWNER $ME --from $ME --rpc-url $RPC_URL    # simulate; prints the new address
cast send $FACTORY "createSplit($T,address,address)" "$SPLIT_STRUCT" $OWNER $ME --rpc-url $RPC_URL --account my-wallet
```

- **Allocations** can be any scale. Each recipient gets `allocation / totalAllocation` of what's left after the distributor fee. `totalAllocation` must equal the sum of the allocations exactly, or creation reverts with `InvalidSplit_TotalAllocationMismatch()` (`0x123c9c81`).
- **Order** doesn't matter. v2 does not check that recipients are sorted or unique. A recipient listed twice is paid for each entry.
- **Distribution incentive** is the distributor fee, scaled by `1e6`: `10000` is 1%, the maximum is `65535` (6.5535%). Leave it at `0` if you'll distribute yourself; set one if you want bots or others to distribute for you.
- **Owner** `0x0` makes the split permanent: nobody can change the recipients, pause it, or move funds out of it. With an owner, you can fix mistakes later, but the owner can also redirect future funds.
- **Creator** (the third argument) is only recorded in the event.

The simulated address is the one `createSplit` will use, as long as nobody creates an identical split with the same owner first. `predictDeterministicAddress($T,address)` returns the same.

To fix the address in advance, or create the same split at the same address on several chains, use a salt:

```sh
SALT=0x$(openssl rand -hex 32)
cast call $FACTORY "predictDeterministicAddress($T,address,bytes32)(address)" "$SPLIT_STRUCT" $OWNER $SALT --rpc-url $RPC_URL
cast call $FACTORY "createSplitDeterministic($T,address,address,bytes32)(address)" "$SPLIT_STRUCT" $OWNER $ME $SALT --from $ME --rpc-url $RPC_URL    # simulate
cast send $FACTORY "createSplitDeterministic($T,address,address,bytes32)" "$SPLIT_STRUCT" $OWNER $ME $SALT --rpc-url $RPC_URL --account my-wallet
```

The address depends on the struct, the owner and the salt. If a split already exists there, v2.1 and v2.2 return it without creating anything (v2.0 reverts). `isDeployed($T,address,bytes32)(address,bool)` checks first.

v1 `SplitMain.createSplit` still works but has stricter rules (at least two recipients, sorted ascending, allocations summing to exactly `1000000`) and leaves recipients only in calldata on Ethereum mainnet. Use it only if you need a v1 split, for example to pay into a contract that expects one; see [docs/split-v1.md](../docs/split-v1.md).

## Update a split

Only the owner (v2) or controller (v1) can do these. If the owner is a multisig, build the calldata with `cast calldata` and submit it there (see [signing transactions](README.md#signing-transactions)).

Funds already in a split are distributed by whatever recipients it has when someone next calls distribute. Distribute first if the current recipients should get what's there.

### v2

Each `cast send` has its simulation on the line above.

```sh
# replace recipients, allocations and fee
cast call $SPLIT "updateSplit($T)" "$NEW_SPLIT_STRUCT" --from $ME --rpc-url $RPC_URL
cast send $SPLIT "updateSplit($T)" "$NEW_SPLIT_STRUCT" --rpc-url $RPC_URL --account my-wallet

# stop others from distributing; false to undo
cast call $SPLIT "setPaused(bool)" true --from $ME --rpc-url $RPC_URL
cast send $SPLIT "setPaused(bool)" true --rpc-url $RPC_URL --account my-wallet

# immediate; 0x0 makes the split immutable
cast call $SPLIT "transferOwnership(address)" $NEW_OWNER --from $ME --rpc-url $RPC_URL
cast send $SPLIT "transferOwnership(address)" $NEW_OWNER --rpc-url $RPC_URL --account my-wallet
```

`transferOwnership` takes effect at once, with no acceptance step: check the new address carefully. A revert with `0x82b42900` (`Unauthorized()`) means the sender isn't the owner. The owner can also make arbitrary calls from the split with `execCalls`; see [docs/split-v2.md](../docs/split-v2.md#split-functions).

### v1

```sh
cast call $SPLIT_MAIN "updateSplit(address,address[],uint32[],uint32)" $SPLIT "$NEW_ACCOUNTS" "$NEW_ALLOCATIONS" $NEW_FEE --from $ME --rpc-url $RPC_URL
cast send $SPLIT_MAIN "updateSplit(address,address[],uint32[],uint32)" $SPLIT "$NEW_ACCOUNTS" "$NEW_ALLOCATIONS" $NEW_FEE --rpc-url $RPC_URL --account my-wallet

# step 1, by the controller
cast call $SPLIT_MAIN "transferControl(address,address)" $SPLIT $NEW_CONTROLLER --from $ME --rpc-url $RPC_URL
cast send $SPLIT_MAIN "transferControl(address,address)" $SPLIT $NEW_CONTROLLER --rpc-url $RPC_URL --account my-wallet

# step 2, by the new controller
cast call $SPLIT_MAIN "acceptControl(address)" $SPLIT --from $NEW_CONTROLLER --rpc-url $RPC_URL
cast send $SPLIT_MAIN "acceptControl(address)" $SPLIT --rpc-url $RPC_URL --account new-controller-wallet

# undo step 1
cast call $SPLIT_MAIN "cancelControlTransfer(address)" $SPLIT --from $ME --rpc-url $RPC_URL
cast send $SPLIT_MAIN "cancelControlTransfer(address)" $SPLIT --rpc-url $RPC_URL --account my-wallet

# permanent
cast call $SPLIT_MAIN "makeSplitImmutable(address)" $SPLIT --from $ME --rpc-url $RPC_URL
cast send $SPLIT_MAIN "makeSplitImmutable(address)" $SPLIT --rpc-url $RPC_URL --account my-wallet
```

v1 accounts must be sorted ascending by address (compare them as lowercase hex), with no duplicates, every allocation above 0, allocations summing to exactly `1000000`, and a fee of at most `100000` (10%). A revert with `0xac6bd233` (`InvalidSplit__AccountsOutOfOrder`) means the accounts aren't sorted. `updateAndDistributeETH` and `updateAndDistributeERC20` update and then distribute in one transaction, with the same arguments as the distribute functions.
