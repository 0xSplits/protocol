# Recoup

Recoup splits profit instead of revenue: it pays back one group first, then splits what's left. It's a factory that creates a [waterfall](waterfall.md) whose tranches can each be a new [v1 split](split-v1.md), in one transaction. The result is an ordinary waterfall; there is no recoup contract to call afterwards.

Source: [splits-recoup](https://github.com/0xSplits/splits-recoup/tree/main/src). Addresses: [deployments](../deployments/README.md) (`RecoupFactory`, the `Recoup` contract).

## How it works

- Each tranche is either a single address (one recipient with `percentAllocations = [1000000]`) or a group, for which a v1 split is created in `SplitMain` with the tranche's recipients, fee and controller.
- A waterfall is then created over the tranche addresses with the given thresholds. Thresholds are cumulative, as in any waterfall.
- To use it, call `waterfallFunds()` on the waterfall, then distribute any tranche splits through `SplitMain`, then withdraw.
- **Tokens other than the waterfall token** go to the waterfall's `nonWaterfallRecipient`, set from the arguments:
  - `nonWaterfallRecipientAddress` if it's not `address(0)`;
  - otherwise the tranche at `nonWaterfallRecipientTrancheIndex`, if that index is less than `tranches.length`;
  - otherwise `address(0)`, meaning they can be recovered to any tranche.
  Setting both an address and a valid index reverts.
- Creating an immutable v1 split that already exists reverts. In that case pass the existing split's address as a single-recipient tranche.
- Keep it under about 400 tranches, as for any waterfall.

## Factory function

```solidity
function createRecoup(
    address token,                              // waterfall token, address(0) for ETH
    address nonWaterfallRecipientAddress,       // or address(0)
    uint256 nonWaterfallRecipientTrancheIndex,  // tranches.length if not used
    Tranche[] calldata tranches,
    uint256[] calldata thresholds               // tranches.length - 1 cumulative thresholds
) external;

struct Tranche {
    address[] recipients;
    uint32[] percentAllocations;  // scaled by 1e6; v1 split rules apply for 2+ recipients
    address controller;           // v1 split controller, address(0) for immutable
    uint32 distributorFee;        // v1 split fee, max 1e5
}
```

Anyone can call it. It returns nothing; read the waterfall address from the event.

View functions: `splitMain()`, `waterfallModuleFactory()`, `PERCENTAGE_SCALE()`.

## Events

`CreateRecoup(address waterfallModule)` from the recoup factory (not indexed). Creation also emits `SplitMain`'s `CreateSplit` for each new split and the waterfall factory's `CreateWaterfallModule`.

## Errors

`InvalidRecoup__NonWaterfallRecipientTrancheIndexTooLarge()`, `InvalidRecoup__NonWaterfallRecipientSetTwice()`, `InvalidRecoup__TooFewAccounts(uint256 index)`, `InvalidRecoup__TrancheAccountsAndPercentAllocationsMismatch(uint256 index)`, `InvalidRecoup__SingleAddressPercentAllocation(uint256 index, uint32 percentAllocation)`, plus the [v1 split](split-v1.md#errors) and [waterfall](waterfall.md#errors) errors.
