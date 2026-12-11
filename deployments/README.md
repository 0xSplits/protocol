# Deployments

Addresses of every Splits contract, one file per chain. Each file is named by chain ID:

```sh
cast chain-id --rpc-url $RPC_URL      # e.g. 8453
cat deployments/8453.json
```

```json
{
  "chainId": 8453,
  "name": "Base",
  "testnet": false,
  "contracts": {
    "SplitMain": { "address": "0x2ed6c4B5dA6378c7897AC67Ba9e43102Feb694EE", "deployBlock": 2293907 },
    ...
  }
}
```

Read an address with `jq`:

```sh
jq -r '.contracts["PullSplitFactoryV2.2"].address' deployments/8453.json
jq -r '.contracts.SplitMain.deployBlock' deployments/8453.json
```

- **Addresses are often the same across chains, but not always.** BNB Smart Chain and Sepolia use different addresses for most v1-era contracts, and the pass-through wallet, diversifier, oracle and `UniV3Swap` addresses vary by chain. Always take the address from the file for your chain.
- **`deployBlock`** is the first block where the contract has code. Use it as `--from-block` when scanning a factory's events; nothing it emitted is older.
- **A chain only lists what is deployed there.** If a key is missing, that contract is not on that chain.

## Contract keys

| Key | What it is |
|---|---|
| `SplitMain` | Splits v1. One contract holds every v1 split's configuration and balances. |
| `SplitsWarehouse` | Splits v2. An ERC6909 token warehouse: pull splits deposit recipients' shares here, and recipients withdraw from it. |
| `PullSplitFactory`, `PushSplitFactory` | Splits v2.0 factories. `V2.1` and `V2.2` suffixes are the later versions. Each version's splits are created only by its own factory. |
| `WaterfallModuleFactory`, `VestingModuleFactory`, `LiquidSplitFactory`, `SwapperFactory`, `PassThroughWalletFactory`, `DiversifierFactory` | Factories for each module. Every instance is created by one of these, so their events are how you find instances. |
| `RecoupFactory` | The Recoup contract. It creates a waterfall plus splits in one call. |
| `UniV3OracleFactory`, `ChainlinkOracleFactory` | Factories for the price oracles that swappers and diversifiers use. To find the oracle a swapper uses, read it from the swapper: `cast call <swapper> "oracle()(address)" --rpc-url $RPC_URL`. |
| `UniV3OracleDefault`, `ChainlinkOracleDefault` | Oracle instances deployed as defaults for new swappers. |
| `UniV3Swap`, `UniversalSwap` | Helper contracts that fill a swapper's `flash` call: they swap the swapper's tokens through Uniswap or an arbitrary router and pay it back in the output token. |
| `...Alt` | A second factory for the same contract on that chain. Instances were created from both, so scan both. Only Ethereum has one: `PassThroughWalletFactoryAlt`. |

## Chains

A mark means at least one contract of that family is on the chain. Open the file for the exact list.

### Mainnets

| Chain | Chain ID | File | v1 | v2.0 | v2.1 | v2.2 | Waterfall | Vesting | Liquid | Swapper | Pass-through | Diversifier | Recoup | Oracle |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| Ethereum | 1 | [1.json](1.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Optimism | 10 | [10.json](10.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| BNB Smart Chain | 56 | [56.json](56.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| Gnosis | 100 | [100.json](100.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| Polygon | 137 | [137.json](137.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Fantom | 250 | [250.json](250.json) | ✓ |  |  |  | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| Shape | 360 | [360.json](360.json) |  | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |
| World Chain | 480 | [480.json](480.json) |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Ronin | 2020 | [2020.json](2020.json) |  |  |  | ✓ |  |  |  |  |  |  |  |  |
| Abstract | 2741 | [2741.json](2741.json) |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Tempo | 4217 | [4217.json](4217.json) |  |  |  | ✓ |  |  |  |  |  |  |  |  |
| Robinhood Chain | 4663 | [4663.json](4663.json) |  |  |  | ✓ |  |  |  | ✓ |  |  |  |  |
| Arc | 5042 | [5042.json](5042.json) |  |  |  | ✓ |  |  |  |  |  |  |  |  |
| Base | 8453 | [8453.json](8453.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Arbitrum One | 42161 | [42161.json](42161.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Celo | 42220 | [42220.json](42220.json) | ✓ |  |  | ✓ |  | ✓ |  |  |  |  |  |  |
| Avalanche C-Chain | 43114 | [43114.json](43114.json) | ✓ |  |  | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| Plume | 98866 | [98866.json](98866.json) |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Zora | 7777777 | [7777777.json](7777777.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| Aurora | 1313161554 | [1313161554.json](1313161554.json) | ✓ |  |  |  | ✓ | ✓ | ✓ |  |  |  | ✓ |  |

### Testnets

| Chain | Chain ID | File | v1 | v2.0 | v2.1 | v2.2 | Waterfall | Vesting | Liquid | Swapper | Pass-through | Diversifier | Recoup | Oracle |
|---|---|---|---|---|---|---|---|---|---|---|---|---|---|---|
| BNB Smart Chain Testnet | 97 | [97.json](97.json) | ✓ |  |  |  | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| World Chain Sepolia | 4801 | [4801.json](4801.json) |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Gnosis Chiado | 10200 | [10200.json](10200.json) | ✓ |  |  |  | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| Abstract Sepolia | 11124 | [11124.json](11124.json) |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Tempo Moderato | 42431 | [42431.json](42431.json) |  |  |  | ✓ |  |  |  |  |  |  |  |  |
| Avalanche Fuji | 43113 | [43113.json](43113.json) | ✓ |  |  |  | ✓ | ✓ | ✓ |  |  |  | ✓ |  |
| Base Sepolia | 84532 | [84532.json](84532.json) | ✓ | ✓ | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |
| Plume Testnet | 98867 | [98867.json](98867.json) |  |  | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Arbitrum Sepolia | 421614 | [421614.json](421614.json) |  | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Hoodi | 560048 | [560048.json](560048.json) |  | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Arc Testnet | 5042002 | [5042002.json](5042002.json) |  |  |  | ✓ |  |  |  |  |  |  |  |  |
| Sepolia | 11155111 | [11155111.json](11155111.json) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Optimism Sepolia | 11155420 | [11155420.json](11155420.json) | ✓ | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Zora Sepolia | 999999999 | [999999999.json](999999999.json) | ✓ | ✓ | ✓ | ✓ |  |  |  |  |  |  |  |  |
| Aurora Testnet | 1313161555 | [1313161555.json](1313161555.json) | ✓ |  |  |  | ✓ | ✓ | ✓ |  |  |  | ✓ |  |

## Addresses by contract

Chains are listed by chain ID. The address is the same on every chain in its row.

### Splits v1

| Contract | Address | Chains |
|---|---|---|
| SplitMain | `0x2ed6c4B5dA6378c7897AC67Ba9e43102Feb694EE` | 1, 10, 100, 137, 250, 8453, 10200, 42161, 42220, 43113, 43114, 84532, 7777777, 11155420, 999999999, 1313161554, 1313161555 |
| SplitMain | `0x5924cD81dC672151527B1E4b5Ef57B69cBD07Eda` | 56, 97 |
| SplitMain | `0x54E4a6014D36c381fC43b7E24A1492F556139a6F` | 11155111 |

### Splits v2

| Contract | Address | Chains |
|---|---|---|
| SplitsWarehouse | `0x8fb66F38cF86A3d5e8768f8F1754A24A6c661Fb8` | 1, 10, 56, 100, 137, 360, 480, 2020, 2741, 4217, 4663, 4801, 5042, 8453, 11124, 42161, 42220, 42431, 43114, 84532, 98866, 98867, 421614, 560048, 5042002, 7777777, 11155111, 11155420, 999999999 |
| PullSplitFactory | `0x80f1B766817D04870f115fEBbcCADF8DBF75E017` | 1, 10, 56, 100, 137, 360, 8453, 42161, 84532, 421614, 560048, 7777777, 11155111, 11155420, 999999999 |
| PushSplitFactory | `0xaDC87646f736d6A82e9a6539cddC488b2aA07f38` | 1, 10, 56, 100, 137, 360, 8453, 42161, 84532, 421614, 560048, 7777777, 11155111, 11155420, 999999999 |
| PullSplitFactoryV2.1 | `0x5cbA88D55Cec83caD5A105Ad40C8c9aF20bE21d1` | 1, 10, 56, 100, 137, 360, 480, 2741, 4801, 8453, 11124, 42161, 84532, 98866, 98867, 421614, 560048, 7777777, 11155111, 11155420, 999999999 |
| PushSplitFactoryV2.1 | `0xDc6259E13ec0621e6F19026b2e49D846525548Ed` | 1, 10, 56, 100, 137, 360, 480, 2741, 4801, 8453, 11124, 42161, 84532, 98866, 98867, 421614, 560048, 7777777, 11155111, 11155420, 999999999 |
| PullSplitFactoryV2.2 | `0x6B9118074aB15142d7524E8c4ea8f62A3Bdb98f1` | 1, 10, 56, 100, 137, 360, 480, 2020, 2741, 4217, 4663, 4801, 5042, 8453, 11124, 42161, 42220, 42431, 43114, 84532, 98866, 98867, 421614, 560048, 5042002, 7777777, 11155111, 11155420, 999999999 |
| PushSplitFactoryV2.2 | `0x8E8eB0cC6AE34A38B67D5Cf91ACa38f60bc3Ecf4` | 1, 10, 56, 100, 137, 360, 480, 2020, 2741, 4217, 4663, 4801, 5042, 8453, 11124, 42161, 42220, 42431, 43114, 84532, 98866, 98867, 421614, 560048, 5042002, 7777777, 11155111, 11155420, 999999999 |

### Waterfall

| Contract | Address | Chains |
|---|---|---|
| WaterfallModuleFactory | `0x4Df01754eBd055498C8087b1e9a5c7a9ad19b0F6` | 1, 10, 100, 137, 250, 8453, 10200, 42161, 43113, 43114, 84532, 7777777, 11155111, 1313161554, 1313161555 |
| WaterfallModuleFactory | `0xB7CCCcCeb459F0910589556123dC5fA6DC8dE4E0` | 56, 97 |

### Vesting

| Contract | Address | Chains |
|---|---|---|
| VestingModuleFactory | `0x0a2841630f198745a55C4dab3fE98f77271949E5` | 1, 10, 100, 137, 250, 8453, 10200, 42161, 42220, 43113, 43114, 7777777, 11155111, 1313161554, 1313161555 |
| VestingModuleFactory | `0x7205d93721837c45Be23C930D9fba842e968Ad69` | 56, 97 |

### Liquid Split

| Contract | Address | Chains |
|---|---|---|
| LiquidSplitFactory | `0xdEcd8B99b7F763e16141450DAa5EA414B7994831` | 1, 10, 100, 137, 250, 8453, 10200, 42161, 43113, 43114, 7777777, 1313161554, 1313161555 |
| LiquidSplitFactory | `0xCDe071bE119024EdC970B3Da15003ee834ae40D2` | 56, 97 |
| LiquidSplitFactory | `0xb3Af150A5902e06373A2D3f177d85435A48c6b33` | 11155111 |

### Swapper

| Contract | Address | Chains |
|---|---|---|
| SwapperFactory | `0xa244bbe019cf1BA177EE5A532250be2663Fb55cA` | 1, 10, 137, 4663, 8453, 42161, 11155111 |
| UniV3Swap | `0x981a6aC55c7D39f50666938CcD0df53D59797e87` | 1, 8453, 42161, 11155111 |
| UniV3Swap | `0x8d582AEDf0326348960054021ab0b748B3A2BA66` | 10, 137 |
| UniversalSwap | `0xD0647614BEb4A003095596826116F43D8461AF5e` | 1, 10, 137, 4663, 8453, 42161 |

### Pass-through wallet

| Contract | Address | Chains |
|---|---|---|
| PassThroughWalletFactory | `0x52d6838957ec268cc5B50F17F9b490cbAb0A9E40` | 10, 137, 8453, 42161, 11155111 |
| PassThroughWalletFactory | `0xF5aCC1568706Fbf9A55a77DdBe8DF907Da95dD6B` | 1 |
| PassThroughWalletFactoryAlt | `0x52d6838957ec268cc5B50F17F9b490cbAb0A9E40` | 1 |

### Diversifier

| Contract | Address | Chains |
|---|---|---|
| DiversifierFactory | `0x1f3f5C7342Ae19E2b35b657864106f227201eF8A` | 10, 137, 8453, 42161 |
| DiversifierFactory | `0x78791997483f25217F4C3FE2a568Fe3eFaf77884` | 1 |
| DiversifierFactory | `0x0eAeAfD1c82563B6005c7D09031462D9FF68Adab` | 11155111 |

### Recoup

| Contract | Address | Chains |
|---|---|---|
| RecoupFactory | `0xCbB386B801Ec72A5aB02AEB723dECd12f96EdE41` | 1, 10, 100, 137, 250, 8453, 10200, 42161, 43113, 43114, 7777777, 1313161554, 1313161555 |
| RecoupFactory | `0x5ff0C88311F79803B43e9Dc3F2B20F49A6b680fd` | 56, 97 |
| RecoupFactory | `0x8Cbb4e187ce8A29BACC13Fd999a107f3c4b46D3B` | 11155111 |

### Oracles

| Contract | Address | Chains |
|---|---|---|
| UniV3OracleFactory | `0x498f316fEB85a250fdC64B859a130515491EC888` | 1, 137, 42161 |
| UniV3OracleFactory | `0x074827E8bD77B0A66c6008a51AF9BD1F33105caf` | 8453, 11155111 |
| UniV3OracleFactory | `0x73b3B74865eE1dc996Ac8EbD31C45CFb4f38e39F` | 10 |
| UniV3OracleDefault | `0x8DeF6ed1f27A02b26024C78aDcE2957d23DFD672` | 137, 42161 |
| UniV3OracleDefault | `0x6B99b2E868B6E3B8b259E296c4c6aBffbB1AaB94` | 8453, 11155111 |
| UniV3OracleDefault | `0x8E0E20Ea43A88214A0908F32Cd14395022e823A6` | 1 |
| UniV3OracleDefault | `0x6D55930014eCAF994B9D71a9917364f91CB20345` | 10 |
| ChainlinkOracleFactory | `0xD28182C2E11519ad081E7fa9da711274b7096098` | 1, 10, 137, 8453, 42161, 11155111 |
| ChainlinkOracleDefault | `0x1Da4D514A57A78649450f3eA7D77fdBf535Ec349` | 1 |
| ChainlinkOracleDefault | `0xf7D052B65959D745418D22417f3Bbe2e937a7bc0` | 10 |
| ChainlinkOracleDefault | `0x40ea135b07EFeA4C96275653fF933D044f8a81B0` | 137 |
| ChainlinkOracleDefault | `0x750d89198220a8E4aED26e3C0a44706269cc28b7` | 8453 |
| ChainlinkOracleDefault | `0x38E9aC0d9e00f3374e77B0e88fFAb7A750045e2d` | 11155111 |
