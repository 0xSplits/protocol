# Swapper

A swapper holds the tokens it receives until someone trades with it. It never swaps on its own. A trader calls `flash`: the swapper sends them tokens, and in the same transaction they must pay the beneficiary the oracle's price for those tokens, scaled by the swapper's offer factor, in the output token. If they don't pay enough, the whole transaction reverts. See [docs/swapper.md](../docs/swapper.md) and [docs/oracle.md](../docs/oracle.md) for how it works. If you just want incoming tokens converted without depending on traders, a Splits [automation account](../README.md#an-easier-option-splits-treasury) does it for you.

A swapper uses `0x0000000000000000000000000000000000000000` for native ETH, not the `0xEeee…` address that v2 splits use. If the swapper has an owner, the owner has full control of it, including its funds.

```sh
export SWAPPER=0x...    # the swapper's address
```

## Read a swapper

### Configuration

```sh
cast call $SWAPPER "owner()(address)" --rpc-url $RPC_URL                    # 0x0: nobody can change it
cast call $SWAPPER "paused()(bool)" --rpc-url $RPC_URL                      # true: nobody can call flash, even to forward
cast call $SWAPPER "beneficiary()(address)" --rpc-url $RPC_URL              # who receives the output token
cast call $SWAPPER "tokenToBeneficiary()(address)" --rpc-url $RPC_URL       # the output token, 0x0 for ETH
cast call $SWAPPER "oracle()(address)" --rpc-url $RPC_URL
cast call $SWAPPER "defaultScaledOfferFactor()(uint32)" --rpc-url $RPC_URL
```

The scaled offer factor is a percentage where `1000000` is 100%. At `990000` the beneficiary gets 99% of the oracle's value and the trader keeps a 1% discount as their incentive. Above `1000000` the trader pays a premium.

A swapper can override the factor for specific token pairs. There is no list of overrides; ask for the pairs you care about (`0` means the default applies):

```sh
cast call $SWAPPER "getPairScaledOfferFactors((address,address)[])(uint32[])" "[($INPUT_TOKEN,$OUTPUT_TOKEN)]" --rpc-url $RPC_URL
```

### Can the oracle price a token?

A token can only be traded if the oracle can price it against the output token. First check the oracle is a contract at all: some swappers point at an address with no code on their chain, and nobody can trade with them, or even [forward](#forward-output-tokens) what they hold, until the owner sets a working oracle.

```sh
ORACLE=$(cast call $SWAPPER "oracle()(address)" --rpc-url $RPC_URL)
cast code $ORACLE --rpc-url $RPC_URL      # 0x means no contract

# what the oracle says 1 ETH is worth in the output token, before the offer factor
cast call $ORACLE "getQuoteAmounts(((address,address),uint128,bytes)[])(uint256[])" \
  "[((0x0000000000000000000000000000000000000000,$OUTPUT_TOKEN),$(cast to-wei 1),0x)]" --rpc-url $RPC_URL
```

With a Splits UniV3 oracle, `InvalidPair_PoolNotSet()` (`0x6dafd3c8`) means the oracle has no pool for that pair. The swapper can't trade that token until the oracle or the swapper's settings change. `getPairDetails((address,address)[])((address,uint32)[])` on the oracle shows the pool it uses for a pair.

### Balances waiting to be swapped

```sh
cast balance $SWAPPER --rpc-url $RPC_URL
cast call $TOKEN "balanceOf(address)(uint256)" $SWAPPER --rpc-url $RPC_URL
```

To find which ERC20s it holds, run [the `Transfer` scan](README.md#which-erc20s-does-an-address-hold) with `ADDR=$SWAPPER` and `CREATED_BY=SwapperFactory`.

## If nothing is being swapped

Swaps only happen when someone finds it worth calling `flash`. Traders skip small balances, tokens the oracle can't price, and swappers whose offer factor gives them too little. Funds then sit in the swapper. They are not lost. There are three different jobs, and each has its own requirements:

| Job | Who | Needs |
|---|---|---|
| [Forward output tokens already in the swapper](#forward-output-tokens) | Anyone | A helper contract, a working oracle, swapper not paused |
| [Trade with it yourself](#trade-with-it-yourself) | Anyone | The same, plus an oracle price for the token and a market that pays at least that price |
| [Take tokens out](#take-tokens-out-owner), or change the oracle or offer factor | The owner | Nothing else; works while paused |

If none of these works for the user (for example, the oracle can't price the token, no route pays the oracle price, and the user isn't the owner), stop and report that there is no path right now and why. Don't keep retrying with other amounts or pools. A swapper with no owner has only the first two jobs. A token its oracle can't price then stays in it for good, unless the oracle has an owner who adds a pool for it. The Splits default oracles listed under [Create a swapper](#create-a-swapper) have no owner.

### Pick a helper

`flash` calls back into its caller, so it has to be called from a contract. Splits deployed two helpers, and which ones exist depends on the chain:

```sh
DEPLOYMENTS=deployments/$(cast chain-id --rpc-url $RPC_URL).json    # run from the repo root
jq -r '.contracts | to_entries[] | select(.key == "UniversalSwap" or .key == "UniV3Swap") | "\(.key) \(.value.address)"' $DEPLOYMENTS
```

- **`UniversalSwap`**: runs any list of calls you give it, so it works with any DEX. Use it when the chain has it.
- **`UniV3Swap`**: swaps only through Uniswap v3, with the router it was deployed with. Use it when the chain has no `UniversalSwap` (Sepolia, at the time of writing). Check its router with `cast call $HELPER "swapRouter()(address)"`. On Base that router is SwapRouter02, which lacks the `exactInput` that `UniV3Swap` calls, so trades through it revert there; forwarding still works.
- **Neither**: nobody can call `flash` without deploying a helper. `UniversalSwap` takes no constructor arguments, so the user could deploy their own from [splits-swapper](https://github.com/0xSplits/splits-swapper/blob/main/src/integrations/UniversalSwap.sol); that's their decision. Otherwise only the owner can move the funds.

Neither helper holds funds between transactions. Don't send them any or approve them to spend yours.

Both have `initFlash(swapper, params)`. The params are `(quoteParams, (calls, excessRecipient))` for `UniversalSwap` and `(quoteParams, (exactInputParams, excessRecipient))` for `UniV3Swap`. Each quote is `((inputToken, outputToken), amount, 0x)`, where `outputToken` must be the swapper's `tokenToBeneficiary` and `amount` must not exceed the swapper's balance. Whatever the swap returns beyond what the beneficiary is owed goes to `excessRecipient`.

```sh
US_SIG="initFlash(address,(((address,address),uint128,bytes)[],((address,uint256,bytes)[],address)))"         # UniversalSwap; a call is (to, value, data)
U3_SIG="initFlash(address,(((address,address),uint128,bytes)[],((bytes,address,uint256,uint256,uint256)[],address)))"  # UniV3Swap; a swap is (path, recipient, deadline, amountIn, amountOutMinimum)
```

### Forward output tokens

Every `flash` sends any `tokenToBeneficiary` the swapper holds to the beneficiary. A flash with no quotes does only that:

```sh
HELPER=0x...    # from "Pick a helper"
cast call $HELPER "$US_SIG" $SWAPPER "([],([],$ME))" --from $ME --rpc-url $RPC_URL    # with UniversalSwap
cast call $HELPER "$U3_SIG" $SWAPPER "([],([],$ME))" --from $ME --rpc-url $RPC_URL    # with UniV3Swap
```

Then send the same with `cast send … --account my-wallet`.

Even an empty `flash` asks the oracle for a quote first: the swapper calls `getQuoteAmounts` before anything else. If the oracle has no code on this chain, is paused, or (on an L2) reports the sequencer down, forwarding reverts too, often with no error data. Check with `cast code $ORACLE` (see [Can the oracle price a token?](#can-the-oracle-price-a-token)); only the owner can fix it, with `setOracle`.

Don't call the swapper's `payback()` yourself. It is part of the flash callback, and ETH sent to it outside a flash is not credited to you.

### Trade with it yourself

The helper takes the swapper's tokens, swaps them, pays the beneficiary what the swapper requires, and sends you the rest. Work out what the beneficiary is owed first, and use it as the swap's minimum output:

```sh
IN=0x0000000000000000000000000000000000000000    # the token to sell; 0x0 for ETH
OUT=$(cast call $SWAPPER "tokenToBeneficiary()(address)" --rpc-url $RPC_URL)
ORACLE=$(cast call $SWAPPER "oracle()(address)" --rpc-url $RPC_URL)
AMOUNT=$(cast balance $SWAPPER --rpc-url $RPC_URL)    # for an ERC20: cast call $IN "balanceOf(address)(uint256)" $SWAPPER | cut -d' ' -f1

QUOTE=$(cast call $ORACLE "getQuoteAmounts(((address,address),uint128,bytes)[])(uint256[])" "[(($IN,$OUT),$AMOUNT,0x)]" --rpc-url $RPC_URL | tr -d '[]' | cut -d' ' -f1)
FACTOR=$(cast call $SWAPPER "getPairScaledOfferFactors((address,address)[])(uint32[])" "[($IN,$OUT)]" --rpc-url $RPC_URL | tr -d '[]' | cut -d' ' -f1)
[ "$FACTOR" = 0 ] && FACTOR=$(cast call $SWAPPER "defaultScaledOfferFactor()(uint32)" --rpc-url $RPC_URL | cut -d' ' -f1)
OWED=$(echo "$QUOTE * $FACTOR / 1000000" | bc)
MIN_OUT=$OWED    # raise it to keep a profit for yourself
```

`MIN_OUT` protects you: without it, anything above `OWED` can be taken by a sandwich attack. The beneficiary is protected either way, since `flash` reverts unless they get `OWED`.

If the swap can't return `MIN_OUT`, the simulation reverts (`Too little received` from Uniswap). That means the market won't pay the oracle price for that amount. A smaller amount or a deeper pool may work; if it still reverts, the trade isn't viable now. Report it rather than lowering `MIN_OUT`.

#### With UniversalSwap

ETH in, USDC out, through Uniswap's SwapRouter02 on Base (`0x2626664c2603336E57B271c5C0b26F421741e481`; look up the router for other chains in Uniswap's docs):

```sh
HELPER=$(jq -r '.contracts.UniversalSwap.address' $DEPLOYMENTS)
ROUTER=0x2626664c2603336E57B271c5C0b26F421741e481
WETH=0x4200000000000000000000000000000000000006

# swap the ETH the swapper sends to the helper; the output goes back to the helper
SWAP=$(cast calldata "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))" "($WETH,$OUT,500,$HELPER,$AMOUNT,$MIN_OUT,0)")

cast call $HELPER "$US_SIG" $SWAPPER "([(($IN,$OUT),$AMOUNT,0x)],([($ROUTER,$AMOUNT,$SWAP)],$ME))" --from $ME --rpc-url $RPC_URL
```

`500` is the pool fee tier (0.05%); pick a pool with liquidity.

An ERC20 in and ETH out takes three calls: approve the router, swap into WETH held by the router (`0x…0002` means the router itself), then unwrap it to the helper:

```sh
APPROVE=$(cast calldata "approve(address,uint256)" $ROUTER $AMOUNT)
SWAP=$(cast calldata "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))" "($IN,$WETH,500,0x0000000000000000000000000000000000000002,$AMOUNT,$MIN_OUT,0)")
UNWRAP=$(cast calldata "unwrapWETH9(uint256,address)" $MIN_OUT $HELPER)

cast call $HELPER "$US_SIG" $SWAPPER "([(($IN,$OUT),$AMOUNT,0x)],([($IN,0,$APPROVE),($ROUTER,0,$SWAP),($ROUTER,0,$UNWRAP)],$ME))" --from $ME --rpc-url $RPC_URL
```

#### With UniV3Swap

The helper approves the router itself, and wraps or unwraps ETH, so each swap is just Uniswap v3's `ExactInputParams`: a path, the helper as recipient, a deadline, the amount and the minimum. A path is packed as token, fee (3 bytes), token:

```sh
HELPER=$(jq -r '.contracts.UniV3Swap.address' $DEPLOYMENTS)
WETH=$(cast call $HELPER "weth9()(address)" --rpc-url $RPC_URL)
SELL=$IN; [ "$IN" = 0x0000000000000000000000000000000000000000 ] && SELL=$WETH
BUY=$OUT; [ "$OUT" = 0x0000000000000000000000000000000000000000 ] && BUY=$WETH
SWAP_PATH=$(cast concat-hex $SELL 0x0001f4 $BUY)    # 0x0001f4 = the 500 (0.05%) fee tier
DEADLINE=$(( $(date +%s) + 600 ))

cast call $HELPER "$U3_SIG" $SWAPPER "([(($IN,$OUT),$AMOUNT,0x)],([($SWAP_PATH,$HELPER,$DEADLINE,$AMOUNT,$MIN_OUT)],$ME))" --from $ME --rpc-url $RPC_URL
```

The pool must exist on the helper's router (`swapRouter()`). `UniV3Swap` reverts with `InsufficientFunds()` (`0x356680b7`) if the swaps return less than the beneficiary is owed.

#### Errors

`flash` reverts with `Paused()` (`0x9e87fac8`) if the swapper is paused, `Invalid_QuoteToken()` (`0x9bee1b4b`) if the output token in a quote isn't `tokenToBeneficiary`, and `InsufficientFunds_InContract()` (`0x2a2161cc`) if the amount is more than the swapper holds. With an oracle that can't price the pair, it reverts with the oracle's error, such as `InvalidPair_PoolNotSet()` (`0x6dafd3c8`).

## Owner actions

All of these revert with `Unauthorized()` (`0x82b42900`) unless sent by the owner. Each `cast send` has its simulation on the line above.

```sh
cast call $SWAPPER "setPaused(bool)" true --from $ME --rpc-url $RPC_URL
cast send $SWAPPER "setPaused(bool)" true --rpc-url $RPC_URL --account my-wallet

cast call $SWAPPER "setBeneficiary(address)" $NEW_BENEFICIARY --from $ME --rpc-url $RPC_URL
cast send $SWAPPER "setBeneficiary(address)" $NEW_BENEFICIARY --rpc-url $RPC_URL --account my-wallet

cast call $SWAPPER "setTokenToBeneficiary(address)" $NEW_OUTPUT_TOKEN --from $ME --rpc-url $RPC_URL
cast send $SWAPPER "setTokenToBeneficiary(address)" $NEW_OUTPUT_TOKEN --rpc-url $RPC_URL --account my-wallet

cast call $SWAPPER "setOracle(address)" $NEW_ORACLE --from $ME --rpc-url $RPC_URL
cast send $SWAPPER "setOracle(address)" $NEW_ORACLE --rpc-url $RPC_URL --account my-wallet

cast call $SWAPPER "setDefaultScaledOfferFactor(uint32)" 980000 --from $ME --rpc-url $RPC_URL
cast send $SWAPPER "setDefaultScaledOfferFactor(uint32)" 980000 --rpc-url $RPC_URL --account my-wallet

cast call $SWAPPER "setPairScaledOfferFactors(((address,address),uint32)[])" "[(($INPUT_TOKEN,$OUTPUT_TOKEN),980000)]" --from $ME --rpc-url $RPC_URL
cast send $SWAPPER "setPairScaledOfferFactors(((address,address),uint32)[])" "[(($INPUT_TOKEN,$OUTPUT_TOKEN),980000)]" --rpc-url $RPC_URL --account my-wallet

cast call $SWAPPER "transferOwnership(address)" $NEW_OWNER --from $ME --rpc-url $RPC_URL
cast send $SWAPPER "transferOwnership(address)" $NEW_OWNER --rpc-url $RPC_URL --account my-wallet
```

Setting a pair's factor to `0` makes it use the default again. Transferring ownership to `0x0` is permanent.

### Take tokens out (owner)

`execCalls` makes the swapper call any contract. Each call is `(to, value, data)`; `value` is ETH sent from the swapper's balance. This sends an ERC20 balance and an ETH balance to `$RECIPIENT`:

```sh
CALLS="[($TOKEN,0,$(cast calldata 'transfer(address,uint256)' $RECIPIENT $TOKEN_AMOUNT)),($RECIPIENT,$ETH_AMOUNT,0x)]"
cast call $SWAPPER "execCalls((address,uint256,bytes)[])" "$CALLS" --from $ME --rpc-url $RPC_URL    # simulate
cast send $SWAPPER "execCalls((address,uint256,bytes)[])" "$CALLS" --rpc-url $RPC_URL --account my-wallet
```

`execCalls` works while the swapper is paused. The same pattern can call a DEX to swap from the swapper directly.

## Create a swapper

```sh
FACTORY=$(jq -r '.contracts.SwapperFactory.address' deployments/$(cast chain-id --rpc-url $RPC_URL).json)   # run from the repo root

# owner, paused, beneficiary, tokenToBeneficiary, (oracle, (oracleFactory, oracleInitData)), defaultScaledOfferFactor, pairScaledOfferFactors
PARAMS="($ME,false,$BENEFICIARY,$OUTPUT_TOKEN,($ORACLE,(0x0000000000000000000000000000000000000000,0x)),990000,[])"

cast call $FACTORY "createSwapper((address,bool,address,address,(address,(address,bytes)),uint32,((address,address),uint32)[]))(address)" "$PARAMS" --from $ME --rpc-url $RPC_URL
cast send $FACTORY "createSwapper((address,bool,address,address,(address,(address,bytes)),uint32,((address,address),uint32)[]))" "$PARAMS" --rpc-url $RPC_URL --account my-wallet
```

- **Owner:** `0x0` makes every setting permanent, and tokens the oracle can't price can never leave. Use an owner unless you are sure.
- **Oracle:** pass an existing oracle and leave the factory and data empty, as above. Splits deployed one ownerless UniV3 oracle per chain, which most swappers use:

  | Chain | Oracle |
  |---|---|
  | Ethereum (1) | `0x8E0E20Ea43A88214A0908F32Cd14395022e823A6` |
  | Optimism (10) | `0x6D55930014eCAF994B9D71a9917364f91CB20345` |
  | Polygon (137) | `0x8DeF6ed1f27A02b26024C78aDcE2957d23DFD672` |
  | Base (8453) | `0x6B99b2E868B6E3B8b259E296c4c6aBffbB1AaB94` |
  | Arbitrum (42161) | `0x8DeF6ed1f27A02b26024C78aDcE2957d23DFD672` |

  To deploy a new oracle in the same transaction, set the oracle to `0x0` and pass an oracle factory and its encoded init params; see [docs/oracle.md](../docs/oracle.md).
- **Pair factors:** `[((tokenA,tokenB),factor),…]`. The order of the two tokens doesn't matter.

Get the new swapper's address from the factory's `CreateSwapper` event: see [Get a new contract's address from the receipt](README.md#get-a-new-contracts-address-from-the-receipt).
