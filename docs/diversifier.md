# Diversifier

A diversifier converts an income stream into a fixed mix of tokens, for example 40% into a stablecoin and the rest kept as received. It isn't a contract type of its own: one factory call creates a [pass-through wallet](pass-through-wallet.md) that forwards to a [v1 split](split-v1.md), whose recipients can be [swappers](swapper.md).

Source: [splits-diversifier](https://github.com/0xSplits/splits-diversifier/tree/main/src). Addresses: [deployments](../deployments/README.md) (`DiversifierFactory`).

## How it works

```
diversifier (pass-through wallet)
  └─ passThrough → v1 split (distributor fee 0, controlled by the diversifier)
        ├─ recipient address
        ├─ swapper → beneficiary
        └─ swapper → beneficiary
```

- The diversifier's address is the pass-through wallet. Funds sent there move on when someone calls `passThroughTokens` on it.
- The split is a mutable v1 split in `SplitMain` with the diversifier as controller and a distributor fee of 0. Distribute it with `SplitMain.distributeETH` / `distributeERC20`; its recipients' shares are credited in `SplitMain`.
- Swapper recipients must then be withdrawn from `SplitMain` (anyone can withdraw for them) before their balances can be traded with `flash`.
- Swappers the factory creates are owned by the diversifier and share one oracle. If the factory creates a new oracle and its init params name the `DiversifierFactory` as owner, the factory hands ownership to the diversifier. Any other owner in the init params keeps the oracle.
- The diversifier's `owner` controls everything through the pass-through wallet's `execCalls`: updating the split (it's the split's controller), changing swappers and the oracle, pausing. A diversifier with `owner = address(0)` can't be changed.
- Every step is a separate call with no fee, so someone has to run each one: pass through, distribute, withdraw, flash.

To find the parts of an existing diversifier: `passThrough()` on it gives the split. The split's recipients come from the `createSplit` call the factory made (see [split-v1.md](split-v1.md#how-it-works)). For each recipient, check whether it's a swapper by calling `beneficiary()` and `tokenToBeneficiary()`.

## Factory function

```solidity
function createDiversifier(CreateDiversifierParams calldata params_) external returns (address diversifier);

struct CreateDiversifierParams {
    address owner;
    bool paused;                       // initial paused state of the pass-through wallet
    OracleParams oracleParams;         // existing oracle, or factory + data to create one (see swapper.md)
    RecipientParams[] recipientParams;
}
struct RecipientParams {
    address account;                   // a plain recipient; set to address(0) to create a swapper instead
    CreateSwapperParams createSwapperParams;
    uint32 percentAllocation;          // scaled by 1e6; all must sum to 1e6
}
struct CreateSwapperParams {
    address beneficiary;
    address tokenToBeneficiary;
    uint32 defaultScaledOfferFactor;
    SetPairScaledOfferFactorParams[] pairScaledOfferFactors;
}
```

Anyone can call it. The factory sorts the recipients for `SplitMain`, so `recipientParams` can be in any order. The v1 split rules still apply: at least 2 recipients, no duplicates, each allocation above 0.

View functions: `splitMain()`, `swapperFactory()`, `passThroughWalletFactory()`.

## Events

`CreateDiversifier(address indexed diversifier)` from the factory. Creation also emits the events of each part: `CreatePassThroughWallet`, `CreateSwapper` for each new swapper, `CreateUniV3Oracle` if an oracle was created, and `SplitMain`'s `CreateSplit`.
