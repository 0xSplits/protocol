# Split v2

A split divides everything it receives among its recipients by fixed shares. In v2 each split is its own wallet contract, created by a push or pull factory. Earnings from pull splits wait in the [Warehouse](warehouse.md).

Source: [splits-v2](https://github.com/0xSplits/splits-contracts-monorepo/tree/main/packages/splits-v2) ([audit](https://github.com/0xSplits/splits-contracts-monorepo/blob/main/audits/splits-v2.md)). Addresses: [deployments](../deployments/README.md). Versions v2.0, v2.1 and v2.2 differ in a few places, listed in [the docs index](README.md#v20-v21-v22). This page describes v2.2.

## How it works

- Each split is a minimal proxy with its own address. ETH and tokens sent to it stay in its balance until someone calls `distribute`.
- The recipients are not stored in readable form. The split stores `splitHash = keccak256(abi.encode(split))`, and every `distribute` and `updateSplit` call must pass the full `Split` struct, which is checked against the hash. To get the current struct, read the latest `SplitUpdated` event from the split (v2.1 and later emit one at creation). For v2.0 splits that were never updated, read `splitParams` from the factory's `SplitCreated` event.
- Anyone can call `distribute`. The distributor fee (`distributionIncentive`) is taken off the top and paid to the `_distributor` address passed in the call. The rest is divided by allocation.
- The owner can change the recipients, pause distribution, transfer ownership, make arbitrary calls from the split's address, and sign messages as the split (ERC-1271). A split whose owner is `address(0)` is immutable; `transferOwnership(address(0))` makes an owned split immutable for good.
- Pausing only blocks third parties. When paused, `distribute` (and `depositToWarehouse` on pull splits) still work if `msg.sender` or `tx.origin` is the owner.

### The Split struct

```solidity
struct Split {
    address[] recipients;
    uint256[] allocations;       // one per recipient
    uint256 totalAllocation;     // must equal the sum of allocations
    uint16 distributionIncentive; // distributor fee, scaled by 1e6 (max 65535 = 6.5535%)
}
```

ABI tuple: `(address[],uint256[],uint256,uint16)`. Recipients need no ordering and allocations can be any scale: `[1, 3]` with `totalAllocation` `4` is 25% / 75%.

Each recipient gets `amount * allocation / totalAllocation` after the fee, rounded down. With a large `totalAllocation`, a recipient with a small share can round to zero on small distributions.

### Push vs pull

| | Pull split | Push split |
|---|---|---|
| On distribute | Moves the balance into the Warehouse and credits each recipient there | Sends each recipient's share straight to them |
| Recipient gets funds | By withdrawing from the [Warehouse](warehouse.md) | Immediately |
| Gas | Lower, especially with many recipients | Higher |
| A recipient that can't receive | No effect | ERC20: the whole distribution reverts. ETH: the share is deposited to the Warehouse instead |

Prefer pull splits. A push split's ERC20 distribution is all-or-nothing: if a transfer to any one recipient reverts (a blocklisted address, a non-transferable token), nobody is paid. ETH sends are gas-capped and fall back to a Warehouse deposit, but a recipient contract that re-enters `distribute` during its payout can still make the whole distribution revert. An owned split can recover by updating the recipients or moving the funds with `execCalls`. An immutable push split has no recovery.

A push split also distributes any Warehouse balance it holds: `distribute` first withdraws the split's own Warehouse balance to itself.

### Notes

- **Recipient count.** There's no hard cap, but a distribution must fit in one transaction. Keep splits under about 400 recipients.
- **Withdrawal incentives on pull splits.** Don't set a Warehouse withdrawal incentive for a split address (see [warehouse.md](warehouse.md#notes)). The distribution incentive is enough.
- **Deterministic creation.** `createSplitDeterministic` uses a salt you choose, so the address is known before creation and the same split can be created at the same address on other chains. A transaction using a known salt can be front-run, but the front-runner can only create the identical split (on v2.0 your own transaction then reverts; v2.1 and later return the existing split). `createSplit` derives the salt from an onchain nonce instead.

## Factory functions

`PullSplitFactory` and `PushSplitFactory` have the same interface.

| Function | Caller | Description |
|---|---|---|
| `createSplit(Split _splitParams, address _owner, address _creator) returns (address split)` | Anyone | Creates a split. The address is derived from the params, owner and a nonce, so the same params can be used again. `_creator` is only recorded in the event. |
| `createSplitDeterministic(Split _splitParams, address _owner, address _creator, bytes32 _salt) returns (address split)` | Anyone | Creates a split at an address derived from params, owner and salt. Returns the existing split if it's already deployed. |
| `predictDeterministicAddress(Split _splitParams, address _owner, bytes32 _salt) view returns (address)` | Anyone | Address `createSplitDeterministic` would use. |
| `predictDeterministicAddress(Split _splitParams, address _owner) view returns (address)` | Anyone | Address the next `createSplit` with these params and owner would use. |
| `isDeployed(Split _splitParams, address _owner, bytes32 _salt) view returns (address split, bool exists)` | Anyone | Predicted deterministic address and whether it has code. |
| `nonces(bytes32 hash) view returns (uint256)` | Anyone | Nonce for `keccak256(abi.encode(splitParams, owner))`, used by `createSplit`. |
| `SPLIT_WALLET_IMPLEMENTATION() view returns (address)` | Anyone | The split implementation the factory clones. |

Salt derivation, if you need to compute addresses yourself: `createSplitDeterministic` uses `keccak256(abi.encode(splitParams, owner) ++ salt)`; `createSplit` uses `keccak256(keccak256(abi.encode(splitParams, owner)) ++ abi.encode(nonce))`.

## Split functions

| Function | Caller | Description |
|---|---|---|
| `distribute(Split _split, address _token, address _distributor)` | Anyone (owner only when paused) | Distributes the split's whole balance of `_token`, in its own wallet and in the Warehouse, leaving 1 unit in each. Pays the fee to `_distributor`. |
| `distribute(Split _split, address _token, uint256 _distributeAmount, bool _performWarehouseTransfer, address _distributor)` | Anyone (owner only when paused) | Distributes exactly `_distributeAmount`. Pull: if `_performWarehouseTransfer`, first deposits the wallet balance (minus 1) to the Warehouse, then distributes from the Warehouse balance. Push: if `_performWarehouseTransfer`, first withdraws the Warehouse balance, then distributes from the wallet. Reverts if the amount isn't there. |
| `getSplitBalance(address _token) view returns (uint256 splitBalance, uint256 warehouseBalance)` | Anyone | The split's balance of `_token` in its own wallet and in the Warehouse. |
| `updateSplit(Split _split)` | Owner | Replaces the recipients, allocations and fee. |
| `setPaused(bool _paused)` | Owner | Pauses or unpauses distribution for third parties. |
| `transferOwnership(address _owner)` | Owner | Single-step; takes effect immediately. `address(0)` makes the split immutable. |
| `execCalls((address to, uint256 value, bytes data)[] _calls) payable returns (uint256 blockNumber, bytes[] returnData)` | Owner | Makes arbitrary calls from the split. Reverts if any call fails, or if a call to an address with no code has calldata. |
| `isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)` | Anyone | ERC-1271. Valid if the owner signed `replaySafeHash(hash)`. |
| `replaySafeHash(bytes32 hash) view returns (bytes32)` | Anyone | The EIP-712 wrapped hash the owner must sign for `isValidSignature`. |
| `depositToWarehouse(address _token, uint256 _amount)` | Pull only. Anyone (owner only when paused) | Deposits `_amount` of the split's wallet balance into the Warehouse under the split's own address, without distributing. |
| `withdrawFromWarehouse(address _token)` | Push only. Anyone | Withdraws the split's Warehouse balance (minus 1) to the split's wallet. |

View functions: `owner()`, `paused()`, `splitHash()`, `updateBlockNumber()` (block of the last create or update; v2.1+), `FACTORY()`, `SPLITS_WAREHOUSE()`, `NATIVE_TOKEN()`, `eip712Domain()`.

Use `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE` as `_token` for the native token.

## Events

Factory:

| Event | Emitted by | topic0 |
|---|---|---|
| `SplitCreated(address indexed split, Split splitParams, address owner, address creator, uint256 nonce)` | `createSplit` (v2.2) | `0xf36c74b44f70742fdc66fe7f34107c9e5025433a131e7797e9203203a3a74428` |
| `SplitCreated(address indexed split, Split splitParams, address owner, address creator, bytes32 salt)` | `createSplitDeterministic` (v2.1, v2.2) | `0xc4cec5a1846f5c98dc275670618bfecffec4da2e7cba63760ef46f38c75d236e` |
| `SplitCreated(address indexed split, Split splitParams, address owner, address creator)` | Both create functions in v2.0; `createSplit` in v2.1 | `0xb3ec24e9259e438f9917b49f27c0dd89a11b7626cb63e6fc977863c0b26a681b` |

The three events share a name, so filter by full signature (for example `cast logs` with the signature string, or the full topic0). In signatures, `Split` is `(address[],uint256[],uint256,uint16)`.

Split:

| Event | When |
|---|---|
| `SplitUpdated(Split _split)` | Creation (v2.1+) and every `updateSplit` |
| `SplitDistributed(address indexed token, address indexed distributor, uint256 amount)` | Every `distribute`. `amount` is the total distributed, including the distributor fee. |
| `OwnershipTransferred(address indexed oldOwner, address indexed newOwner)` | Creation and `transferOwnership` |
| `SetPaused(bool paused)` | `setPaused` |
| `ExecCalls((address,uint256,bytes)[] calls)` | `execCalls` |
| `ReceiveETH(uint256 amount)` | The split receives ETH with no calldata (emitted by the proxy) |

Pull split distributions also emit the Warehouse's `Transfer` events, one per recipient. See [warehouse.md](warehouse.md#events).

## Errors

`InvalidSplit()` (struct doesn't match `splitHash`), `InvalidSplit_TotalAllocationMismatch()`, `InvalidSplit_LengthMismatch()`, `Unauthorized()`, `Paused()`, `UnauthorizedInitializer()`, `InvalidCalldataForEOA((address,uint256,bytes))`.
