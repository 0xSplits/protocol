# Guides

Step-by-step recipes for using the Splits contracts directly, with [Foundry's `cast`](https://getfoundry.sh) and your own RPC endpoint. They are written so an AI agent can follow them, but every command works by hand too.

| I want to | Guide |
|---|---|
| Find the splits (and other contracts) I receive from | [find-your-contracts.md](find-your-contracts.md), or the [indexer snapshot](snapshot.md) |
| See a split's recipients and balances | [splits.md#read-a-split](splits.md#read-a-split) |
| Distribute a split's balance | [splits.md#distribute](splits.md#distribute) |
| Withdraw what I've earned | [withdraw.md](withdraw.md) |
| Create or update a split | [splits.md#create-a-split](splits.md#create-a-split) |
| Use a waterfall, swapper, vesting module or pass-through wallet | [waterfall.md](waterfall.md), [swapper.md](swapper.md), [vesting.md](vesting.md), [pass-through-wallet.md](pass-through-wallet.md) |

## Setup

1. **Install Foundry** for `cast`: `curl -L https://foundry.paradigm.xyz | bash`, then run `foundryup` in a new terminal.
2. **Get an RPC URL** for each chain you use. Any provider works (Alchemy, Infura, QuickNode, or a public endpoint). Finding contracts means scanning event logs, and providers cap how many blocks one `eth_getLogs` request can cover, so pick a plan with a large range limit (see [time and RPC cost](find-your-contracts.md#time-and-rpc-cost) for what Alchemy's plans allow).
3. **Set the variables the guides use:**

   ```sh
   export RPC_URL=https://...        # RPC endpoint for the chain you're working on
   export ME=0x...                   # your address: a recipient, owner, or the account that will send transactions
   ```

4. **Look up contract addresses** for your chain in [`../deployments`](../deployments). Each `<chainId>.json` lists every Splits contract on that chain with the block it was deployed at. `cast chain-id --rpc-url $RPC_URL` tells you which file to open.

## Signing transactions

Reading state needs only an RPC URL. Sending a transaction (distribute, withdraw, create) needs a signer. Use an encrypted keystore or a hardware wallet. Do not paste a raw private key into a terminal, a script, or a chat with an agent.

```sh
cast wallet import my-wallet --interactive    # once: stores the key encrypted under ~/.foundry/keystores
cast send ... --account my-wallet             # prompts for the keystore password
cast send ... --ledger                        # or sign with a Ledger
```

If the account is a multisig such as a Safe, `cast send` can't sign for it. Use the same calldata in the multisig's own interface: `cast calldata "<signature>" <args>` prints it.

## Before every transaction

1. **Simulate it from the real sender.** Run the same call with `cast call --from <sender>` first, where the sender is the address that will sign: often `$ME`, or the Safe. It executes against current chain state without sending anything, and reverts with the same error the real transaction would.
2. **Preview what it moves.** A successful simulation often prints only `0x`. Add `--trace` to the same `cast call` to see every internal call and event, including each token transfer and amount (`| grep emit` keeps just the events). Event names decode only if cast can look up their signatures; otherwise read the raw topics.

   For a full dry run, or a route of several transactions where each depends on the last, send them in order to a local fork and check balances and receipts afterwards. Nothing leaves your machine:

   ```sh
   anvil --fork-url $RPC_URL --fork-block-number $(cast block-number --rpc-url $RPC_URL) > /dev/null 2>&1 & ANVIL=$!
   until cast chain-id --rpc-url http://localhost:8545 > /dev/null 2>&1; do sleep 1; done
   cast rpc anvil_impersonateAccount $ME --rpc-url http://localhost:8545
   cast send <same arguments> --from $ME --unlocked --rpc-url http://localhost:8545
   kill $ANVIL
   ```

   If `$ME` has no ETH for gas, `cast rpc anvil_setBalance $ME 0xDE0B6B3A7640000 --rpc-url http://localhost:8545` gives it 1 ETH on the fork.

   Pinning the block with `--fork-block-number` keeps the fork consistent. The fork reads state from your RPC as it goes, so use one that serves archive data; free public endpoints often stop partway. Errors such as `block not found`, `missing trie node`, a timeout or an HTTP error come from the RPC or the fork, not the contract: they say nothing about whether the transaction would succeed.
3. **Check the chain.** Contract addresses are the same on many chains, so a transaction meant for one chain will often succeed on another. Confirm `cast chain-id --rpc-url $RPC_URL` before sending.
4. **Check every address.** Take contract addresses from [`../deployments`](../deployments) or from the user, and check there is code with `cast code`. For a token, get the address from the user or the token issuer's official docs, then confirm it with `cast call $TOKEN "symbol()(string)"` and `cast call $TOKEN "decimals()(uint8)"`.
5. **Check token amounts are in base units.** `cast` takes raw integers: 1 USDC is `1000000` (6 decimals), 1 ETH is `1000000000000000000`. Use the token's `decimals()`; `cast to-unit` and `cast parse-units` convert.
6. **Check the result.** After sending, confirm `cast receipt $TX status --rpc-url $RPC_URL` prints `1 (success)`, and read the balances you expected to change. Do this before the next transaction in a route.

## Conventions used in these guides

- **Native token.** Contracts write ETH (or the chain's native token) differently; see [docs/README.md](../docs/README.md#conventions). Each guide says which one it uses.
- **Contract versions.** Splits v1 is a single `SplitMain` contract per chain. Splits v2 has a `SplitsWarehouse` plus push and pull split factories in three versions (v2.0, v2.1, v2.2). See [`../docs`](../docs) for how they differ.

## Common recipes

Run these from the repo root, in bash or zsh, with `jq` installed.

### Which ERC20s does an address hold?

Nothing onchain lists them. Scan `Transfer` events to the address, starting from the deploy block of the contract that created it:

```sh
ADDR=0x...                       # the contract to check
CREATED_BY=SwapperFactory        # its factory's key in deployments/<chainId>.json; SplitMain for a v1 split
FROM=$(jq -r --arg k "$CREATED_BY" '.contracts[$k].deployBlock' deployments/$(cast chain-id --rpc-url $RPC_URL).json)
TO=$(cast block-number --rpc-url $RPC_URL)

cast logs --json --from-block $FROM --to-block $TO "Transfer(address indexed from, address indexed to, uint256 value)" "" $ADDR \
  --rpc-url $RPC_URL | jq -r '.[].address' | sort -u
```

If your provider limits `eth_getLogs` ranges, use the [`getlogs` function](find-your-contracts.md#scan-logs-in-chunks) instead: `LOGS=$(getlogs $FROM $TO "Transfer(address indexed from, address indexed to, uint256 value)" "" $ADDR) && echo "$LOGS" | jq -r .address | sort -u`. If `getlogs` fails, the list is unchecked, not empty. Expect spam tokens in the list; check the balances you care about with `balanceOf`.

### Get a new contract's address from the receipt

The factories for waterfalls, swappers and pass-through wallets emit a creation event whose first indexed topic is the new address:

```sh
TX=0x...         # the transactionHash that cast send printed
FACTORY=0x...    # the factory you called
cast receipt $TX --json --rpc-url $RPC_URL \
  | jq -r --arg f "$FACTORY" '.logs[] | select((.address|ascii_downcase) == ($f|ascii_downcase)) | .topics[1]' \
  | cast parse-bytes32-address
```
