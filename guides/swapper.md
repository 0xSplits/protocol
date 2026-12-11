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
cast call $SWAPPER "paused()(bool)" --rpc-url $RPC_URL                      # true: nobody can trade with it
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

A token can only be traded if the oracle can price it against the output token. First check the oracle is a contract at all: some swappers point at an address with no code on their chain, and nobody can trade with them until the owner sets a working oracle.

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

Swaps only happen when someone finds it worth calling `flash`. Traders skip small balances, tokens the oracle can't price, and swappers whose offer factor gives them too little. Funds then sit in the swapper. They are not lost. You have these options:

- **Anyone:** [trade with it yourself](#trade-with-it-yourself) through the UniversalSwap helper, or [push output tokens already in the swapper](#push-output-tokens-already-in-the-swapper) to the beneficiary.
- **The owner:** [take the tokens out with `execCalls`](#take-tokens-out-owner), give traders a bigger discount with a lower offer factor, or set an oracle that can price the token.

If the swapper has no owner, only the first option exists. A token its oracle can't price then stays in it for good, unless the oracle has an owner who adds a pool for it. The Splits default oracles listed under [Create a swapper](#create-a-swapper) have no owner.

### Trade with it yourself

UniversalSwap (`0xd0647614beb4a003095596826116f43d8461af5e` on Ethereum, Optimism, Polygon, Base, Arbitrum and Robinhood Chain; listed as `UniversalSwap` in the deployments file) calls `flash` for you. It runs a list of calls you give it (usually a DEX swap), pays the beneficiary what the swapper requires, and sends anything left over to an address you choose. If your swap returns less than the swapper requires, the transaction reverts and you lose only gas. It never holds funds between transactions, so don't send it any or approve it to spend yours.

The arguments are the swapper, then `(quoteParams, (calls, excessRecipient))`. Each quote is `((inputToken, outputToken), amount, 0x)`, where `outputToken` must be the swapper's `tokenToBeneficiary` and `amount` must not exceed the swapper's balance. Each call is `(to, value, data)`.

ETH in, USDC out, with Uniswap's SwapRouter02 on Base (`0x2626664c2603336E57B271c5C0b26F421741e481`; look up the router for other chains in Uniswap's docs):

```sh
US=0xd0647614beb4a003095596826116f43d8461af5e
ROUTER=0x2626664c2603336E57B271c5C0b26F421741e481
WETH=0x4200000000000000000000000000000000000006
USDC=0x833589fCD6eDb6E08f4c7C32D4f71b54bdA02913
AMOUNT=$(cast balance $SWAPPER --rpc-url $RPC_URL)

# swap the ETH the swapper sends to UniversalSwap; output goes back to UniversalSwap
SWAP=$(cast calldata "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))" "($WETH,$USDC,500,$US,$AMOUNT,0,0)")

cast call $US "initFlash(address,(((address,address),uint128,bytes)[],((address,uint256,bytes)[],address)))" \
  $SWAPPER "([((0x0000000000000000000000000000000000000000,$USDC),$AMOUNT,0x)],([($ROUTER,$AMOUNT,$SWAP)],$ME))" \
  --from $ME --rpc-url $RPC_URL
```

Then run the same with `cast send … --account my-wallet`. `500` is the pool fee tier (0.05%); pick a pool with liquidity.

These examples set the swap's `amountOutMinimum` to `0`. The beneficiary is still protected, since `flash` reverts unless they get the oracle price, but anything you receive above that can be taken by a sandwich attack. Set a minimum in a real trade.

An ERC20 in and ETH out takes three calls: approve the router, swap into WETH held by the router (`0x…0002` means the router itself), then unwrap it to UniversalSwap:

```sh
AMOUNT=$(cast call $USDC "balanceOf(address)(uint256)" $SWAPPER --rpc-url $RPC_URL | cut -d' ' -f1)
APPROVE=$(cast calldata "approve(address,uint256)" $ROUTER $AMOUNT)
SWAP=$(cast calldata "exactInputSingle((address,address,uint24,address,uint256,uint256,uint160))" "($USDC,$WETH,500,0x0000000000000000000000000000000000000002,$AMOUNT,0,0)")
UNWRAP=$(cast calldata "unwrapWETH9(uint256,address)" 0 $US)

cast call $US "initFlash(address,(((address,address),uint128,bytes)[],((address,uint256,bytes)[],address)))" \
  $SWAPPER "([(($USDC,0x0000000000000000000000000000000000000000),$AMOUNT,0x)],([($USDC,0,$APPROVE),($ROUTER,0,$SWAP),($ROUTER,0,$UNWRAP)],$ME))" \
  --from $ME --rpc-url $RPC_URL
```

`flash` reverts with `Paused()` (`0x9e87fac8`) if the swapper is paused, `Invalid_QuoteToken()` (`0x9bee1b4b`) if the output token in a quote isn't `tokenToBeneficiary`, and `InsufficientFunds_InContract()` (`0x2a2161cc`) if the amount is more than the swapper holds.

### Push output tokens already in the swapper

Every `flash` also sends any `tokenToBeneficiary` the swapper holds to the beneficiary. A flash with no quotes does only that:

```sh
cast call $US "initFlash(address,(((address,address),uint128,bytes)[],((address,uint256,bytes)[],address)))" \
  $SWAPPER "([],([],$ME))" --from $ME --rpc-url $RPC_URL
```

Don't call the swapper's `payback()` yourself. It is part of the flash callback, and ETH sent to it outside a flash is not credited to you.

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
