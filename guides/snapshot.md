# Indexer snapshot

Before the hosted Splits indexer was shut down, its last state was exported to CSV files. They list every Splits contract it tracked and who is in each one, on every chain it covered. Look here first: it's the quickest way to find your contracts, and the only record for chains that have shut down. Then verify what you find, and catch what changed since, with the live scan in [`scripts/find-contracts.mjs`](../scripts/find-contracts.mjs) ([find-your-contracts.md](find-your-contracts.md)).

## Download

Get the files from the [`snapshot-2026-12-11` release](https://github.com/0xSplits/protocol/releases/tag/snapshot-2026-12-11), for example:

```sh
curl -LO https://github.com/0xSplits/protocol/releases/download/snapshot-2026-12-11/contracts-by-address.csv.gz
```

The assets are:

| File | What |
|---|---|
| `contracts-by-address.csv.gz` | One row per chain, contract, address and role. Start here. |
| `splits.csv.gz` | v1 and v2 splits. |
| `split-recipients.csv.gz` | Each split's recipients, in onchain order. |
| `waterfalls.csv.gz`, `waterfall-tranches.csv.gz` | Waterfall modules and their tranches. |
| `swappers.csv.gz` | Swappers. |
| `pass-through-wallets.csv.gz` | Pass-through wallets. |
| `vesting-modules.csv.gz`, `vesting-streams.csv.gz` | Vesting modules and their streams. |
| `liquid-splits.csv.gz`, `liquid-split-holders.csv.gz` | Liquid splits and their holders. |
| `manifest.json` | Export time, chains, `indexed_through_block` per chain, row counts, a description of every column, and known gaps (two Ethereum waterfalls are partly missing). |
| `SHA256SUMS` | Checksums: `shasum -a 256 -c --ignore-missing SHA256SUMS`. |

Chains: Ethereum (1), Optimism (10), BNB Smart Chain (56), Gnosis (100), Polygon (137), Base (8453), Holesky (17000), Arbitrum One (42161), Blast (81457), Base Sepolia (84532), Zora (7777777), Sepolia (11155111), Optimism Sepolia (11155420) and Zora Sepolia (999999999). Blast and Holesky have shut down and have no file in [`deployments/`](../deployments/README.md), so the live scan can't check them: the snapshot is the only record of their contracts. Ethereum v1 splits are included with their recipients, which are not in event logs (see [find-your-contracts.md](find-your-contracts.md#ethereum-mainnet-v1-splits)).

All files are gzipped CSV with a header row. Addresses are lowercase. Each file holds current state only: one row per live contract, recipient or holder, with no history and no balances or earnings.

## Find your rows

```sh
node scripts/find-contracts.mjs --snapshot --address $ME
```

Run from the repo root with Node.js 18 or newer. This downloads `contracts-by-address.csv.gz` and `manifest.json` and prints, as JSON, every row where `$ME` is the `address` or the `contract`, on every chain, with that chain's `indexed_through_block`. Pass `--snapshot contracts-by-address.csv.gz` to use a copy you already downloaded. [find-your-contracts.md](find-your-contracts.md#start-with-the-snapshot) describes the output.

Without the script:

```sh
zgrep -i $ME contracts-by-address.csv.gz
```

This also matches rows where `$ME` is the contract itself, or appears in `extra`. To match only the `address` column, use [DuckDB](https://duckdb.org):

```sh
duckdb -c "select chain_id, chain, contract, type, role, share from 'contracts-by-address.csv.gz' where address = lower('$ME') order by chain_id"
```

## `contracts-by-address.csv.gz`

Each row says that `address` has `role` in `contract`, with the same `type` and `role` names as the script's depth-0 results.

| Column | Meaning |
|---|---|
| `chain_id`, `chain` | EVM chain ID, and the indexer's name for the chain (`mainnet`, `matic`, `xdai`, `arbitrum-one`, ...). |
| `contract` | The Splits contract. |
| `type` | `splitV1`, `splitV2.0-push`, `splitV2.0-pull`, `splitV2.1-…`, `splitV2.2-…`, `waterfall`, `swapper`, `passThroughWallet`, `vesting`, `liquidSplit`. |
| `address` | The address with the role. |
| `role` | `recipient`; `controller` (v1); `owner` (v2 split, swapper, pass-through wallet); `tranche-recipient`, `non-waterfall-recipient`; `beneficiary` (swapper, vesting); `pass-through`; `holder` (liquid split). |
| `share` | For `recipient`: allocation divided by the split's total allocation (`0.3` is 30%). For `holder`: the holder's fraction of the liquid split's tokens. Empty for other roles. |
| `extra` | `key=value` pairs separated by `;`. `recipient`: `idx` (position in the recipient list), `allocation`, `total`. `tranche-recipient`: `tranche` (index from 0). `holder`: `ownership` (out of 1,000,000), `split` (the v1 split the liquid split controls), and `not_factory_generated` if `LiquidSplitFactory` didn't create it. Any role: `parent=liquidSplit`, `diversifier` or `recoup` when the contract was created as part of one. |

An address listed twice in one split, or in two tranches of one waterfall, has one row for each. Owners, controllers and non-waterfall recipients that are the zero address are left out.

## Other files

The other files hold the full current state of each contract type: for example a split's fee, push or pull, and every recipient with its raw allocation, or a waterfall's tranche sizes. `manifest.json` describes every column. In every file except `contracts-by-address.csv.gz`, `since_block` is the block of the row's last change.

v1 allocations, and every split's `distributor_fee`, are out of 1,000,000. For v2, `total_allocation` in `splits.csv.gz` is the split's `totalAllocation`. To rebuild a split for `distribute` or `updateSplit`, take its recipients and allocations from `split-recipients.csv.gz`, ordered by `idx`.

## As of which block

`manifest.json` gives each chain an `indexed_through_block`: the last block in which the indexer recorded a change on that chain. The snapshot covers each chain at least through that block.

Anything that changed after that block is missing: new contracts, updated recipients, new owners or beneficiaries, transferred liquid split tokens. The snapshot also isn't exhaustive: it leaves out contracts the indexer never tracked, and `manifest.json` lists known gaps. Before you rely on a row, check it against the chain. For example, a v2 split's `splitHash()` should match the hash of its recipients from the snapshot (see [split-v2.md](../docs/split-v2.md)). For the current state, run the live scan on each chain that has a file in [`deployments/`](../deployments/README.md).
