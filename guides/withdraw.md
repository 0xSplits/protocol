# Withdraw

When a pull split (v2) or any v1 split is distributed, each recipient's share is credited to them rather than sent: in the v2 `SplitsWarehouse`, or in v1 `SplitMain`. This guide finds those balances and withdraws them. Push splits (v2) send shares straight to recipients, so there is usually nothing to withdraw from them.

A split's balance isn't yours until it has been distributed. If a split you receive from still holds funds, [distribute it](splits.md#distribute) first.

Run these from the repo root, in bash or zsh, with `jq` installed.

```sh
DEPLOYMENTS=deployments/$(cast chain-id --rpc-url $RPC_URL).json
WAREHOUSE=$(jq -r '.contracts.SplitsWarehouse.address' $DEPLOYMENTS)
SPLIT_MAIN=$(jq -r '.contracts.SplitMain.address' $DEPLOYMENTS)
NATIVE=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE    # the native token in the Warehouse, on every chain (never 0x0)
```

Anyone can withdraw for any account, and the funds always go to that account, never to the caller. You can withdraw for someone else, or have a bot or another wallet pay the gas for you.

## Check your balances

### v2: the Warehouse

```sh
cast call $WAREHOUSE "balanceOf(address,uint256)(uint256)" $ME $(cast to-dec $TOKEN) --rpc-url $RPC_URL
cast call $WAREHOUSE "balanceOf(address,uint256)(uint256)" $ME $(cast to-dec $NATIVE) --rpc-url $RPC_URL    # ETH, or the chain's native token
```

The Warehouse is an ERC-6909 multi-token contract. Each token's id is its address as a number (`uint256(uint160(token))`), which `cast to-dec` computes.

### v1: SplitMain

```sh
cast call $SPLIT_MAIN "getETHBalance(address)(uint256)" $ME --rpc-url $RPC_URL
cast call $SPLIT_MAIN "getERC20Balance(address,address)(uint256)" $ME $TOKEN --rpc-url $RPC_URL
```

In both, a balance of `1` means nothing to withdraw: withdrawals leave 1 unit behind to save gas on the next credit.

## Which tokens?

### v2

Every credit in the Warehouse emits a `Transfer` event with you as the indexed `receiver`, so you can list every token you've ever been credited:

```sh
FROM=$(jq -r '.contracts.SplitsWarehouse.deployBlock' $DEPLOYMENTS)
cast logs --json --address $WAREHOUSE --from-block $FROM \
  "Transfer(address caller, address indexed sender, address indexed receiver, uint256 indexed id, uint256 amount)" "" "" $ME \
  --rpc-url $RPC_URL | jq -r '[.[].topics[3]] | unique | .[]' |
while read -r ID; do
  TOKEN=$(cast parse-bytes32-address $ID)
  echo "$TOKEN $(cast call $WAREHOUSE "balanceOf(address,uint256)(uint256)" $ME $(cast to-dec $ID) --rpc-url $RPC_URL)"
done
```

Chunk the block range if your provider limits `eth_getLogs` (see [find-your-contracts.md](find-your-contracts.md)).

`cast logs` matches the values after the signature to the event's parameters in order, indexed or not, and `""` means any value. Here the two `""` stand for `caller` and `sender`, so `$ME` filters on `receiver`. Leaving one out filters on the wrong field and returns the wrong logs without an error.

### v1

`SplitMain` has no event that names a recipient when it credits them, so there's no single scan for your balances. Build the list of tokens from the splits you receive from (see [find-your-contracts.md](find-your-contracts.md)), then check each balance.

Tokens a split has distributed:

```sh
FROM=$(jq -r '.contracts.SplitMain.deployBlock' $DEPLOYMENTS)
cast logs --json --address $SPLIT_MAIN --from-block $FROM \
  "DistributeERC20(address indexed split, address indexed token, uint256 amount, address indexed distributorAddress)" $SPLIT \
  --rpc-url $RPC_URL | jq -r '.[].topics[2]' | sort -u |
while read -r T; do
  TOKEN=$(cast parse-bytes32-address $T)
  echo "$TOKEN $(cast call $SPLIT_MAIN "getERC20Balance(address,address)(uint256)" $ME $TOKEN --rpc-url $RPC_URL)"
done
```

Run it for each split you receive from. ETH needs no token list, since `getETHBalance` covers it; its distributions are logged as `DistributeETH(address indexed split, uint256 amount, address indexed distributorAddress)`. Two more sources:

- **Distributor fees you earned.** Use the same scan with `"" "" "" $ME` in place of `$SPLIT` (split, token and amount left open) to find every distribution where you were the distributor. For ETH fees, scan `DistributeETH` with `"" "" $ME`.
- **Tokens you've withdrawn before.** `Withdrawal(address indexed account, uint256 ethAmount, address[] tokens, uint256[] tokenAmounts)` events with your address list them. Splits that paid you a token once usually pay it again.

If you know which tokens a split usually receives, checking those directly is faster. Get each token's address from the user or the token issuer's official docs, and confirm it with `cast call $TOKEN "symbol()(string)"` and `cast call $TOKEN "decimals()(uint8)"`.

## Withdraw

Withdraw only tokens with a balance above 1. A balance of 0 makes the whole call revert (`arithmetic underflow or overflow`).

### v2

One token at a time, the whole balance minus 1:

```sh
cast call $WAREHOUSE "withdraw(address,address)" $ME $TOKEN --from $ME --rpc-url $RPC_URL    # simulate
cast send $WAREHOUSE "withdraw(address,address)" $ME $TOKEN --rpc-url $RPC_URL --account my-wallet
```

Several tokens in one transaction, with amounts you choose (use the balance minus 1):

```sh
cast call $WAREHOUSE "withdraw(address,address[],uint256[],address)" $ME "[$TOKEN_A,$TOKEN_B]" "[$AMOUNT_A,$AMOUNT_B]" $ME \
  --from $ME --rpc-url $RPC_URL    # simulate
cast send $WAREHOUSE "withdraw(address,address[],uint256[],address)" $ME "[$TOKEN_A,$TOKEN_B]" "[$AMOUNT_A,$AMOUNT_B]" $ME \
  --rpc-url $RPC_URL --account my-wallet
```

The last argument is the withdrawer, who receives your withdrawal incentive if you've set one (below). Pass your own address when you withdraw for yourself.

**Withdraw config.** Each account can set an incentive and a pause on its own Warehouse balances:

```sh
cast call $WAREHOUSE "withdrawConfig(address)(uint16,bool)" $ME --rpc-url $RPC_URL                   # incentive, paused
cast call $WAREHOUSE "setWithdrawConfig((uint16,bool))" "(0,true)" --from $ME --rpc-url $RPC_URL      # simulate
cast send $WAREHOUSE "setWithdrawConfig((uint16,bool))" "(0,true)" --rpc-url $RPC_URL --account my-wallet
```

- **Incentive** (scaled by `1e6`, max `65535` = 6.5535%) is paid out of your withdrawal to the withdrawer named in a batch `withdraw`, so bots have a reason to withdraw for you. The single-token `withdraw` never pays it. Don't set one on a split's address (see [docs/warehouse.md](../docs/warehouse.md)).
- **Paused** stops others withdrawing for you: the single-token `withdraw` then works only when you send it, and the batch `withdraw` reverts for everyone, you included, with `WithdrawalPaused`.

Warehouse balances are also transferable tokens: you can `transfer` them to another address instead of withdrawing. See [docs/warehouse.md](../docs/warehouse.md).

### v1

```sh
cast call $SPLIT_MAIN "withdraw(address,uint256,address[])" $ME 1 "[$TOKEN_A,$TOKEN_B]" --from $ME --rpc-url $RPC_URL    # simulate
cast send $SPLIT_MAIN "withdraw(address,uint256,address[])" $ME 1 "[$TOKEN_A,$TOKEN_B]" --rpc-url $RPC_URL --account my-wallet
```

The second argument withdraws ETH when it's nonzero; pass `0` to skip ETH. The list is the ERC20s to withdraw; `"[]"` for none. Each is withdrawn in full, minus 1.

### If the account can't receive ETH

Both contracts send the native token with a plain call. If the account is a contract that rejects ETH, the withdrawal reverts (`ETH_TRANSFER_FAILED` in v1). Withdraw its tokens without ETH: in v1 pass `0` as the second argument; in v2 leave the native token out. The ETH stays credited to the account.

### If the account is a split

A split's credited balance is distributed, not withdrawn: see [nested splits](splits.md#nested-splits).
