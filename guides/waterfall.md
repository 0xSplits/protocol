# Waterfall

A waterfall pays one token to its recipients in order. The first recipient gets everything up to the first threshold, the next recipient gets everything from there up to the second threshold, and the last recipient gets everything after the last threshold. A waterfall can't be changed after it is created, and it has no owner. See [docs/waterfall.md](../docs/waterfall.md) for how it works.

A waterfall uses `0x0000000000000000000000000000000000000000` for native ETH, not the `0xEeee…` address that v2 splits use.

```sh
export WATERFALL=0x...    # the waterfall's address
```

## Read a waterfall

### Configuration

```sh
cast call $WATERFALL "token()(address)" --rpc-url $RPC_URL
cast call $WATERFALL "getTranches()(address[],uint256[])" --rpc-url $RPC_URL
cast call $WATERFALL "nonWaterfallRecipient()(address)" --rpc-url $RPC_URL
```

`getTranches` returns the recipients, then the thresholds. The thresholds are **cumulative totals** in the token's base units, not the size of each tranche. There is always one fewer threshold than recipients:

```
[0xAAAA…, 0xBBBB…, 0xCCCC…]
[1000000000000000000, 3000000000000000000]
```

This means: the first 1 ETH ever paid out goes to `0xAAAA…`, the next 2 ETH (up to 3 ETH in total) to `0xBBBB…`, and everything after that to `0xCCCC…`.

`nonWaterfallRecipient` is where other tokens sent by mistake can be recovered to. If it is `0x0`, they can be recovered to any of the recipients instead. See [recover other tokens](#recover-other-tokens).

### Progress and funds waiting

```sh
cast call $WATERFALL "distributedFunds()(uint128)" --rpc-url $RPC_URL        # total paid out so far, including amounts held for pull
cast call $WATERFALL "fundsPendingWithdrawal()(uint128)" --rpc-url $RPC_URL  # paid out but held in the contract, see pull flow below
cast balance $WATERFALL --rpc-url $RPC_URL                                   # if token() is 0x0
cast call $TOKEN "balanceOf(address)(uint256)" $WATERFALL --rpc-url $RPC_URL # if token() is an ERC20
```

The amount waiting to be paid out is the balance minus `fundsPendingWithdrawal`. Compare `distributedFunds` with the thresholds to see which tranche is filling. Tranches never reset.

### Preview the next payout

```sh
cast call $WATERFALL "waterfallFunds()" --from $ME --rpc-url $RPC_URL --trace | grep "emit WaterfallFunds"
```

The `WaterfallFunds` event lists who would be paid and how much, in base units. This is the `--trace` preview from [Before every transaction](README.md#before-every-transaction): the event name decodes only if cast can look up its signature, so if the `grep` finds nothing, read the trace's raw topics instead.

## Pay out

```sh
cast call $WATERFALL "waterfallFunds()" --from $ME --rpc-url $RPC_URL    # simulate
cast send $WATERFALL "waterfallFunds()" --rpc-url $RPC_URL --account my-wallet
```

Anyone can call it. It sends the waiting balance straight to the recipients, filling tranches in order. If a recipient is a split, the funds are now in that split: [distribute it](splits.md#distribute) next.

### If a recipient can't receive: pull flow

If one recipient is a contract that rejects the payment, `waterfallFunds` reverts for everyone. Use the pull version instead. It records each recipient's share in the waterfall rather than sending it:

```sh
cast call $WATERFALL "waterfallFundsPull()" --from $ME --rpc-url $RPC_URL    # simulate
cast send $WATERFALL "waterfallFundsPull()" --rpc-url $RPC_URL --account my-wallet
```

Each recipient's share then waits in the waterfall. Anyone can send it to them:

```sh
cast call $WATERFALL "getPullBalance(address)(uint256)" $RECIPIENT --rpc-url $RPC_URL
cast call $WATERFALL "withdraw(address)" $RECIPIENT --from $ME --rpc-url $RPC_URL    # simulate
cast send $WATERFALL "withdraw(address)" $RECIPIENT --rpc-url $RPC_URL --account my-wallet
```

`withdraw` always pays the address you pass, not the caller.

Anyone can call `waterfallFundsPull`, so a waterfall can hold pull balances even if you never used it. If `fundsPendingWithdrawal()` is above 0, check every recipient:

```sh
for R in $(cast call $WATERFALL "getTranches()(address[],uint256[])" --rpc-url $RPC_URL | head -1 | tr -d '[],'); do
  echo "$R $(cast call $WATERFALL "getPullBalance(address)(uint256)" $R --rpc-url $RPC_URL)"
done
```

## Recover other tokens

Tokens other than the waterfall's token can't be paid out through the tranches. Send the whole balance of one to an allowed recipient:

```sh
cast call $WATERFALL "recoverNonWaterfallFunds(address,address)" $OTHER_TOKEN $RECIPIENT --from $ME --rpc-url $RPC_URL
cast send $WATERFALL "recoverNonWaterfallFunds(address,address)" $OTHER_TOKEN $RECIPIENT --rpc-url $RPC_URL --account my-wallet
```

- Anyone can call it.
- If `nonWaterfallRecipient` is set, `$RECIPIENT` must be that address. If it is `0x0`, `$RECIPIENT` must be one of the tranche recipients. Otherwise it reverts with `InvalidTokenRecovery_InvalidRecipient()` (`0xcbf9e1dc`).
- `$OTHER_TOKEN` can be `0x0` for ETH when the waterfall's token is an ERC20. Passing the waterfall's own token reverts with `InvalidTokenRecovery_WaterfallToken()` (`0xaa5030a2`).

## Create a waterfall

```sh
FACTORY=$(jq -r '.contracts.WaterfallModuleFactory.address' deployments/$(cast chain-id --rpc-url $RPC_URL).json)   # run from the repo root

# 1 ETH to A, then 2 more ETH to B, then everything after to C
cast call $FACTORY "createWaterfallModule(address,address,address[],uint256[])(address)" \
  0x0000000000000000000000000000000000000000 \
  0x0000000000000000000000000000000000000000 \
  "[$A,$B,$C]" \
  "[$(cast to-wei 1),$(cast to-wei 3)]" \
  --from $ME --rpc-url $RPC_URL

cast send $FACTORY "createWaterfallModule(address,address,address[],uint256[])" \
  0x0000000000000000000000000000000000000000 \
  0x0000000000000000000000000000000000000000 \
  "[$A,$B,$C]" \
  "[$(cast to-wei 1),$(cast to-wei 3)]" \
  --rpc-url $RPC_URL --account my-wallet
```

Arguments, in order:

1. `token`: the token to pay out. `0x0` for ETH.
2. `nonWaterfallRecipient`: where other tokens can be recovered to. `0x0` lets them go to any recipient.
3. `recipients`: at least 2.
4. `thresholds`: one fewer than `recipients`, cumulative, strictly increasing, greater than zero and below 2^96. Use base units: `cast to-wei 1` for 18 decimals, `cast parse-units 1000 6` for 1000 USDC.

The factory reverts with `InvalidWaterfall__ThresholdsOutOfOrder(uint256)` (`0x45537660`) if the thresholds are not cumulative. Everything about a waterfall is fixed at creation. To change it, create a new one and point payments at it.

Get the new waterfall's address from the factory's `CreateWaterfallModule` event: see [Get a new contract's address from the receipt](README.md#get-a-new-contracts-address-from-the-receipt).
