# Oracle

Swappers price trades through an oracle: any contract with `getQuoteAmounts`. Splits deployed two kinds, one using Uniswap v3 TWAPs and one using Chainlink feeds. Each oracle instance is a clone with an owner who sets which pairs it supports.

Source: [splits-oracle](https://github.com/0xSplits/splits-oracle/tree/main/src). Addresses, including the default oracles Splits created on each chain: [deployments](../deployments/README.md).

## Interface

```solidity
function getQuoteAmounts(QuoteParams[] calldata quoteParams_) external view returns (uint256[] memory);
// QuoteParams = ((address base, address quote) quotePair, uint128 baseAmount, bytes data)
```

Returns, for each entry, how much `quote` the `baseAmount` of `base` is worth. `address(0)` means ETH; the oracles price it as WETH. If `base` and `quote` are the same token, the amount comes back unchanged. Both oracle types revert for a pair they have no settings for, and revert while paused.

## UniV3Oracle

Prices from a Uniswap v3 pool's time-weighted average tick.

- Each pair has a `PairDetail { address pool; uint32 period; }`. `period` is the TWAP window in seconds; `0` falls back to the oracle's `defaultPeriod`.
- Pairs are stored sorted, so setting `(A, B)` also covers `(B, A)`.
- An L2 variant (`UniV3OracleL2Impl`) also checks the chain's sequencer uptime feed and reverts while the sequencer is down or just restarted.

| Function | Caller | Description |
|---|---|---|
| `getQuoteAmounts(QuoteParams[] quoteParams_) view returns (uint256[])` | Anyone, when not paused | See above. Reverts if the pool's history is shorter than the period. |
| `getPairDetails((address base, address quote)[] quotePairs_) view returns ((address pool, uint32 period)[])` | Anyone | Settings for each pair. |
| `defaultPeriod() view returns (uint32)` | Anyone | |
| `setDefaultPeriod(uint32 defaultPeriod_)` | Owner | |
| `setPairDetails(((address base, address quote) quotePair, (address pool, uint32 period) pairDetail)[] params_)` | Owner | |
| `setPaused(bool)`, `transferOwnership(address)` | Owner | |

Factory (`UniV3OracleFactory`):

| Function | Caller | Description |
|---|---|---|
| `createUniV3Oracle((address owner, bool paused, uint32 defaultPeriod, SetPairDetailParams[] pairDetails) params_) returns (address)` | Anyone | Creates an oracle. |
| `createOracle(bytes data_) returns (address)` | Anyone | Same, with the params ABI-encoded. This is what a swapper's `createOracleParams` calls. |

Events: `CreateUniV3Oracle(address indexed oracle, (address,bool,uint32,((address,address),(address,uint32))[]) params)` from the factory; `SetDefaultPeriod(uint32)`, `SetPairDetails(((address,address),(address,uint32))[])`, `SetPaused(bool)`, `OwnershipTransferred(address indexed, address indexed)` from the oracle.

## ChainlinkOracle

Prices from one or more Chainlink feeds chained together.

- Each pair has a `PairDetail { bytes path; bool inverted; }`. `path` is a packed list of 25-byte feed entries: feed address (20 bytes), `staleAfter` (`uint24`, seconds), `decimals` (`uint8`, must match the feed), `mul` (`bool`). The price starts at the first feed's answer; each later feed multiplies it (`mul = true`) or divides it. `inverted` flips the final price.
- Setting `(A, B)` also stores `(B, A)` with `inverted` flipped.
- Reverts if any feed answer is older than its `staleAfter`, negative, or the result is zero.
- An L2 variant (`ChainlinkOracleL2Impl`) adds a sequencer uptime check.

| Function | Caller | Description |
|---|---|---|
| `getQuoteAmounts(QuoteParams[] quoteParams_) view returns (uint256[])` | Anyone, when not paused | See above. |
| `getPairDetails((address base, address quote)[] quotePairs_) view returns ((bytes path, bool inverted)[])` | Anyone | |
| `setPairDetails(((address base, address quote) quotePair, (bytes path, bool inverted) pairDetail)[] params_)` | Owner | |
| `setPaused(bool)`, `transferOwnership(address)` | Owner | |

Factory (`ChainlinkOracleFactory`, `ChainlinkOracleL2Factory`):

| Function | Caller | Description |
|---|---|---|
| `createOracle(bytes data_, bytes32 salt_) returns (address oracle)` | Anyone | Creates an oracle at a deterministic address. `data_` is the ABI-encoded `(address owner, bool paused, SetPairDetailParams[] pairDetails)`. |
| `predictDeterministicAddress(bytes data_, bytes32 salt_) view returns (address)` | Anyone | |
| `isDeployed(bytes data_, bytes32 salt_) view returns (address, bool)` | Anyone | |

Events: `CreateChainlinkOracle(address indexed oracle, (address,bool,((address,address),(bytes,bool))[]) params)` from the factory; `SetPairDetails(...)`, `SetPaused(bool)`, `OwnershipTransferred(address indexed, address indexed)` from the oracle.

Note that the Chainlink factory's `createOracle` takes a salt, so it does not match the `createOracle(bytes)` that a swapper's `createOracleParams` calls. To use a Chainlink oracle in a swapper, create it first and pass its address.

## Errors

UniV3: `InvalidPair_PoolNotSet()`. Chainlink: `InvalidPair_FeedNotSet((address,address))`, `StalePrice(address feed, uint256 timestamp)`, `NegativePrice(address feed, int256 price)`, `ZeroPrice()`. L2 variants: `SequencerDown()`, `GracePeriodNotOver()`, and for UniV3 L2 `PoolPeriodNotOver()` (the TWAP window reaches back into a sequencer outage). Both: `Unauthorized()`, `Paused()`.
