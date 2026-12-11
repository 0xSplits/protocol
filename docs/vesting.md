# Vesting

A vesting module releases funds to one beneficiary linearly over a fixed period. Each deposit becomes its own stream, so funds that arrive at different times vest on their own schedules.

Source: [splits-vesting](https://github.com/0xSplits/splits-vesting/tree/master/src). Addresses: [deployments](../deployments/README.md) (`VestingModuleFactory`).

## How it works

- A module has a `beneficiary` and a `vestingPeriod` in seconds. Both are fixed at creation. There is no owner.
- Funds sent to the module don't vest until someone calls `createVestingStreams(tokens)`. For each token, that call takes the balance not already in a stream and starts a new stream for it, vesting from that moment. Anyone can call it.
- A stream vests linearly: after half the period, half is vested. After the full period, all of it is.
- `releaseFromVesting(ids)` sends the vested, unreleased part of each stream to the beneficiary. Anyone can call it.
- Streams can't be cancelled and funds can't be taken back, so vesting to an address you can't change is the same as paying it all now on a delay. Point the module at a mutable split if you might need to change who gets paid.
- There is one module per `(beneficiary, vestingPeriod)` pair; creating a second one with the same values reverts. Use `predictVestingModuleAddress` to find it.
- Use `address(0)` for ETH.

## Factory functions

| Function | Caller | Description |
|---|---|---|
| `createVestingModule(address beneficiary, uint256 vestingPeriod) returns (address vm)` | Anyone | Creates a module. `beneficiary` can't be `address(0)`; `vestingPeriod` can't be 0. |
| `predictVestingModuleAddress(address beneficiary, uint256 vestingPeriod) view returns (address predictedAddress, bool exists)` | Anyone | The module's address and whether it exists. Returns `(address(0), false)` for invalid inputs. |
| `implementation() view returns (address)` | Anyone | The implementation the factory clones. |

## Module functions

| Function | Caller | Description |
|---|---|---|
| `createVestingStreams(address[] tokens) payable returns (uint256[] ids)` | Anyone | Starts a stream for each token's unstreamed balance. Creates a stream even if that balance is 0. Stream ids count up from 0. |
| `releaseFromVesting(uint256[] ids) payable returns (uint256[] releasedFunds)` | Anyone | Sends each stream's vested, unreleased amount to the beneficiary. |

View functions:

| Function | Returns |
|---|---|
| `beneficiary()`, `vestingPeriod()` | Fixed settings |
| `numVestingStreams()` | Number of streams; ids are `0` to `numVestingStreams() - 1` |
| `vestingStream(uint256 id)` | `(address token, uint256 vestingStart, uint256 total, uint256 released)` |
| `vested(uint256 id)` | Amount vested so far, including released |
| `vestedAndUnreleased(uint256 id)` | What `releaseFromVesting` would send now |
| `vesting(address token)` | Total ever put into streams for `token` |
| `released(address token)` | Total ever released for `token` |

The token balance not yet in a stream is the module's balance minus `vesting(token) - released(token)`.

## Events

| Event | Emitted by | When |
|---|---|---|
| `CreateVestingModule(address indexed vestingModule, address indexed beneficiary, uint256 vestingPeriod)` | Factory | Creation |
| `CreateVestingStream(uint256 indexed id, address indexed token, uint256 amount)` | Module | Each new stream |
| `ReleaseFromVestingStream(uint256 indexed id, uint256 amount)` | Module | Each stream released from |
| `ReceiveETH(uint256 amount)` | Module | Receiving ETH |

## Errors

Factory: `InvalidBeneficiary()`, `InvalidVestingPeriod()`, `CreateFail()` (the module already exists). Module: `InvalidVestingStreamId(uint256 id)`.
