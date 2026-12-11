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

If neither matches, the address is not a split on this chain. It may be another Splits contract; see [find-your-contracts.md](find-your-contracts.md).

## Read a split

A split stores only a hash of its recipients, allocations and distributor fee. The values themselves are in event logs (v2, and v1 on most chains) or in the calldata of the transaction that set them (v1 on Ethereum mainnet). Every recipe below ends by hashing what it found and comparing with the hash onchain. If they match, you have the current recipients; distribute and update calls need them exactly.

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

On Sepolia, the second SplitMain (`SplitMainAlt` in the deployments file) emits short events like Ethereum mainnet's. If `getHash` is nonzero there, set `SPLIT_MAIN` to it and follow [v1 on Ethereum mainnet](#v1-on-ethereum-mainnet).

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

Nothing onchain lists the ERC20s a split holds. Run [the `Transfer` scan](README.md#which-erc20s-does-an-address-hold) with `ADDR=$SPLIT`, and `CREATED_BY` set to `SplitMain` for a v1 split or to the factory's key from [Which version is it?](#which-version-is-it) for a v2 split. Check the tokens you care about with the balance calls above. Funds credited to the split by another split don't appear here: for v2, scan the Warehouse instead (see [withdraw.md](withdraw.md#which-tokens), with the split's address in place of `$ME`); for v1, see the `DistributeERC20` approach in the same section.

## Distribute

Anyone can distribute any split; the funds always go to the recipients. The split's distributor fee, if any, goes to the address you pass as the distributor, so pass your own. Simulate with `cast call --from $ME`, then send the same arguments with `cast send`.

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
- **Mainnet USDT and other tokens whose `approve` returns nothing:** v2.0 and v2.1 pull splits can't distribute them. See [the docs](../docs/README.md#v20-v21-v22).

To distribute a fixed amount rather than the whole balance, use the five-argument `distribute`; see [docs/split-v2.md](../docs/split-v2.md#split-functions).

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

### Nested splits

If a recipient is itself a split, distribute the outer split first, then the inner one.

- **v1 inside v1, or any v2 split inside a v2 pull split:** the inner split's share is credited to its address in `SplitMain` or the Warehouse, and the inner split's distribute picks it up. Nothing else to do.
- **Across versions:** a v2 split can't distribute what `SplitMain` holds for it, and a v1 split can't distribute what the Warehouse holds for it. Withdraw the inner split's balance to its address first (`SplitMain.withdraw` or `SplitsWarehouse.withdraw`, see [withdraw.md](withdraw.md); anyone can call them), then distribute it.
- **Push splits** send straight to the inner split's address, so distribute the inner split next.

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
