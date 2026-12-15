# Withdraw

When a pull split (v2) or any v1 split is distributed, each recipient's share is credited to them rather than sent: in the v2 `SplitsWarehouse`, or in v1 `SplitMain`. This guide finds those balances and withdraws them. Push splits (v2) send shares straight to recipients, so there is usually nothing to withdraw from them: only native-token shares a recipient couldn't receive, which are credited in the Warehouse.

A split's balance isn't yours until it has been distributed. If a split you receive from still holds funds, [distribute it](splits.md#distribute) first.

Run these from the repo root, in bash or zsh, with `jq` installed.

```sh
ACCOUNT=$ME    # the credited account; set it to another address to withdraw for someone else
DEPLOYMENTS=deployments/$(cast chain-id --rpc-url $RPC_URL).json
WAREHOUSE=$(jq -r '.contracts.SplitsWarehouse.address' $DEPLOYMENTS)
SPLIT_MAIN=$(jq -r '.contracts.SplitMain.address' $DEPLOYMENTS)
NATIVE=0xEeeeeEeeeEeEeeEeEeEeeEEEeeeeEeeeeeeeEEeE    # the native token in the Warehouse, on every chain (never 0x0)
[ -f "$DEPLOYMENTS" ] || echo "No $DEPLOYMENTS: run this from the repo root, or the chain isn't supported"
[ "${WAREHOUSE:-null}" = null ] && echo "No SplitsWarehouse on this chain: no v2 balances to withdraw"
[ "${SPLIT_MAIN:-null}" = null ] && echo "No SplitMain on this chain: no v1 balances to withdraw"
```

If the first line prints, stop and fix that first. If one of the others prints, skip that version's steps on this chain.

## Three addresses

Start from the account that holds the credit, not from whoever will send the transaction.

- **The account** (`$ACCOUNT`) owns the balance. Withdrawn funds always go to it, never to the sender.
- **The sender** (`$ME` in `--from $ME`) signs and pays the gas. Anyone can be the sender, unless the account has paused withdrawals in the Warehouse (below). Simulate from the address that will really send.
- **The withdrawer** exists only in the v2 batch `withdraw`. It receives the account's withdrawal incentive, if the account set one.

## Check your balances

### v2: the Warehouse

```sh
cast call $WAREHOUSE "balanceOf(address,uint256)(uint256)" $ACCOUNT $(cast to-dec $TOKEN) --rpc-url $RPC_URL
cast call $WAREHOUSE "balanceOf(address,uint256)(uint256)" $ACCOUNT $(cast to-dec $NATIVE) --rpc-url $RPC_URL    # ETH, or the chain's native token
```

The Warehouse is an ERC-6909 multi-token contract. Each token's id is its address as a number (`uint256(uint160(token))`), which `cast to-dec` computes.

### v1: SplitMain

```sh
cast call $SPLIT_MAIN "getETHBalance(address)(uint256)" $ACCOUNT --rpc-url $RPC_URL
cast call $SPLIT_MAIN "getERC20Balance(address,address)(uint256)" $ACCOUNT $TOKEN --rpc-url $RPC_URL
```

In both, a balance of `1` means nothing to withdraw: withdrawals leave 1 unit behind to save gas on the next credit.

## Which tokens?

Each recipe below prints a `TOKEN BALANCE` line per token, and an `UNCHECKED` line for anything it couldn't read: a log scan, a balance, or a scan that found nothing at all (some RPCs answer `[]` for a range they can't serve). Any `UNCHECKED` line means the list isn't complete. Report it, and rerun or try another RPC. Never tell the user there's nothing to withdraw while anything is unchecked.

### v2

Every credit in the Warehouse emits a `Transfer` event with the account as the indexed `receiver`, so you can list every token it has ever been credited:

```sh
FROM=$(jq -r '.contracts.SplitsWarehouse.deployBlock' $DEPLOYMENTS)
if ! LOGS=$(cast logs --json --address $WAREHOUSE --from-block $FROM \
    "Transfer(address caller, address indexed sender, address indexed receiver, uint256 indexed id, uint256 amount)" "" "" $ACCOUNT \
    --rpc-url $RPC_URL); then
  echo "UNCHECKED: the Warehouse Transfer logs couldn't be read"
elif [ "$(echo "$LOGS" | jq length)" = 0 ]; then
  echo "UNCHECKED: no credits found, but an RPC can answer [] for a range it can't serve; confirm on another RPC before saying there's nothing to withdraw"
else
  echo "$LOGS" | jq -r '[.[].topics[3]] | unique | .[]' |
  while read -r ID; do
    TOKEN=$(cast parse-bytes32-address $ID)
    if OUT=$(cast call $WAREHOUSE "balanceOf(address,uint256)(uint256)" $ACCOUNT $(cast to-dec $ID) --rpc-url $RPC_URL); then
      echo "$TOKEN ${OUT%% *}"
    else
      echo "UNCHECKED $TOKEN: balance read failed"
    fi
  done
fi
```

If your provider limits `eth_getLogs` ranges, read the logs with the [`getlogs` function](find-your-contracts.md#scan-logs-in-chunks) instead, as the [fallback below](#every-token-splitmain-has-distributed) does. It prints one log per line rather than a JSON array, so three things change: `LOGS=$(getlogs $FROM $(cast block-number --rpc-url $RPC_URL) --address $WAREHOUSE "Transfer(...)" "" "" $ACCOUNT)` in place of `cast logs`, `[ -z "$LOGS" ]` as the empty test, and `jq -rs '[.[].topics[3]] | unique | .[]'` (with `-s`) to list the ids.

`cast logs` matches the values after the signature to the event's parameters in order, indexed or not, and `""` means any value. Here the two `""` stand for `caller` and `sender`, so `$ACCOUNT` filters on `receiver`. Leaving one out filters on the wrong field and returns the wrong logs without an error.

### v1

`SplitMain` has no event that names a recipient when it credits them, so there's no single scan for an account's balances. Try these in order, cheapest first:

1. **ETH.** `getETHBalance` covers it; no token list needed.
2. **Tokens the user names.** Get each address from the user or the token issuer's official docs, and [check it](README.md#before-every-transaction).
3. **Tokens distributed by the splits the account receives from today** (below).
4. **Every token `SplitMain` has ever distributed**, if a credit could be missing from the first three: [scan every distribution](#every-token-splitmain-has-distributed).

Tokens a split has distributed:

```sh
FROM=$(jq -r '.contracts.SplitMain.deployBlock' $DEPLOYMENTS)
if ! LOGS=$(cast logs --json --address $SPLIT_MAIN --from-block $FROM \
    "DistributeERC20(address indexed split, address indexed token, uint256 amount, address indexed distributorAddress)" $SPLIT \
    --rpc-url $RPC_URL); then
  echo "UNCHECKED: the DistributeERC20 logs of $SPLIT couldn't be read"
elif [ "$(echo "$LOGS" | jq length)" = 0 ]; then
  echo "UNCHECKED: no credits found, but an RPC can answer [] for a range it can't serve; confirm on another RPC before saying there's nothing to withdraw"
else
  echo "$LOGS" | jq -r '.[].topics[2]' | sort -u |
  while read -r T; do
    TOKEN=$(cast parse-bytes32-address $T)
    if OUT=$(cast call $SPLIT_MAIN "getERC20Balance(address,address)(uint256)" $ACCOUNT $TOKEN --rpc-url $RPC_URL); then
      echo "$TOKEN ${OUT%% *}"
    else
      echo "UNCHECKED $TOKEN: balance read failed"
    fi
  done
fi
```

Run it for each split the account receives from (see [find-your-contracts.md](find-your-contracts.md)). Two more sources:

- **Distributor fees.** Use the same scan with `"" "" "" $ACCOUNT` in place of `$SPLIT` (split, token and amount left open) to find every distribution where the account was the distributor.
- **Tokens withdrawn before.** `Withdrawal(address indexed account, uint256 ethAmount, address[] tokens, uint256[] tokenAmounts)` events for the account list them. Splits that paid a token once usually pay it again.

#### Every token SplitMain has distributed

The steps above miss a token that was credited by a split the account has since been removed from, if no current split pays that token. This fallback finds it without rebuilding any history: list every token in any `DistributeERC20` log on this chain's `SplitMain`, then read the account's balance of each. It needs the [`getlogs` function](find-your-contracts.md#scan-logs-in-chunks).

```sh
FROM=$(jq -r '.contracts.SplitMain.deployBlock' $DEPLOYMENTS)
TO=$(cast block-number --rpc-url $RPC_URL)
if ! LOGS=$(getlogs $FROM $TO --address $SPLIT_MAIN \
    "DistributeERC20(address indexed split, address indexed token, uint256 amount, address indexed distributorAddress)"); then
  echo "UNCHECKED: some DistributeERC20 logs couldn't be read (see above), so the token list is incomplete"
elif [ -z "$LOGS" ]; then
  echo "UNCHECKED: no credits found, but an RPC can answer [] for a range it can't serve; confirm on another RPC before saying there's nothing to withdraw"
else
  echo "$LOGS" | jq -r '.topics[2]' | sort -u |
  while read -r T; do
    [ -n "$T" ] || continue
    TOKEN=$(cast parse-bytes32-address $T)
    if OUT=$(cast call $SPLIT_MAIN "getERC20Balance(address,address)(uint256)" $ACCOUNT $TOKEN --rpc-url $RPC_URL); then
      BAL=${OUT%% *}
      case $BAL in 0|1) ;; *) echo "$TOKEN $BAL" ;; esac
    else
      echo "UNCHECKED $TOKEN: balance read failed"
    fi
  done
fi
```

It prints only tokens with something to withdraw, plus any `UNCHECKED` lines. It is slower than the other steps, so try those first. On Ethereum mainnet it reads about 14,000 logs (10 MB of JSON) and checks about 340 tokens, one `eth_call` each: under 3 minutes on Alchemy with `STEP=2000000`. On smaller chains it takes seconds. Expect spam tokens in the output; [check each token](README.md#before-every-transaction) before withdrawing it.

## Withdraw

By default, leave out:

- **Balances of 0 or 1.** A balance of 0 makes the whole call revert (`arithmetic underflow or overflow`), and 1 is the unit left behind for gas.
- **Dust.** Amounts worth less than the gas to withdraw them, and tokens you can't identify. Mention them to the user instead.

Then simulate each token on its own from the real sender, and leave out any that fails. One failing token makes a batch revert, so withdraw the rest and report the failures with their revert reasons. For example, some retired tokens revert on every transfer.

### v2

Read the account's withdraw config first:

```sh
read -r INCENTIVE PAUSED <<< "$(cast call $WAREHOUSE "withdrawConfig(address)(uint16,bool)" $ACCOUNT --rpc-url $RPC_URL | xargs)"
echo "incentive=$INCENTIVE paused=$PAUSED"
```

- **Paused** means the account has stopped others withdrawing for it. Only the account itself can withdraw, one token at a time with the single-token `withdraw`, and the batch `withdraw` reverts for everyone with `WithdrawalPaused` (`0xc7f7362e`). If the sender isn't the account, stop and tell the user. Don't work around the pause.
- **Incentive** (scaled by `1e6`, max `65535` = 6.5535%) is paid out of each batch withdrawal to the withdrawer. When the sender is the account, name the account as withdrawer, so nothing is lost. When withdrawing for someone else, the user chooses the withdrawer; show the amount it receives in the preview. The single-token `withdraw` never pays an incentive.

Check each token, then build the batch from those that pass. `TOKENS` is the list from [Which tokens?](#which-tokens), with `$NATIVE` for the native token:

```sh
TOKENS=(0x... 0x... $NATIVE)
OK_TOKENS=(); OK_AMOUNTS=()
for TOKEN in "${TOKENS[@]}"; do
  BAL=$(cast call $WAREHOUSE "balanceOf(address,uint256)(uint256)" $ACCOUNT $(cast to-dec $TOKEN) --rpc-url $RPC_URL | cut -d' ' -f1)
  if [ "$BAL" = 0 ] || [ "$BAL" = 1 ]; then continue; fi
  if ERR=$(cast call $WAREHOUSE "withdraw(address,address)" $ACCOUNT $TOKEN --from $ME --rpc-url $RPC_URL 2>&1); then
    OK_TOKENS+=($TOKEN); OK_AMOUNTS+=($(echo "$BAL - 1" | bc)); echo "ok   $TOKEN $BAL"
  else
    echo "FAIL $TOKEN $BAL: $(echo "$ERR" | tail -1)"
  fi
done
TOKEN_LIST="[$(IFS=,; echo "${OK_TOKENS[*]}")]"; AMOUNT_LIST="[$(IFS=,; echo "${OK_AMOUNTS[*]}")]"
[ ${#OK_TOKENS[@]} = 0 ] && echo "nothing to withdraw"
```

If it prints `nothing to withdraw`, stop there. Otherwise simulate the batch, then send it:

```sh
WITHDRAWER=$ACCOUNT
cast call $WAREHOUSE "withdraw(address,address[],uint256[],address)" $ACCOUNT "$TOKEN_LIST" "$AMOUNT_LIST" $WITHDRAWER --from $ME --rpc-url $RPC_URL    # simulate
cast send $WAREHOUSE "withdraw(address,address[],uint256[],address)" $ACCOUNT "$TOKEN_LIST" "$AMOUNT_LIST" $WITHDRAWER --rpc-url $RPC_URL --account my-wallet
```

If the account is paused and the account is the sender, skip the batch and send one single-token `withdraw` per token in `OK_TOKENS`:

```sh
cast send $WAREHOUSE "withdraw(address,address)" $ACCOUNT $TOKEN --rpc-url $RPC_URL --account my-wallet
```

**Changing the config.** The account sets its own:

```sh
cast call $WAREHOUSE "setWithdrawConfig((uint16,bool))" "(0,true)" --from $ME --rpc-url $RPC_URL      # simulate
cast send $WAREHOUSE "setWithdrawConfig((uint16,bool))" "(0,true)" --rpc-url $RPC_URL --account my-wallet
```

The incentive gives bots a reason to withdraw for the account. Don't set one on a split's address (see [docs/warehouse.md](../docs/warehouse.md)).

Warehouse balances are also transferable tokens: you can `transfer` them to another address instead of withdrawing. See [docs/warehouse.md](../docs/warehouse.md).

### v1

`withdraw(account, withdrawETH, tokens)` withdraws all of the ETH when `withdrawETH` is nonzero, and each listed ERC20 in full, minus 1. With `withdrawETH` set to `1` and no ETH credited, the whole call reverts, so set it from the ETH balance:

```sh
TOKENS=(0x... 0x...)

WITHDRAW_ETH=0
ETH_BAL=$(cast call $SPLIT_MAIN "getETHBalance(address)(uint256)" $ACCOUNT --rpc-url $RPC_URL | cut -d' ' -f1)
if [ "$ETH_BAL" != 0 ] && [ "$ETH_BAL" != 1 ]; then
  if ERR=$(cast call $SPLIT_MAIN "withdraw(address,uint256,address[])" $ACCOUNT 1 "[]" --from $ME --rpc-url $RPC_URL 2>&1); then
    WITHDRAW_ETH=1; echo "ok   ETH $ETH_BAL"
  else
    echo "FAIL ETH $ETH_BAL: $(echo "$ERR" | tail -1)"
  fi
fi

OK_TOKENS=()
for TOKEN in "${TOKENS[@]}"; do
  BAL=$(cast call $SPLIT_MAIN "getERC20Balance(address,address)(uint256)" $ACCOUNT $TOKEN --rpc-url $RPC_URL | cut -d' ' -f1)
  if [ "$BAL" = 0 ] || [ "$BAL" = 1 ]; then continue; fi
  if ERR=$(cast call $SPLIT_MAIN "withdraw(address,uint256,address[])" $ACCOUNT 0 "[$TOKEN]" --from $ME --rpc-url $RPC_URL 2>&1); then
    OK_TOKENS+=($TOKEN); echo "ok   $TOKEN $BAL"
  else
    echo "FAIL $TOKEN $BAL: $(echo "$ERR" | tail -1)"
  fi
done
TOKEN_LIST="[$(IFS=,; echo "${OK_TOKENS[*]}")]"
[ $WITHDRAW_ETH = 0 ] && [ ${#OK_TOKENS[@]} = 0 ] && echo "nothing to withdraw"
```

If it prints `nothing to withdraw`, stop there. Otherwise simulate, then send:

```sh
cast call $SPLIT_MAIN "withdraw(address,uint256,address[])" $ACCOUNT $WITHDRAW_ETH "$TOKEN_LIST" --from $ME --rpc-url $RPC_URL    # simulate
cast send $SPLIT_MAIN "withdraw(address,uint256,address[])" $ACCOUNT $WITHDRAW_ETH "$TOKEN_LIST" --rpc-url $RPC_URL --account my-wallet
```

v1 has no pause and no incentive: anyone can withdraw for any account.

### If the account can't receive ETH

Both contracts send the native token with a plain call. If the account is a contract that rejects ETH, the ETH check above fails (`ETH_TRANSFER_FAILED` in v1). Withdraw its tokens without ETH: in v1 pass `0` as the second argument; in v2 leave the native token out. The ETH stays credited to the account.

### If the account is a split

Withdraw only a credit in the other version's ledger: a v1 split's in the Warehouse, or a v2 split's in `SplitMain`. Use the steps above with `ACCOUNT` set to the split, then [distribute](splits.md#distribute) the split. `SplitMain` has no pause, and a v1 split can't pause its Warehouse withdrawals, so anyone can withdraw it; distributing follows the usual checks. A credit in the split's own ledger stays put: its distribute includes it. See [the other ledger](splits.md#the-other-ledger).
