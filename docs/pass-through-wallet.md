# Pass-through wallet

A wallet that forwards everything it holds to one address. The owner can change that address, pause forwarding, or use the wallet like a smart wallet. It's the top layer of a [diversifier](diversifier.md), and is useful anywhere you want a fixed receiving address whose destination can change later.

Source: [splits-pass-through-wallet](https://github.com/0xSplits/splits-pass-through-wallet/tree/main/src). Addresses: [deployments](../deployments/README.md) (`PassThroughWalletFactory`).

## How it works

- Funds sent to the wallet wait in its balance.
- `passThroughTokens(tokens)` sends the wallet's whole balance of each listed token to `passThrough()`. Anyone can call it. Use `address(0)` for ETH.
- When paused, `passThroughTokens` reverts for everyone, including the owner.
- The owner can change `passThrough`, pause, transfer ownership, and make arbitrary calls from the wallet with `execCalls`. `owner = address(0)` makes it immutable.
- There is no distributor fee.

## Factory functions

| Function | Caller | Description |
|---|---|---|
| `createPassThroughWallet((address owner, bool paused, address passThrough) params_) returns (address passThroughWallet)` | Anyone | Creates a wallet. |
| `passThroughWalletImpl() view returns (address)` | Anyone | The implementation the factory clones. |

## Wallet functions

| Function | Caller | Description |
|---|---|---|
| `passThroughTokens(address[] tokens_) returns (uint256[] amounts)` | Anyone, when not paused | Sends the full balance of each token to `passThrough()`. Returns the amounts sent. |
| `setPassThrough(address passThrough_)` | Owner | Changes the destination. |
| `setPaused(bool paused_)` | Owner | |
| `transferOwnership(address owner_)` | Owner | Single-step. |
| `execCalls((address to, uint256 value, bytes data)[] calls_) payable returns (uint256 blockNumber, bytes[] returnData)` | Owner | Arbitrary calls from the wallet. |

View functions: `passThrough()`, `owner()`, `paused()`, `passThroughWalletFactory()`.

## Events

| Event | Emitted by | When |
|---|---|---|
| `CreatePassThroughWallet(address indexed passThroughWallet, (address owner, bool paused, address passThrough) params)` | Factory | Creation |
| `PassThrough(address indexed passThrough, address[] tokens, uint256[] amounts)` | Wallet | `passThroughTokens` |
| `SetPassThrough(address passThrough)` | Wallet | `setPassThrough` |
| `SetPaused(bool paused)`, `OwnershipTransferred(address indexed oldOwner, address indexed newOwner)`, `ExecCalls((address,uint256,bytes)[] calls)` | Wallet | Owner actions |
| `ReceiveETH(uint256 amount)` | Wallet | Receiving ETH |

## Errors

`Unauthorized()`, `Paused()`.
