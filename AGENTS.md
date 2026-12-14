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
| Find the contracts an address receives from or controls | Look in the snapshot first: `node scripts/find-contracts.mjs --snapshot --address $ME` from the repo root (Node.js 18+, no install, no RPC) lists candidates on every chain the old indexer covered, as of a fixed block per chain. Then run the live scan (the same command without `--snapshot`, with `RPC_URL` exported) on every chain the user might have used, including chains with no rows in the snapshot, to verify the candidates and catch new contracts. If the scan says `"complete": false`, tell the user which contracts weren't checked. [guides/find-your-contracts.md](guides/find-your-contracts.md) explains both outputs and how to check them by hand. |
| What the indexer snapshot holds, and its limits | [guides/snapshot.md](guides/snapshot.md). It isn't exhaustive: it misses contracts the indexer never tracked, and `manifest.json` lists known gaps. Blast and Holesky are snapshot-only: they have shut down, so the live scan can't check them. |
| Read, distribute, create or update a split | [guides/splits.md](guides/splits.md) |
| Withdraw earnings | [guides/withdraw.md](guides/withdraw.md) |
| Waterfall, swapper, vesting, pass-through wallet | [guides/waterfall.md](guides/waterfall.md), [guides/swapper.md](guides/swapper.md), [guides/vesting.md](guides/vesting.md), [guides/pass-through-wallet.md](guides/pass-through-wallet.md) |
| Contract addresses and deployment blocks, per chain | `deployments/<chainId>.json`, summarized in [deployments/README.md](deployments/README.md) |
| How a contract works, every function and event | [docs/](docs/README.md) |

Contract source is linked from [README.md](README.md#contracts). When the docs and the source disagree, the source is right.

## Rules for transactions

Follow [Before every transaction](guides/README.md#before-every-transaction) in the guides: simulate first, check the chain, use base units. On top of that:

1. **If a simulation reverts, stop and work out why.** Don't retry with different arguments until something passes.
2. **Show the user exactly what will be sent before they sign:** chain, contract, function, arguments, and what moves to whom, in human units. Get an explicit yes for each transaction.
3. **Don't use addresses from memory.** Splits contract addresses come from `deployments/`. Other addresses, such as tokens or recipients, come from the user or an official source. Check that a contract address has code (`cast code`), and that a token's `symbol()` and `decimals()` are what you expect, before using it.

## Good habits

- **Report what you found and how.** Say which chain, which block range, and any range you could not scan, so the user knows if a result might be incomplete.
- **Distributing is permissionless.** Anyone can trigger it, and the funds go to the recipients, apart from any distributor fee the split sets, which goes to whoever distributes. The user doesn't need to be a recipient to distribute, but they pay the gas. [withdraw.md](guides/withdraw.md) covers who can withdraw for whom.
- **Nested splits:** a split can pay another split. See [splits.md](guides/splits.md) for the order to distribute in.
