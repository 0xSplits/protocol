# Agent guide

You are helping someone use the Splits protocol contracts. Splits no longer runs the protocol Explorer or a data API for them: there is no hosted subgraph and no GraphQL endpoint. Everything you do reads from and writes to the chain through an RPC endpoint, mostly with Foundry's `cast`.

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
| Find the contracts an address receives from or controls | Look in the snapshot first: `node scripts/find-contracts.mjs --snapshot --address $ME` from the repo root (Node.js 18+, no install, no RPC) lists candidates on every chain the old indexer covered, as of a fixed block per chain. Then run the live scan (the same command without `--snapshot`, with `RPC_URL` exported) on every chain the user might have used, including chains with no rows in the snapshot, to verify the candidates and catch new contracts. If the scan says `"complete": false`, tell the user which contracts weren't checked. [guides/find-your-contracts.md](guides/find-your-contracts.md) explains both outputs and how to check them by hand. |
| What the indexer snapshot holds, and its limits | [guides/snapshot.md](guides/snapshot.md). It isn't exhaustive: it misses contracts the indexer never tracked, and `manifest.json` lists known gaps. Blast and Holesky are snapshot-only: they have shut down, so the live scan can't check them. |
| Read, distribute, create or update a split | [guides/splits.md](guides/splits.md) |
| Withdraw earnings | [guides/withdraw.md](guides/withdraw.md) |
| Waterfall, swapper, vesting, pass-through wallet | [guides/waterfall.md](guides/waterfall.md), [guides/swapper.md](guides/swapper.md), [guides/vesting.md](guides/vesting.md), [guides/pass-through-wallet.md](guides/pass-through-wallet.md) |
| Contract addresses and deployment blocks, per chain | `deployments/<chainId>.json`, summarized in [deployments/README.md](deployments/README.md) |
| How a contract works, every function and event | [docs/](docs/README.md) |

Contract source is linked from [README.md](README.md#contracts). When the docs and the source disagree, the source is right.

## Runbooks

A payout or withdrawal is one or more transactions. For each one: read the live state from the chain (a snapshot or an earlier answer is only a starting point), prepare the target, calldata and the amount you expect each address to receive, then follow [Before every transaction](guides/README.md#before-every-transaction) and the [rules for transactions](#rules-for-transactions) below.

### Pay out a contract

Start from the chain, the contract and the token. First work out what the contract is: [splits.md](guides/splits.md#which-version-is-it) for a split, or run `scripts/find-contracts.mjs --address <the contract>` and read `contractType`, `payoutSplitOf` and the rows with `"match": "contract"` ([its own rows](guides/find-your-contracts.md#a-contracts-own-rows)). A null `contractType` means unknown, not a wallet, and the scan can't spot the payout split of a liquid split made outside the factory, so run the [payout-split check](guides/splits.md#which-version-is-it) before distributing any v1 split. If you can't tell, stop and report it as unknown. Then:

- **Split, v1 or v2:** rebuild the recipients and check them against the onchain hash, then distribute ([splits.md](guides/splits.md#distribute)). A v1 or pull split leaves credits to [withdraw](guides/withdraw.md). Before saying a split holds nothing, check the other version's ledger too: `SplitMain` for a v2 split, the Warehouse for a v1 split ([the other ledger](guides/splits.md#the-other-ledger)).
- **Liquid split, or its payout split:** distribute through the liquid split, never through `SplitMain` on its payout split ([splits.md](guides/splits.md#liquid-split)). Holders then withdraw from `SplitMain`.
- **Pass-through wallet, or diversifier:** pass the tokens through ([pass-through-wallet.md](guides/pass-through-wallet.md#pass-funds-through)), then distribute the split it forwards to. In a diversifier that is a v1 split, so each swapper's share is credited in `SplitMain`: [withdraw it](guides/withdraw.md) to the swapper (anyone can), then [forward or trade](guides/swapper.md#if-nothing-is-being-swapped) through the swapper.
- **Waterfall, or recoup:** run `waterfallFunds` ([waterfall.md](guides/waterfall.md#pay-out)). If anyone has used the pull flow, recipients have balances held in the waterfall: [check and withdraw them](guides/waterfall.md#if-a-recipient-cant-receive-pull-flow). Then pay out whatever it paid: a recoup tranche with several recipients is a v1 split, and a tranche with one recipient is that address itself.
- **Vesting:** release the streams that have something vested ([vesting.md](guides/vesting.md#release-vested-funds)). Starting a new stream for waiting funds is a separate action: do it only if the user asks.
- **Swapper:** see [swapper.md](guides/swapper.md#if-nothing-is-being-swapped). Forwarding, trading and owner recovery have different requirements.

On a route through several contracts, check after each hop whether the next contract received tokens or a credit that has to be withdrawn first: see [nested splits](guides/splits.md#nested-splits).

### Withdraw

Follow [withdraw.md](guides/withdraw.md):

1. Start from the credited account, not the sender ([three addresses](guides/withdraw.md#three-addresses)).
2. Find its tokens, cheapest source first ([which tokens](guides/withdraw.md#which-tokens)).
3. Respect the account's Warehouse pause and incentive, and simulate each token on its own so one failure doesn't sink the batch ([withdraw](guides/withdraw.md#withdraw)).

## Rules for transactions

These come on top of [Before every transaction](guides/README.md#before-every-transaction):

1. **If a simulation reverts, stop and work out why.** Don't retry with different arguments until something passes. An RPC or fork error is not a revert: fix the connection and run it again.
2. **Show the user exactly what will be sent before they sign:** chain, contract, function, arguments, and what moves to whom, in human units. Get an explicit yes for each transaction.
3. **Signing stays with the user.** They send from their own wallet or Safe; for a multisig, hand over the calldata.
4. **Don't use addresses from memory.** Splits contract addresses come from `deployments/`. Other addresses, such as tokens or recipients, come from the user or an official source.

## Good habits

- **Report what you found and how.** Say which chain, which block range, and any range you could not scan, so the user knows if a result might be incomplete.
- **Distributing is permissionless, and nothing does it automatically** ([splits.md](guides/splits.md#distribute)). Anyone can trigger it, and the funds go to the recipients, apart from any distributor fee the split sets, which goes to whoever distributes. The user doesn't need to be a recipient to distribute, but they pay the gas. [withdraw.md](guides/withdraw.md) covers who can withdraw for whom.
