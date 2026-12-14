# Docs

How each Splits contract works, and every function and event you need to call it. For step-by-step commands, see the [guides](../guides/README.md). For addresses on each chain, see [deployments](../deployments/README.md).

When these docs and the contract source disagree, the source is right.

| Contract | Page | Source |
|---|---|---|
| Split v2 (push and pull) | [split-v2.md](split-v2.md) | [splits-contracts-monorepo](https://github.com/0xSplits/splits-contracts-monorepo/tree/main/packages/splits-v2) |
| Warehouse (v2 balances) | [warehouse.md](warehouse.md) | [splits-contracts-monorepo](https://github.com/0xSplits/splits-contracts-monorepo/tree/main/packages/splits-v2) |
| Split v1 (`SplitMain`) | [split-v1.md](split-v1.md) | [splits-contracts](https://github.com/0xSplits/splits-contracts) |
| Waterfall | [waterfall.md](waterfall.md) | [splits-waterfall](https://github.com/0xSplits/splits-waterfall) |
| Swapper | [swapper.md](swapper.md) | [splits-swapper](https://github.com/0xSplits/splits-swapper) |
| Oracle | [oracle.md](oracle.md) | [splits-oracle](https://github.com/0xSplits/splits-oracle) |
| Pass-through wallet | [pass-through-wallet.md](pass-through-wallet.md) | [splits-pass-through-wallet](https://github.com/0xSplits/splits-pass-through-wallet) |
| Vesting | [vesting.md](vesting.md) | [splits-vesting](https://github.com/0xSplits/splits-vesting) |
| Liquid split | [liquid-split.md](liquid-split.md) | [splits-liquid](https://github.com/0xSplits/splits-liquid) |
| Diversifier | [diversifier.md](diversifier.md) | [splits-diversifier](https://github.com/0xSplits/splits-diversifier) |
| Recoup | [recoup.md](recoup.md) | [splits-recoup](https://github.com/0xSplits/splits-recoup) |

## How funds move

Every contract follows the same three steps.

1. **Receive.** Send ETH or ERC20 tokens straight to the contract's address. Nothing else happens yet; the funds sit in the contract's balance. Contracts accept plain ETH transfers, including gas-capped `send` and `transfer`.
2. **Distribute.** Anyone calls the contract's distribute function (`distribute`, `distributeETH`, `waterfallFunds`, `flash`, and so on). The contract applies its rules and moves the balance on. Splits can set a small fee paid to whoever distributes, so bots and third parties have a reason to do it; swappers give traders a discount instead. Waterfalls, vesting modules and pass-through wallets pay nothing, so someone involved usually has to call them.
3. **Withdraw.** Where funds are credited rather than sent (v1 `SplitMain`, the v2 Warehouse, a waterfall's pull balances), anyone can withdraw them to the account that owns them. In `SplitMain` and the Warehouse, one withdrawal collects everything an account earned from every split for that token.

Contracts can point at each other: a split can pay a waterfall that pays another split. Distribute the outer contract first, then the inner one, then withdraw (see [nested splits](../guides/splits.md#nested-splits)).

## Conventions

- **Native token address.** v2 splits and the Warehouse use `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE`. Every other contract (waterfall, swapper, oracle, pass-through wallet, vesting, liquid split) uses `0x0000000000000000000000000000000000000000`. v1 `SplitMain` has separate ETH and ERC20 functions.
- **Percentages.** `1e6` = 100%. A distributor fee of `10000` is 1%.
- **Owner or controller.** Many contracts have an owner (v1 calls it a controller) who can change them. When it is `address(0)`, the contract is immutable and nobody can change it.
- **Gas left behind.** Several contracts leave 1 wei (or 1 base unit) of each token behind on distribute and withdraw, to keep the storage slot warm. Expect balances of 1 after a distribution, or slightly more where shares were rounded down.
- **Unsupported tokens.** Fee-on-transfer, rebasing and non-transferable tokens don't work. Credited balances are fixed at deposit time, so some recipients won't be able to withdraw, or yield gets stranded.

## Versions: v1 and v2

Splits v1 is one `SplitMain` contract per chain. It holds every v1 split's logic and every recipient's balance. Each split address is a thin proxy that only holds incoming funds.

Splits v2 makes each split its own small wallet contract, created by a factory. Pull splits credit recipients in a shared `SplitsWarehouse`; push splits send to recipients directly.

| | v1 (`SplitMain`) | v2 |
|---|---|---|
| Where logic lives | `SplitMain`, called with the split address | On the split itself |
| Where earnings wait | `SplitMain` balances | Warehouse (pull) or the recipient's wallet (push) |
| Recipients | At least 2, sorted ascending, no duplicates, each > 0 | Any order, any count |
| Allocations | `uint32`, must sum to exactly `1e6` | `uint256`, sum to a `totalAllocation` you choose |
| Distributor fee | Up to 10% (`1e5`) | Up to 6.5535% (`uint16` max) |
| Tokens | `distributeETH` and `distributeERC20` | One `distribute` with the token address |
| Who can change it | Controller: update, transfer control (two-step), make immutable | Owner: update, pause, run arbitrary calls, sign (ERC-1271), transfer ownership |
| Recipients stored as | A hash; the list is only in the creating or updating call's calldata | A hash; the list is in the `SplitUpdated` / `SplitCreated` event |

The liquid split, diversifier and recoup templates create v1 splits.

### v2.0, v2.1, v2.2

There are three versions of the v2 push and pull factories. All three use the same `SplitsWarehouse`, and the split contracts have the same functions apart from what's listed here.

| | v2.0 | v2.1 | v2.2 |
|---|---|---|---|
| `SplitCreated` from `createSplit` | `(split, splitParams, owner, creator)` | same as v2.0 | `(…, uint256 nonce)` |
| `SplitCreated` from `createSplitDeterministic` | `(split, splitParams, owner, creator)` | `(…, bytes32 salt)` | same as v2.1 |
| `createSplitDeterministic` when the split already exists | Reverts | Returns the existing address, no event | same as v2.1 |
| Split emits `SplitUpdated` when created | No (read the factory's `SplitCreated`) | Yes | Yes |
| `updateBlockNumber()` on the split | Not present | Present | Present |
| Pull split `depositToWarehouse` | Not pausable | Pausable | Pausable |
| Pull split, first distribution of mainnet USDT | Reverts (owner must approve first) | Needs a very high gas limit (deposit first) | Works |
| `eip712Domain()` name, version | `splitWallet`, `2` | `splitWallet`, `2.1` | `PullSplit` or `PushSplit`, `2.2` |

The USDT problem: a pull split approves the Warehouse the first time it deposits a token. v2.2 checks the allowance first and is not affected; nor are push splits, or a token the split has deposited before. v2.0 and v2.1 instead try the deposit, and approve and retry only if it fails:

- **v2.1** breaks on tokens whose failed `transferFrom` uses up all the gas it is given, such as mainnet USDT (it fails with an `assert`). The failed deposit is two calls deep, so the split keeps only about 1/32 of its gas, and that has to pay for the approve, the retry and the rest of the distribution, including the transfer to every recipient. Measured first distributions of USDT on an Ethereum fork: about 4.3M gas with 2 recipients, 11M with 10, 20M with 20. Above about 16 recipients that is more than the 16,777,216 gas a transaction may use on Ethereum (EIP-7825). Calling the split's `depositToWarehouse` first costs about 2.7M gas whatever the number of recipients; after that, distributions cost normal gas.
- **v2.0** has the same problem, and also calls `approve` expecting a return value. Tokens whose `approve` returns nothing, such as USDT, then revert at any gas limit. Only an owner can fix it, by approving the Warehouse from the split with `execCalls`.

What to do in each case: [USDT in older pull splits](../guides/splits.md#usdt-in-older-pull-splits).

To tell which version a split is, call `eip712Domain()` on it, or `FACTORY()` and compare with the factory addresses in [deployments](../deployments/README.md).

### Which to use

For a new split, use the v2.2 `PullSplitFactory`. Use the v2.2 `PushSplitFactory` only when you have a few recipients you trust to accept every token (see [push vs pull](split-v2.md#push-vs-pull)). Existing v1 and earlier v2 splits keep working and don't need to be migrated.
