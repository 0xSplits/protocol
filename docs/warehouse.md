# Warehouse

`SplitsWarehouse` holds the earnings of v2 pull splits (and any other deposits) until their owners withdraw them. It is an [ERC-6909](https://eips.ethereum.org/EIPS/eip-6909) multi-token contract, so a balance in the Warehouse is a transferable token. There is one Warehouse per chain, shared by v2.0, v2.1 and v2.2 splits. It has no owner and can't be upgraded.

Source: [SplitsWarehouse.sol](https://github.com/0xSplits/splits-contracts-monorepo/blob/main/packages/splits-v2/src/SplitsWarehouse.sol). Addresses: [deployments](../deployments/README.md).

## How it works

- **Token ids.** Each underlying token has an id equal to its address as a number: `uint256(uint160(token))`. The native token is `0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE` (id `NATIVE_TOKEN_ID`). `balanceOf(owner, id)` is how much of that token the owner can withdraw.
- **Deposits.** Anyone can deposit a token for any address. A pull split deposits its balance for itself, then moves it to recipients with `batchTransfer`.
- **Withdrawals.** Withdrawn tokens always go to the owner of the balance, whoever calls. The simple `withdraw(owner, token)` takes the full balance minus 1 and pays no incentive.
- **Withdraw config.** Each owner can set a `WithdrawConfig` for their own address:
  - `incentive` (`uint16`, scaled by `1e6`, max 6.5535%): a cut of each batch `withdraw`, paid to the `_withdrawer` address the caller names. This gives bots a reason to withdraw for you.
  - `paused`: stops third parties from withdrawing for you. The simple `withdraw` still works when `msg.sender` or `tx.origin` is the owner. The batch `withdraw` reverts for everyone while paused.
- **Transfers.** Balances move like tokens with `transfer`, `transferFrom`, `approve` and `setOperator`. A recipient can use a Warehouse balance without withdrawing it first.

### Notes

- Don't set a withdrawal incentive on a split's own address. Someone could loop deposits and withdrawals for the split to drain it through the incentive.
- The Warehouse assumes it receives exactly the amount transferred. Fee-on-transfer and rebasing tokens leave it short, and the last owners to withdraw can't.

## Functions

| Function | Caller | Description |
|---|---|---|
| `deposit(address _receiver, address _token, uint256 _amount) payable` | Anyone | Pulls `_amount` of `_token` from the caller (approve first) and credits `_receiver`. For the native token, send `_amount` as `msg.value`. |
| `batchDeposit(address[] _receivers, address _token, uint256[] _amounts) payable` | Anyone | Same, for several receivers. Native token: `msg.value` must equal the sum. |
| `withdraw(address _owner, address _token)` | Anyone, unless `_owner` has paused withdrawals (then only the owner) | Sends `_owner`'s whole balance of `_token` minus 1 to `_owner`. No incentive. Reverts if the balance is 0. |
| `withdraw(address _owner, address[] _tokens, uint256[] _amounts, address _withdrawer)` | Anyone, unless `_owner` has paused withdrawals | Withdraws the given amounts to `_owner`, paying `_owner`'s incentive on each to `_withdrawer`. Withdrawing balance minus 1 saves gas. |
| `setWithdrawConfig((uint16 incentive, bool paused) _config)` | Anyone, for themselves | Sets the caller's withdraw config. |
| `batchTransfer(address[] _receivers, address _token, uint256[] _amounts)` | Anyone, from their own balance | Moves the caller's balance of `_token` to several receivers. Pull splits use this to distribute. |
| `transfer(address _receiver, uint256 _id, uint256 _amount) returns (bool)` | Balance owner | ERC-6909 transfer. |
| `transferFrom(address _sender, address _receiver, uint256 _id, uint256 _amount) returns (bool)` | Owner, operator, or approved spender | ERC-6909 transfer from another account. |
| `approve(address _spender, uint256 _id, uint256 _amount) returns (bool)` | Balance owner | Sets an allowance for one token id. |
| `setOperator(address _operator, bool _approved) returns (bool)` | Balance owner | Gives or removes an operator's access to all ids. |
| `approveBySig(address _owner, address _spender, bool _operator, uint256 _id, uint256 _amount, uint256 _nonce, uint48 _deadline, bytes _signature) returns (bool)` | Anyone with the owner's signature | Approval or operator grant by EIP-712 signature. |
| `temporaryApproveAndCall(address _spender, bool _operator, uint256 _id, uint256 _amount, address _target, bytes _data) returns (bool)` | Balance owner | Grants access, calls `_target.onTemporaryApprove`, then restores the previous access. |
| `temporaryApproveAndCallBySig(address _owner, address _spender, bool _operator, uint256 _id, uint256 _amount, address _target, bytes _data, uint256 _nonce, uint48 _deadline, bytes _signature) returns (bool)` | Anyone with the owner's signature | The same, authorized by signature. |
| `invalidateNonce(uint256 _nonce)` | Anyone, for themselves | Cancels an unused signature nonce. |

View functions:

| Function | Returns |
|---|---|
| `balanceOf(address owner, uint256 id)` | Withdrawable balance |
| `withdrawConfig(address owner)` | `(uint16 incentive, bool paused)` |
| `allowance(address owner, address spender, uint256 id)`, `isOperator(address owner, address operator)` | ERC-6909 access |
| `name(uint256 id)`, `symbol(uint256 id)`, `decimals(uint256 id)` | `"Splits Wrapped " + name`, `"splits" + symbol`, the token's decimals |
| `isValidNonce(address from, uint256 nonce)`, `nonceBitMap(address, uint256)` | Signature nonce state |
| `NATIVE_TOKEN()`, `NATIVE_TOKEN_ID()`, `PERCENTAGE_SCALE()` (`1e6`), `DOMAIN_SEPARATOR()`, `eip712Domain()`, `supportsInterface(bytes4)` | Constants |

## Events

| Event | When |
|---|---|
| `Transfer(address caller, address indexed sender, address indexed receiver, uint256 indexed id, uint256 amount)` | Every balance change. Deposits have `sender = address(0)`; withdrawals have `receiver = address(0)`. |
| `Withdraw(address indexed owner, address indexed token, address indexed withdrawer, uint256 amount, uint256 reward)` | Every withdrawal. `amount` is what the owner received, after `reward`. |
| `WithdrawConfigUpdated(address indexed owner, (uint16,bool) config)` | `setWithdrawConfig` |
| `Approval(address indexed owner, address indexed spender, uint256 indexed id, uint256 amount)` | Approvals |
| `OperatorSet(address indexed owner, address indexed spender, bool approved)` | Operator changes |
| `NonceInvalidation(address indexed owner, uint256 indexed nonce)` | `invalidateNonce` |

To find everything an address has been credited, scan `Transfer` logs with `receiver` (topic2) set to that address, then read `balanceOf` for each token id seen.

## Errors

`InvalidAmount()` (native `msg.value` mismatch), `LengthMismatch()`, `WithdrawalPaused(address owner)`, plus signature errors `ExpiredSignature(uint48)`, `InvalidSigner()`, `InvalidPermitParams()`, `InvalidAck()`, `InvalidNonce()`.
