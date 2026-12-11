# Pass-through wallet

A pass-through wallet holds what it receives until someone calls `passThroughTokens`, which sends its whole balance of the listed tokens to one address. The owner can pause that, change the address, or make the wallet call any contract. In a [diversifier](../docs/diversifier.md), the pass-through wallet is the address that receives payments, and it forwards them to a split that pays swappers. See [docs/pass-through-wallet.md](../docs/pass-through-wallet.md) for how it works.

A pass-through wallet uses `0x0000000000000000000000000000000000000000` for native ETH, not the `0xEeee…` address that v2 splits use. If it has an owner, the owner has full control of it, including its funds.

```sh
export WALLET=0x...    # the pass-through wallet's address
```

## Read a pass-through wallet

```sh
cast call $WALLET "passThrough()(address)" --rpc-url $RPC_URL    # where funds go
cast call $WALLET "owner()(address)" --rpc-url $RPC_URL          # 0x0: nobody can change it
cast call $WALLET "paused()(bool)" --rpc-url $RPC_URL            # true: funds can't be passed through
```

Balances waiting to be passed through:

```sh
cast balance $WALLET --rpc-url $RPC_URL
cast call $TOKEN "balanceOf(address)(uint256)" $WALLET --rpc-url $RPC_URL
```

To find which ERC20s it holds, run [the `Transfer` scan](README.md#which-erc20s-does-an-address-hold) with `ADDR=$WALLET` and `CREATED_BY=PassThroughWalletFactory` (or `PassThroughWalletFactoryAlt`, if the deployments file lists one and the wallet came from it).

## Pass funds through

```sh
cast call $WALLET "passThroughTokens(address[])(uint256[])" "[0x0000000000000000000000000000000000000000,$TOKEN]" --from $ME --rpc-url $RPC_URL   # simulate; returns the amounts
cast send $WALLET "passThroughTokens(address[])" "[0x0000000000000000000000000000000000000000,$TOKEN]" --rpc-url $RPC_URL --account my-wallet
```

Anyone can call it. It sends the wallet's entire balance of each listed token to `passThrough()`. It reverts with `Paused()` (`0x9e87fac8`) while the wallet is paused.

If `passThrough()` is a split, the funds are now in that split: [distribute it](splits.md#distribute) next.

## Owner actions

These revert with `Unauthorized()` (`0x82b42900`) unless sent by the owner. Each `cast send` has its simulation on the line above.

```sh
cast call $WALLET "setPaused(bool)" true --from $ME --rpc-url $RPC_URL
cast send $WALLET "setPaused(bool)" true --rpc-url $RPC_URL --account my-wallet

cast call $WALLET "setPassThrough(address)" $NEW_PASS_THROUGH --from $ME --rpc-url $RPC_URL
cast send $WALLET "setPassThrough(address)" $NEW_PASS_THROUGH --rpc-url $RPC_URL --account my-wallet

cast call $WALLET "transferOwnership(address)" $NEW_OWNER --from $ME --rpc-url $RPC_URL
cast send $WALLET "transferOwnership(address)" $NEW_OWNER --rpc-url $RPC_URL --account my-wallet
```

Transferring ownership to `0x0` is permanent.

`execCalls` makes the wallet call any contract, and works while paused. Each call is `(to, value, data)`; `value` is ETH sent from the wallet's balance. This sends an ERC20 balance and an ETH balance to `$RECIPIENT`:

```sh
CALLS="[($TOKEN,0,$(cast calldata 'transfer(address,uint256)' $RECIPIENT $TOKEN_AMOUNT)),($RECIPIENT,$ETH_AMOUNT,0x)]"
cast call $WALLET "execCalls((address,uint256,bytes)[])" "$CALLS" --from $ME --rpc-url $RPC_URL    # simulate
cast send $WALLET "execCalls((address,uint256,bytes)[])" "$CALLS" --rpc-url $RPC_URL --account my-wallet
```

## Create a pass-through wallet

```sh
FACTORY=$(jq -r '.contracts.PassThroughWalletFactory.address' deployments/$(cast chain-id --rpc-url $RPC_URL).json)   # run from the repo root

# (owner, paused, passThrough)
cast call $FACTORY "createPassThroughWallet((address,bool,address))(address)" "($OWNER,false,$PASS_THROUGH)" --from $ME --rpc-url $RPC_URL
cast send $FACTORY "createPassThroughWallet((address,bool,address))" "($OWNER,false,$PASS_THROUGH)" --rpc-url $RPC_URL --account my-wallet
```

An owner of `0x0` makes the wallet permanent: it can't be paused, unpaused, redirected, or emptied any way except to `passThrough`. Created paused with no owner, it stays paused for good.

Get the new wallet's address from the factory's `CreatePassThroughWallet` event: see [Get a new contract's address from the receipt](README.md#get-a-new-contracts-address-from-the-receipt).
