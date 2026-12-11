# Waterfall

A waterfall pays recipients in order. The first recipient gets everything until a threshold is reached, then the next, and so on; the last recipient gets everything after the final threshold. Each waterfall handles one token.

Source: [splits-waterfall](https://github.com/0xSplits/splits-waterfall/tree/master/src). Addresses: [deployments](../deployments/README.md) (`WaterfallModuleFactory`).

## How it works

- A waterfall has `n` recipients and `n - 1` thresholds. Thresholds are **cumulative totals** of the waterfall token, not per-tranche amounts. Recipients `[A, B, C]` with thresholds `[100, 300]` pay A the first 100, B the next 200, and C everything after 300.
- Funds sent to the waterfall wait in its balance. `waterfallFunds()` (anyone can call it) pays out the whole balance according to how much has already been distributed. `distributedFunds()` is that running total, and it never resets.
- One payout can span tranches: if 250 arrives at once with nothing distributed yet, A gets 100 and B gets 150.
- **Push or pull.** `waterfallFunds()` sends payouts directly. If a recipient can't receive (a contract that reverts), use `waterfallFundsPull()`, which credits payouts inside the waterfall instead. Each recipient then calls (or has someone call) `withdraw(account)`. Credited funds are tracked in `fundsPendingWithdrawal()` and aren't paid out again.
- **Other tokens.** Tokens other than the waterfall token can be sent out with `recoverNonWaterfallFunds`. If the waterfall has a `nonWaterfallRecipient`, they can only go there. If it's `address(0)`, they can go to any of the waterfall's recipients, chosen by the caller.
- The waterfall has no owner, no fee and no pause. It can't be changed after creation. To change the terms, create a new one.
- There is no distributor fee, so nobody is paid to call `waterfallFunds`. A recipient usually has to do it.
- The token is `address(0)` for ETH. Thresholds are in the token's base units.

### Notes

- A distribution must fit in one transaction, so don't create more than about 400 tranches.
- Thresholds must each fit in `uint96`, and `distributedFunds` in `uint128`. Tokens with very large supplies or decimals can hit these limits.

## Factory functions

| Function | Caller | Description |
|---|---|---|
| `createWaterfallModule(address token, address nonWaterfallRecipient, address[] recipients, uint256[] thresholds) returns (address wm)` | Anyone | Creates a waterfall. Needs at least 2 recipients and exactly `recipients.length - 1` thresholds, strictly increasing, the first above 0, each at most `type(uint96).max`. Recipients can repeat. |
| `wmImpl() view returns (address)` | Anyone | The implementation the factory clones. |

## Waterfall functions

| Function | Caller | Description |
|---|---|---|
| `waterfallFunds() payable` | Anyone | Pays out the current balance of the waterfall token to the next-in-line recipients. |
| `waterfallFundsPull() payable` | Anyone | Same, but credits recipients for later `withdraw` instead of sending. |
| `withdraw(address account)` | Anyone | Sends `account` its credited pull balance. |
| `recoverNonWaterfallFunds(address nonWaterfallToken, address recipient) payable` | Anyone | Sends the whole balance of a non-waterfall token (`address(0)` for ETH) to `recipient`, which must match the rules above. Reverts for the waterfall token itself. |

View functions:

| Function | Returns |
|---|---|
| `token()` | The waterfall token (`address(0)` for ETH) |
| `nonWaterfallRecipient()` | Where other tokens can be recovered to, or `address(0)` for any recipient |
| `getTranches()` | `(address[] recipients, uint256[] thresholds)` |
| `distributedFunds()` | Total of the waterfall token ever paid out or credited (`uint128`) |
| `fundsPendingWithdrawal()` | Credited but not yet withdrawn (`uint128`) |
| `getPullBalance(address account)` | `account`'s credited balance |

To see which tranche is active, compare `distributedFunds()` with the thresholds. The amount the next `waterfallFunds()` will pay out is the contract's token balance minus `fundsPendingWithdrawal()`.

## Events

| Event | Emitted by | When |
|---|---|---|
| `CreateWaterfallModule(address indexed waterfallModule, address token, address nonWaterfallRecipient, address[] recipients, uint256[] thresholds)` | Factory | Creation |
| `WaterfallFunds(address[] recipients, uint256[] payouts, uint256 pullFlowFlag)` | Waterfall | Each payout. `pullFlowFlag` is `0` for push, `1` for pull. |
| `RecoverNonWaterfallFunds(address nonWaterfallToken, address recipient, uint256 amount)` | Waterfall | `recoverNonWaterfallFunds` |
| `Withdrawal(address account, uint256 amount)` | Waterfall | `withdraw` |
| `ReceiveETH(uint256 amount)` | Waterfall | Receiving ETH |

None of the waterfall's own events index the recipient, so finding waterfalls that pay an address means reading `CreateWaterfallModule` logs and checking the `recipients` array.

## Errors

Factory: `InvalidWaterfall__TooFewRecipients()`, `InvalidWaterfall__RecipientsAndThresholdsLengthMismatch()`, `InvalidWaterfall__ZeroThreshold()`, `InvalidWaterfall__ThresholdTooLarge(uint256 index)`, `InvalidWaterfall__ThresholdsOutOfOrder(uint256 index)`.

Waterfall: `InvalidTokenRecovery_WaterfallToken()`, `InvalidTokenRecovery_InvalidRecipient()`, `InvalidDistribution_TooLarge()`.
