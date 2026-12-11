# Vesting

A vesting module releases funds to one beneficiary over a fixed period. Funds sent to it wait until someone starts a vesting stream for that token. The stream then vests linearly over the module's vesting period, and anyone can release the vested part to the beneficiary. A vesting module has no owner and can't be changed. See [docs/vesting.md](../docs/vesting.md) for how it works.

A vesting module uses `0x0000000000000000000000000000000000000000` for native ETH, not the `0xEeee…` address that v2 splits use.

```sh
export VESTING=0x...    # the vesting module's address
```

## Read a vesting module

### Configuration

```sh
cast call $VESTING "beneficiary()(address)" --rpc-url $RPC_URL
cast call $VESTING "vestingPeriod()(uint256)" --rpc-url $RPC_URL      # seconds
cast call $VESTING "numVestingStreams()(uint256)" --rpc-url $RPC_URL
```

### Streams

Streams are numbered from 0. For each one, print the stream and how much can be released now:

```sh
N=$(cast call $VESTING "numVestingStreams()(uint256)" --rpc-url $RPC_URL | cut -d' ' -f1)
for i in $(seq 0 $((N-1))); do
  echo "$i $(cast call $VESTING 'vestingStream(uint256)((address,uint256,uint256,uint256))' $i --rpc-url $RPC_URL) releasable=$(cast call $VESTING 'vestedAndUnreleased(uint256)(uint256)' $i --rpc-url $RPC_URL)"
done
```

A stream is `(token, vestingStart, total, released)`. `vestingStart` is a Unix timestamp (`date -r <ts>` on macOS, `date -d @<ts>` on Linux). The stream is fully vested at `vestingStart + vestingPeriod`. `vested(uint256)(uint256)` gives the vested amount including what was already released.

### Funds not yet in a stream

Funds that arrived after the last stream for a token was started are not vesting yet. For a token:

```sh
BAL=$(cast call $TOKEN "balanceOf(address)(uint256)" $VESTING --rpc-url $RPC_URL | cut -d' ' -f1)   # for ETH: cast balance $VESTING --rpc-url $RPC_URL
VESTING_TOTAL=$(cast call $VESTING "vesting(address)(uint256)" $TOKEN --rpc-url $RPC_URL | cut -d' ' -f1)
RELEASED=$(cast call $VESTING "released(address)(uint256)" $TOKEN --rpc-url $RPC_URL | cut -d' ' -f1)
echo "$BAL - ($VESTING_TOTAL - $RELEASED)" | bc
```

`vesting(token)` is the total ever put into streams for that token and `released(token)` the total ever released, so the difference is what the streams still hold. Anything above that is waiting for a new stream.

To find which ERC20s the module holds, run [the `Transfer` scan](README.md#which-erc20s-does-an-address-hold) with `ADDR=$VESTING` and `CREATED_BY=VestingModuleFactory`.

## Start vesting

```sh
cast call $VESTING "createVestingStreams(address[])(uint256[])" "[$TOKEN]" --from $ME --rpc-url $RPC_URL    # simulate; returns the new stream ids
cast send $VESTING "createVestingStreams(address[])" "[$TOKEN]" --rpc-url $RPC_URL --account my-wallet
```

Anyone can call it. It creates one stream per token, holding everything not already in a stream, and vesting starts at the block's timestamp. Pass several tokens to start several streams at once (`"[0x0000000000000000000000000000000000000000,$TOKEN]"`).

Check there are funds waiting first: with nothing waiting it still creates a stream, holding 0.

## Release vested funds

```sh
cast call $VESTING "releaseFromVesting(uint256[])(uint256[])" "[4,5,6]" --from $ME --rpc-url $RPC_URL    # simulate; returns the amounts
cast send $VESTING "releaseFromVesting(uint256[])" "[4,5,6]" --rpc-url $RPC_URL --account my-wallet
```

Anyone can call it, and the funds always go to the beneficiary. It reverts with `InvalidVestingStreamId(uint256)` (`0xa94be089`) for an id that doesn't exist. Streams with nothing releasable just release 0.

If the beneficiary is a split, the funds are now in that split: [distribute it](splits.md#distribute) next.

## Create a vesting module

```sh
FACTORY=$(jq -r '.contracts.VestingModuleFactory.address' deployments/$(cast chain-id --rpc-url $RPC_URL).json)   # run from the repo root

cast call $FACTORY "predictVestingModuleAddress(address,uint256)(address,bool)" $BENEFICIARY 31536000 --rpc-url $RPC_URL
cast call $FACTORY "createVestingModule(address,uint256)(address)" $BENEFICIARY 31536000 --from $ME --rpc-url $RPC_URL    # simulate
cast send $FACTORY "createVestingModule(address,uint256)" $BENEFICIARY 31536000 --rpc-url $RPC_URL --account my-wallet
```

The arguments are the beneficiary and the vesting period in seconds (`31536000` is 365 days). Neither can be zero.

There can be only one module for each beneficiary and period, and its address is known in advance. `predictVestingModuleAddress` returns that address and whether it already exists. If it exists, use it: creating it again reverts with `CreateFail()` (`0xebfef188`).

Nothing about a module can change, and nobody can take funds out except by releasing them to the beneficiary. To be able to change who ultimately gets paid, make the beneficiary a mutable split.
