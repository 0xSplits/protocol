# Swapper

A swapper turns the tokens it receives into one output token for a beneficiary. It doesn't trade on its own: a third party (a trader or bot) takes the swapper's tokens and pays the beneficiary the output token at the oracle price, adjusted by the swapper's offer factor. The trader keeps any profit from selling the tokens elsewhere.

Source: [splits-swapper](https://github.com/0xSplits/splits-swapper/tree/main/src). Addresses: [deployments](../deployments/README.md) (`SwapperFactory`). Prices come from an [oracle](oracle.md).

## How it works

- Each swapper has a `beneficiary`, a `tokenToBeneficiary` (the output token, `address(0)` for ETH), an `oracle`, a default scaled offer factor, optional per-pair offer factors, an `owner` and a `paused` flag.
- Funds sent to the swapper wait in its balance until someone calls `flash`.
- **`flash`.** The caller lists which tokens it wants (`base`) and how much (`baseAmount`). The quote token of every pair must be `tokenToBeneficiary`. The swapper:
  1. asks the oracle what each amount is worth in `tokenToBeneficiary`, and scales it by the offer factor;
  2. sends the base tokens to the caller;
  3. calls `swapperFlashCallback(tokenToBeneficiary, amountToBeneficiary, data)` on the caller;
  4. collects `amountToBeneficiary` from the caller and sends it to the beneficiary, together with any `tokenToBeneficiary` the swapper already held.

  In the callback the caller must pay: for ETH, call `payback()` with at least `amountToBeneficiary` as value; for an ERC20, approve the swapper for `amountToBeneficiary`.
- **The caller must be a contract.** `flash` calls back into `msg.sender`, so an EOA can't call it directly. The repo deploys two helper contracts that do: `UniV3Swap` (sells through Uniswap v3) and `UniversalSwap` (runs a list of arbitrary calls you supply, then pays). Both have `initFlash(swapper, params)`.
- **Offer factor.** Scaled by `1e6`. `1000000` means the beneficiary gets the full oracle value. `990000` means the beneficiary gets 99% and the trader keeps a 1% discount as their incentive. A pair-specific factor overrides the default; `0` means "use the default".
- **Flushing the output token.** Any `tokenToBeneficiary` the swapper holds goes to the beneficiary on the next `flash`, even a `flash` that trades nothing.
- **Unsupported tokens.** If the oracle can't price a token, nobody can `flash` it. Only the owner can move it out, with `execCalls`. A swapper with no owner can't recover tokens its oracle doesn't support.
- **Owner.** The owner can change the beneficiary, output token, oracle and offer factors, pause `flash`, transfer ownership, and make arbitrary calls from the swapper. `owner = address(0)` makes it immutable. Pausing blocks `flash` for everyone, including the owner.

## Structs

```solidity
struct QuotePair   { address base; address quote; }
struct QuoteParams { QuotePair quotePair; uint128 baseAmount; bytes data; }
struct SetPairScaledOfferFactorParams { QuotePair quotePair; uint32 scaledOfferFactor; }
struct OracleParams { address oracle; CreateOracleParams createOracleParams; }
struct CreateOracleParams { address factory; bytes data; }

struct CreateSwapperParams {
    address owner;
    bool paused;
    address beneficiary;
    address tokenToBeneficiary;
    OracleParams oracleParams;   // existing oracle, or a factory + data to create one
    uint32 defaultScaledOfferFactor;
    SetPairScaledOfferFactorParams[] pairScaledOfferFactors;
}
```

`QuoteParams.data` is passed to the oracle; Splits oracles ignore it. Offer factors are stored per sorted pair, so `(A, B)` and `(B, A)` share one factor.

## Factory functions

| Function | Caller | Description |
|---|---|---|
| `createSwapper(CreateSwapperParams params_) returns (address swapper)` | Anyone | Creates a swapper. If `oracleParams.oracle` is `address(0)`, first creates an oracle by calling `createOracleParams.factory.createOracle(createOracleParams.data)`. |
| `swapperImpl() view returns (address)` | Anyone | The implementation the factory clones. |

## Swapper functions

| Function | Caller | Description |
|---|---|---|
| `flash(QuoteParams[] quoteParams_, bytes callbackData_) returns (uint256)` | Any contract implementing the callback, when not paused | Trades as described above. Returns the total sent to the beneficiary. |
| `payback() payable` | Anyone | Records ETH paid back during `flash`. Only call it from a `flash` callback: ETH sent at any other time stays in the swapper and the sender can't get it back. |
| `setBeneficiary(address beneficiary_)` | Owner | |
| `setTokenToBeneficiary(address tokenToBeneficiary_)` | Owner | |
| `setOracle(address oracle_)` | Owner | |
| `setDefaultScaledOfferFactor(uint32 defaultScaledOfferFactor_)` | Owner | |
| `setPairScaledOfferFactors(SetPairScaledOfferFactorParams[] params_)` | Owner | Sets per-pair factors; `0` clears one. |
| `setPaused(bool paused_)` | Owner | |
| `transferOwnership(address owner_)` | Owner | Single-step. |
| `execCalls((address to, uint256 value, bytes data)[] calls_) payable returns (uint256 blockNumber, bytes[] returnData)` | Owner | Arbitrary calls from the swapper. |

View functions: `beneficiary()`, `tokenToBeneficiary()`, `oracle()`, `defaultScaledOfferFactor()`, `getPairScaledOfferFactors(QuotePair[] quotePairs_) returns (uint32[])`, `owner()`, `paused()`, `swapperFactory()`.

The callback a `flash` caller must implement:

```solidity
function swapperFlashCallback(address tokenToBeneficiary, uint256 amountToBeneficiary, bytes calldata data) external;
```

## Events

| Event | Emitted by | When |
|---|---|---|
| `CreateSwapper(address indexed swapper, (address owner, bool paused, address beneficiary, address tokenToBeneficiary, address oracle, uint32 defaultScaledOfferFactor, ((address,address),uint32)[] pairScaledOfferFactors) params)` | Factory | Creation. `params.oracle` is the resolved oracle address. |
| `Flash(address indexed beneficiary, address indexed trader, QuoteParams[] quoteParams, address tokenToBeneficiary, uint256[] amountsToBeneficiary, uint256 excessToBeneficiary)` | Swapper | Each `flash` |
| `Payback(address indexed payer, uint256 amount)` | Swapper | `payback` |
| `SetBeneficiary(address)`, `SetTokenToBeneficiary(address)`, `SetOracle(address)`, `SetDefaultScaledOfferFactor(uint32)`, `SetPairScaledOfferFactors(((address,address),uint32)[])` | Swapper | Owner changes |
| `SetPaused(bool paused)`, `OwnershipTransferred(address indexed oldOwner, address indexed newOwner)`, `ExecCalls((address,uint256,bytes)[] calls)` | Swapper | Owner actions |
| `ReceiveETH(uint256 amount)` | Swapper | Receiving ETH |

## Errors

`Invalid_AmountsToBeneficiary()`, `Invalid_QuoteToken()` (a pair's quote isn't `tokenToBeneficiary`), `InsufficientFunds_InContract()`, `InsufficientFunds_FromTrader()`, `Unauthorized()`, `Paused()`.
