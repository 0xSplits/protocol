# Agent guide

You are helping someone use the Splits protocol contracts. Splits no longer runs an app or API for them: there is no Explorer, no hosted subgraph, and no GraphQL endpoint. Everything you do reads from and writes to the chain through an RPC endpoint, mostly with Foundry's `cast`.

## What to ask the user for

1. **Their address**, or the contract address they care about.
2. **Which chain or chains.** If they don't know, ask which network they used. Their address alone doesn't tell you.
3. **An RPC URL for each chain.** If they don't have one, point them to [Setup](guides/README.md#setup): finding contracts scans event logs from the contracts' deployment blocks, which needs a plan with a large `eth_getLogs` block range. Reading or acting on a contract they already know works on any plan.
4. **How they sign**, but only if a transaction is needed: a Foundry keystore (`--account`), a hardware wallet (`--ledger`), or a multisig, where you give them calldata to submit in its own interface. If they have no wallet, or want you to hold funds and act for them, suggest [Splits Treasury](README.md#an-easier-option-splits-treasury). Prefer a workspace the user approves in the browser. If they ask you to create one yourself, or can't approve, use an email address they gave you as the recovery signer: Splits doesn't verify it, and whoever signs in with that email becomes an owner. A Treasury account is a new address, so it can't act as the owner or controller of the user's existing contracts.

Never ask for a private key or seed phrase, and don't accept one if offered. Point the user to [signing transactions](guides/README.md#signing-transactions) instead.

## Where to look

| Task | Read |
|---|---|
| Setup, conventions, signing | [guides/README.md](guides/README.md) |
| Find the contracts an address receives from or controls | Run `node scripts/find-contracts.mjs --address $ME` from the repo root, with `RPC_URL` exported (Node.js 18+, no install). [guides/find-your-contracts.md](guides/find-your-contracts.md) explains the output and how to check it by hand. |
| Look an address up without scanning (data as of the snapshot's block, any chain the old indexer covered, including shut-down chains) | [guides/snapshot.md](guides/snapshot.md) |
| Read, distribute, create or update a split | [guides/splits.md](guides/splits.md) |
| Withdraw earnings | [guides/withdraw.md](guides/withdraw.md) |
| Waterfall, swapper, vesting, pass-through wallet | [guides/waterfall.md](guides/waterfall.md), [guides/swapper.md](guides/swapper.md), [guides/vesting.md](guides/vesting.md), [guides/pass-through-wallet.md](guides/pass-through-wallet.md) |
| Contract addresses and deployment blocks, per chain | `deployments/<chainId>.json`, summarized in [deployments/README.md](deployments/README.md) |
| How a contract works, every function and event | [docs/](docs/README.md) |

Contract source is linked from [README.md](README.md#contracts). When the docs and the source disagree, the source is right.

## Runbooks

Every payout and withdrawal goes through the same steps, one transaction at a time:

1. **Read live state** from the chain: what the contract is, its configuration, its balances. A snapshot or an earlier answer is only a starting point.
2. **Prepare** the chain, the target contract, the calldata, and the amount you expect each address to receive.
3. **Simulate from the actual sender** with `cast call --from <sender>`. For a route of several transactions, run them in order on an [anvil fork](guides/README.md#before-every-transaction).
4. **Get the user's approval** for that exact transaction (see [Rules for transactions](#rules-for-transactions)).
5. **Send** it from the user's wallet or Safe. Signing stays with the user: for a Safe or other multisig, hand over the calldata.
6. **Verify** the receipt's status and events, and read the balances again. Then move to the next step of the route.

### Pay out a contract

Start from the chain, the contract and the token. First work out what the contract is: [splits.md](guides/splits.md#which-version-is-it) for a split, or the `type` from `scripts/find-contracts.mjs`. If you can't tell, stop and report it as unknown. Then:

- **Split, v1 or v2:** rebuild the recipients and check them against the onchain hash, then distribute ([splits.md](guides/splits.md#distribute)). A v1 or pull split leaves credits to [withdraw](guides/withdraw.md).
- **Liquid split:** list every current holder and check they add up to the full supply, then call the liquid split's `distributeFunds`, not `SplitMain` on its underlying split, whose recipients are the holders at the last distribution ([splits.md](guides/splits.md#liquid-split)). Holders then withdraw from `SplitMain`.
- **Pass-through wallet, or diversifier:** pass the tokens through ([pass-through-wallet.md](guides/pass-through-wallet.md#pass-funds-through)), then distribute the split it forwards to. In a diversifier that is a v1 split, so each swapper's share is credited in `SplitMain`: [withdraw it](guides/withdraw.md) to the swapper (anyone can), then [forward or trade](guides/swapper.md#if-nothing-is-being-swapped) through the swapper.
- **Waterfall, or recoup:** run `waterfallFunds` ([waterfall.md](guides/waterfall.md#pay-out)). If anyone has used the pull flow, recipients have balances held in the waterfall: [check and withdraw them](guides/waterfall.md#if-a-recipient-cant-receive-pull-flow). Then distribute the splits it paid; a recoup's tranches are v1 splits.
- **Vesting:** release the streams that have something vested ([vesting.md](guides/vesting.md#release-vested-funds)). Starting a new stream for waiting funds is a separate action: do it only if the user asks.
- **Swapper:** see [swapper.md](guides/swapper.md#if-nothing-is-being-swapped). Forwarding, trading and owner recovery have different requirements.

On a route through several contracts, check after each hop whether the next contract received the tokens or only a credit. A push split, waterfall push, pass-through wallet or vesting release sends tokens: pay out the next contract. A v1 split, a pull split or a waterfall's pull flow leaves a credit. A v1 split inside a v1 split, or a v2 split inside a v2 pull split, picks its credit up when you distribute it. Any other credit has to be withdrawn to the next contract first ([nested splits](guides/splits.md#nested-splits)).

### Withdraw

Follow [withdraw.md](guides/withdraw.md):

1. Start from the credited account, not the sender ([three addresses](guides/withdraw.md#three-addresses)).
2. Find its tokens, cheapest source first ([which tokens](guides/withdraw.md#which-tokens)).
3. Respect the account's Warehouse pause and incentive, and simulate each token on its own so one failure doesn't sink the batch ([withdraw](guides/withdraw.md#withdraw)).

## Rules for transactions

Follow [Before every transaction](guides/README.md#before-every-transaction) in the guides: simulate first, check the chain, use base units. On top of that:

1. **If a simulation reverts, stop and work out why.** Don't retry with different arguments until something passes.
2. **Show the user exactly what will be sent before they sign:** chain, contract, function, arguments, and what moves to whom, in human units. Get an explicit yes for each transaction.
3. **Don't use addresses from memory.** Splits contract addresses come from `deployments/`. Other addresses, such as tokens or recipients, come from the user or an official source. Check that a contract address has code (`cast code`), and that a token's `symbol()` and `decimals()` are what you expect, before using it.

## Good habits

- **Report what you found and how.** Say which chain, which block range, and any range you could not scan, so the user knows if a result might be incomplete.
- **Distributing is permissionless.** Anyone can trigger it, and the funds go to the recipients, apart from any distributor fee the split sets, which goes to whoever distributes. The user doesn't need to be a recipient to distribute, but they pay the gas. [withdraw.md](guides/withdraw.md) covers who can withdraw for whom.
