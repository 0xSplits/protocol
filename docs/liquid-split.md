# Liquid split

A liquid split is a v1 split whose recipients are the holders of an ERC-1155 token. 1,000 tokens are minted at creation, each worth 0.1% of future distributions. Holders can sell or transfer their share by transferring tokens.

Source: [splits-liquid](https://github.com/0xSplits/splits-liquid/tree/master/src). Addresses: [deployments](../deployments/README.md) (`LiquidSplitFactory`). Builds on [split-v1.md](split-v1.md).

## How it works

- The liquid split address is the ERC-1155 contract. It receives funds.
- At creation it also creates a mutable v1 split in `SplitMain` (`payoutSplit()`), with itself as controller.
- `distributeFunds(token, accounts, distributorAddress)` moves the liquid split's whole balance of `token` into `payoutSplit`, then calls `SplitMain.updateAndDistributeETH` or `updateAndDistributeERC20` to set the recipients to the current holders and distribute in one step. Anyone can call it.
- Earnings end up in `SplitMain`. Holders withdraw there, as with any v1 split.
- Shares are set at distribution time, not when funds arrive. Buying tokens entitles you to funds distributed after you hold them; a seller can distribute just before transferring.
- `distributorFee()` is fixed at creation (max 10%). Distributing a liquid split costs more gas than a plain split, so it usually needs a higher fee to attract distributors.
- The `owner` has no control over funds or holders. It exists so marketplaces can show a collection owner.
- Use `address(0)` for ETH.

### The accounts list

`accounts` must be **every current holder** of token id `0`, **sorted ascending**, with no duplicates and no zero-balance addresses. `SplitMain` rejects anything else, because the allocations must sum to exactly 100%. [splits.md](../guides/splits.md#liquid-split) builds it and checks it. Distribute through the liquid split only: its `payoutSplit` holds the holders from the last distribution.

Because `SplitMain` needs at least 2 recipients, a liquid split can't distribute while a single address holds all 1,000 tokens.

Liquid splits created by the factory are the clones described here. Some projects deployed their own contracts from the [template](https://github.com/0xSplits/splits-liquid-template); those can have different functions.

## Factory functions

| Function | Caller | Description |
|---|---|---|
| `createLiquidSplitClone(address[] accounts, uint32[] initAllocations, uint32 _distributorFee, address owner) returns (address ls)` | Anyone | Creates a liquid split and mints `initAllocations[i]` tokens to `accounts[i]`. `initAllocations` must sum to 1000. `_distributorFee` is scaled by `1e6`, max `1e5`. |
| `ls1155CloneImpl() view returns (address)` | Anyone | The implementation the factory clones. |
| `MAX_DISTRIBUTOR_FEE() view returns (uint256)` | Anyone | `100000` (10%) |

## Liquid split functions

| Function | Caller | Description |
|---|---|---|
| `distributeFunds(address token, address[] accounts, address distributorAddress)` | Anyone | Distributes the full balance of `token` to current holders through `payoutSplit`. |
| `scaledPercentBalanceOf(address account) view returns (uint32)` | Anyone | `account`'s share scaled by `1e6` (`balanceOf(account, 0) * 1000`). |
| `payoutSplit() view returns (address)` | Anyone | The v1 split funds pass through |
| `distributorFee() view returns (uint32)` | Anyone | |
| `splitMain() view returns (address)`, `TOTAL_SUPPLY()` (1000), `PERCENTAGE_SCALE()` (`1e6`), `mintedOnTimestamp()`, `owner()`, `name()`, `uri(uint256)` | Anyone | |
| `transferOwnership(address newOwner)` | Owner | |

Standard ERC-1155 functions (`balanceOf`, `balanceOfBatch`, `safeTransferFrom`, `safeBatchTransferFrom`, `setApprovalForAll`, `isApprovedForAll`) work as usual. The only token id is `0`.

## Events

| Event | Emitted by | When |
|---|---|---|
| `CreateLS1155Clone(address indexed ls)` | Factory | Creation |
| `TransferSingle(address indexed operator, address indexed from, address indexed to, uint256 id, uint256 amount)` | Liquid split | Mints and transfers |
| `TransferBatch(address indexed operator, address indexed from, address indexed to, uint256[] ids, uint256[] amounts)` | Liquid split | Batch transfers |
| `ApprovalForAll(address indexed owner, address indexed operator, bool approved)` | Liquid split | Approvals |
| `OwnershipTransferred(address indexed user, address indexed newOwner)` | Liquid split | Creation and `transferOwnership` |
| `ReceiveETH(uint256 amount)` | Liquid split | Receiving ETH |

Distributions emit `SplitMain`'s `UpdateSplit` and `DistributeETH` / `DistributeERC20` for `payoutSplit`.

## Errors

Factory: `InvalidLiquidSplit__InvalidDistributorFee(uint32)`. Creation: `InvalidLiquidSplit__AccountsAndAllocationsMismatch(uint256, uint256)`, `InvalidLiquidSplit__InvalidAllocationsSum(uint32)`. Distribution reverts with `SplitMain`'s validation errors if `accounts` is wrong (see [split-v1.md](split-v1.md#errors)).
