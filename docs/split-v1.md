# Split v1 (SplitMain)

The original split. One `SplitMain` contract per chain holds the logic for every v1 split and every recipient's earnings. Each split address is a minimal proxy that receives funds and hands them to `SplitMain` when distributed.

Source: [splits-contracts](https://github.com/0xSplits/splits-contracts/tree/main/contracts) ([audit](https://github.com/0xSplits/splits-contracts/blob/main/audit/0xSplits_A-1.pdf)). Addresses: [deployments](../deployments/README.md). For new splits, use [v2](split-v2.md).

## How it works

- A split is defined by three values: `accounts`, `percentAllocations` and `distributorFee`. `SplitMain` stores only their hash (`keccak256(abi.encodePacked(accounts, percentAllocations, distributorFee))`). Every distribute and update call passes them again and must match.
- **Where to find the recipients depends on the chain.** On most chains, `CreateSplit` and `UpdateSplit` log the full `accounts`, `percentAllocations`, `distributorFee` and `controller`, so the latest of those events for a split gives its current recipients. On Ethereum mainnet, SplitMain was deployed from an earlier version whose events only log the split address. So was Sepolia's second SplitMain (`SplitMainAlt` in `deployments/11155111.json`). There, find the latest transaction that set the hash (`createSplit`, `updateSplit`, `updateAndDistributeETH` or `updateAndDistributeERC20`) and decode its arguments. If another contract made that call (a Safe, liquid split, recoup or diversifier), the arguments are in an internal call: use a transaction trace, or decode the outer call. [guides/splits.md](../guides/splits.md#read-a-split) walks through both cases.
- **Distribute** moves the split's balance (in the proxy and any already held in `SplitMain`) into `SplitMain` and credits each account its share. Anyone can call it. ETH and ERC20 tokens use separate functions.
- **Withdraw** sends an account's credited balances from `SplitMain` to the account. Anyone can call it for any account; the funds always go to the account.
- **Mutable or immutable.** A split created with a `controller` is mutable: the controller can update it, hand control to someone else (two steps: `transferControl`, then the new controller calls `acceptControl`), or make it immutable. A split created with `controller = address(0)` is immutable, and its address is deterministic: `predictImmutableSplitAddress` returns it, and creating the same immutable split twice reverts.

### Validation rules

Every create, update, distribute and predict call checks:

- At least 2 accounts, and `accounts.length == percentAllocations.length`.
- `accounts` sorted ascending with no duplicates (compare as numbers, which is the same as comparing lowercase hex strings).
- Every `percentAllocations[i] > 0`, and the sum is exactly `1000000` (`PERCENTAGE_SCALE`, 100%).
- `distributorFee <= 100000` (10%), scaled by `1e6`.

The distributor fee comes off the top and is credited in `SplitMain` to `distributorAddress`, or to `msg.sender` if `distributorAddress` is `address(0)`. Each account then gets `amount * percentAllocation / 1e6`, rounded down.

### Notes

- Sending ETH directly to `SplitMain` (not to a split) can't be recovered.
- `withdraw` reverts if any requested balance is 0, including ETH when `withdrawETH` is nonzero. Check balances first and only ask for tokens with a balance above 1.
- `SplitMain` leaves 1 wei or 1 unit behind in balances it touches, to save gas. `getETHBalance` and `getERC20Balance` include that 1.
- There is no pause and no way for a controller to move funds out of a split other than by changing its recipients.

## Functions

| Function | Caller | Description |
|---|---|---|
| `createSplit(address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address controller) returns (address split)` | Anyone | Creates a split. `controller = address(0)` makes it immutable. |
| `predictImmutableSplitAddress(address[] accounts, uint32[] percentAllocations, uint32 distributorFee) view returns (address split)` | Anyone | Address of the immutable split with these values, whether or not it exists yet. |
| `updateSplit(address split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee)` | Controller | Replaces recipients and fee. |
| `transferControl(address split, address newController)` | Controller | Starts a control transfer. `newController` can't be `address(0)`. |
| `cancelControlTransfer(address split)` | Controller | Cancels a pending transfer. |
| `acceptControl(address split)` | Pending new controller | Completes the transfer. |
| `makeSplitImmutable(address split)` | Controller | Sets the controller to `address(0)` permanently. |
| `distributeETH(address split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address distributorAddress)` | Anyone | Distributes the split's ETH. |
| `distributeERC20(address split, address token, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address distributorAddress)` | Anyone | Distributes the split's balance of `token`. Leaves 1 unit in the proxy. |
| `updateAndDistributeETH(address split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address distributorAddress)` | Controller | Updates, then distributes ETH with the new values. |
| `updateAndDistributeERC20(address split, address token, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address distributorAddress)` | Controller | Updates, then distributes `token`. |
| `withdraw(address account, uint256 withdrawETH, address[] tokens)` | Anyone | Sends `account` its ETH balance (if `withdrawETH` is nonzero) and its balance of each token in `tokens`, each minus 1. |

View functions:

| Function | Returns |
|---|---|
| `getHash(address split)` | The split's stored hash. `0x0` means the address is not a v1 split. |
| `getController(address split)` | Controller, or `address(0)` if immutable |
| `getNewPotentialController(address split)` | Pending controller, if a transfer is in progress |
| `getETHBalance(address account)` | ETH credited to `account` in `SplitMain`. For a split address, also includes the ETH sitting in the split, which is what the next `distributeETH` will split. |
| `getERC20Balance(address account, address token)` | Same, for a token |
| `PERCENTAGE_SCALE()` | `1000000` |
| `walletImplementation()` | The `SplitWallet` implementation the proxies point to |

## Events

Emitted by `SplitMain`:

| Event | When |
|---|---|
| `CreateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee, address controller)` | `createSplit`. On Ethereum mainnet and Sepolia's `SplitMainAlt`: `CreateSplit(address indexed split)` only. |
| `UpdateSplit(address indexed split, address[] accounts, uint32[] percentAllocations, uint32 distributorFee)` | `updateSplit` and the `updateAndDistribute` functions. On Ethereum mainnet and Sepolia's `SplitMainAlt`: `UpdateSplit(address indexed split)` only. |
| `InitiateControlTransfer(address indexed split, address indexed newPotentialController)` | `transferControl` |
| `CancelControlTransfer(address indexed split)` | `cancelControlTransfer` |
| `ControlTransfer(address indexed split, address indexed previousController, address indexed newController)` | `acceptControl` and `makeSplitImmutable` (`newController = address(0)`) |
| `DistributeETH(address indexed split, uint256 amount, address indexed distributorAddress)` | ETH distribution. `amount` includes the distributor fee. |
| `DistributeERC20(address indexed split, address indexed token, uint256 amount, address indexed distributorAddress)` | Token distribution. `amount` includes the distributor fee. |
| `Withdrawal(address indexed account, uint256 ethAmount, address[] tokens, uint256[] tokenAmounts)` | `withdraw` |

Emitted by the split proxy: `ReceiveETH(address indexed split, uint256 amount)` when it receives ETH.

`distributorAddress` in the distribute events depends on the chain. On Ethereum mainnet and Polygon it is the value passed in, which may be `address(0)` (the fee then went to `msg.sender`). On other chains it is the address that was credited the fee.

## Errors

`Unauthorized(address sender)`, `InvalidSplit__TooFewAccounts(uint256)`, `InvalidSplit__AccountsAndAllocationsMismatch(uint256, uint256)`, `InvalidSplit__InvalidAllocationsSum(uint32)`, `InvalidSplit__AccountsOutOfOrder(uint256 index)`, `InvalidSplit__AllocationMustBePositive(uint256 index)`, `InvalidSplit__InvalidDistributorFee(uint32)`, `InvalidSplit__InvalidHash(bytes32)`, `InvalidNewController(address)`.
