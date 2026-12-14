# Splits Protocol

Open source, onchain payment contracts: splits, waterfalls, swappers, vesting and more, deployed on many EVM chains.

> [!IMPORTANT]
> **Splits no longer runs the protocol Explorer or the protocol data API.** The contracts are not affected: they are onchain and keep working exactly as before, with or without Splits. Your funds are where they were.
>
> This repo is how you keep using the protocol from here: contract addresses, reference docs, and step-by-step guides that you or an AI agent can follow with your own RPC endpoint.

## Start here

**Using an AI agent?** Give it this repo and your address, and ask it what you want done:

> Read https://github.com/0xSplits/protocol, starting with AGENTS.md. My address is 0x… on Base. Find the splits I receive from and tell me what's waiting to be distributed.

**Doing it yourself?** Start with the [guides](guides/README.md):

| I want to | Guide |
|---|---|
| Find the splits (and other contracts) I receive from | [Find your contracts](guides/find-your-contracts.md), or look yourself up in the [indexer snapshot](guides/snapshot.md) |
| See a split's recipients and balances | [Read a split](guides/splits.md#read-a-split) |
| Distribute a split's balance | [Distribute](guides/splits.md#distribute) |
| Withdraw what I've earned | [Withdraw](guides/withdraw.md) |
| Create or update a split | [Create a split](guides/splits.md#create-a-split) |
| Use a waterfall, swapper, vesting module or pass-through wallet | [Waterfall](guides/waterfall.md), [Swapper](guides/swapper.md), [Vesting](guides/vesting.md), [Pass-through wallet](guides/pass-through-wallet.md) |

Every contract address, per chain: [deployments](deployments/README.md). How each contract works: [docs](docs/README.md).

## An easier option: Splits Treasury

The guides here use the contracts directly, so you bring your own RPC endpoint and wallet. If you'd rather not, [Splits Treasury](https://splits.org/treasury/) is Splits' current product: self-custodied smart accounts for people and AI agents.

- **If your agent needs to hold funds or act onchain for you.** An agent can start right away with the [Splits CLI or MCP](https://splits.org/docs/introduction/agents) and [create a workspace itself](https://splits.org/docs/workspaces#from-an-agent), with your email as the recovery signer, or one you approve in the browser. It can then propose and sign transactions, including [custom transactions](https://splits.org/docs/transactions/custom) that create or distribute a split on any [network Splits supports](https://splits.org/docs/introduction/networks-and-assets).
- **If you just want incoming funds handled automatically.** An [automation account](https://splits.org/docs/accounts#automation-accounts) converts what it receives into one token, splits it by percentage, or forwards it, with no Splits fees. It covers what most people used a swapper or a simple split for, and nobody has to trade against it or call distribute.

## What changed

| | Before | Now |
|---|---|---|
| Contracts | Onchain | Unchanged, still onchain |
| Explorer app | Hosted by Splits | Shut down. Use the guides here. |
| Data API (`api.splits.org/graphql`) and SDK data methods | Hosted by Splits | Shut down. Read state from the chain with your own RPC. |
| Protocol docs site | splits.org/protocol/docs | [`docs/`](docs/README.md) in this repo |
| Support | Splits team | None. The code and these docs are provided as-is. |

## Contracts

| Contract | What it does | Source | Docs |
|---|---|---|---|
| Split (v2) | Splits incoming funds among recipients by percentage. Push splits pay recipients directly; pull splits credit them in the Warehouse to withdraw later. | [splits-contracts-monorepo](https://github.com/0xSplits/splits-contracts-monorepo/tree/main/packages/splits-v2) | [split-v2](docs/split-v2.md), [warehouse](docs/warehouse.md) |
| Split (v1) | The original split, managed by a single `SplitMain` contract per chain. | [splits-contracts](https://github.com/0xSplits/splits-contracts) | [split-v1](docs/split-v1.md) |
| Waterfall | Pays recipients in order: the first tranche fills before the next one gets anything. | [splits-waterfall](https://github.com/0xSplits/splits-waterfall) | [waterfall](docs/waterfall.md) |
| Swapper | Converts the tokens it receives into one output token, using an oracle price. | [splits-swapper](https://github.com/0xSplits/splits-swapper) | [swapper](docs/swapper.md) |
| Vesting | Releases funds to a beneficiary linearly over a set period. | [splits-vesting](https://github.com/0xSplits/splits-vesting) | [vesting](docs/vesting.md) |
| Pass-through wallet | An owned wallet that forwards what it receives to another address, and can be paused. | [splits-pass-through-wallet](https://github.com/0xSplits/splits-pass-through-wallet) | [pass-through-wallet](docs/pass-through-wallet.md) |
| Liquid split | A v1 split whose recipients are the holders of an NFT. | [splits-liquid](https://github.com/0xSplits/splits-liquid) | [liquid-split](docs/liquid-split.md) |
| Diversifier | A template that combines a pass-through wallet, swappers and a split. | [splits-diversifier](https://github.com/0xSplits/splits-diversifier) | [diversifier](docs/diversifier.md) |
| Recoup | A template that combines a waterfall with v1 splits. | [splits-recoup](https://github.com/0xSplits/splits-recoup) | [recoup](docs/recoup.md) |
| Oracle | Price oracles used by swappers. | [splits-oracle](https://github.com/0xSplits/splits-oracle) | [oracle](docs/oracle.md) |

Shared libraries live in [splits-utils](https://github.com/0xSplits/splits-utils). Audit reports are in each contract repo.

## Other repositories

| Repo | Status |
|---|---|
| [splits-sdk](https://github.com/0xSplits/splits-sdk) | JS/TS SDK and React hooks. No longer maintained. Methods that send transactions or read directly from the chain still work. Methods that used the data API (`DataClient`, such as `getSplitMetadata` and `getUserEarnings`, and any call that looked up a split's recipients through it) no longer do. |
| [splits-lite](https://github.com/0xSplits/splits-lite) | A minimal web app at [lite.splits.org](https://lite.splits.org) for creating v2 splits and for viewing and distributing v1 and v2 splits. It reads from the chain directly, and you can also run it yourself with your own RPC key. It does not support v1 splits on Ethereum mainnet or the other contract types; use the guides for those. |
| [splits-subgraph-multichain](https://github.com/0xSplits/splits-subgraph-multichain) | The subgraph that indexed the protocol on every chain until the hosted data API shut down. Run it yourself if you need your own index. |
| [splits-subgraph](https://github.com/0xSplits/splits-subgraph) | The earlier per-chain subgraphs. Archived. |

## Security

The protocol contracts listed above, including Splits v2 (whose source is in splits-contracts-monorepo), are no longer covered by a bug bounty, and Splits does not pay rewards for reports about them. If you find a way that funds held by a protocol contract can be stolen or frozen, please still report it privately to [security@splits.org](mailto:security@splits.org) rather than disclosing it publicly.

Splits' treasury contracts (in splits-contracts-monorepo: the smart accounts in [`packages/smart-vaults`](https://github.com/0xSplits/splits-contracts-monorepo/tree/main/packages/smart-vaults) and the modules in [`packages/smart-vault-modules`](https://github.com/0xSplits/splits-contracts-monorepo/tree/main/packages/smart-vault-modules)) are a separate product with their own bug bounty: see that repo's [security policy](https://github.com/0xSplits/splits-contracts-monorepo/blob/main/SECURITY.md).
