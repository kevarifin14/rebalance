# Rebalance

Automatically rebalance a crypto portfolio to target allocations using the MoonPay CLI.

## Setup

No dependencies required. Ensure `mp` (MoonPay CLI) is available on your PATH.

Create a `.rebalance.json` in the project directory with your target allocations (percentages must sum to 100):

```json
{
  "SOL": 50,
  "USDC": 30,
  "BONK": 20
}
```

## Usage

```bash
# Show current vs target allocation with drift
node index.js status

# Calculate what swaps are needed (dry run)
node index.js plan

# Execute rebalancing swaps (with confirmation prompt)
node index.js execute

# Set target allocations inline
node index.js set SOL:50 USDC:30 BONK:20
```

## Configuration

| Option | Default | Description |
|--------|---------|-------------|
| `--wallet` | `main` | Wallet name to use |
| `--chain` | `solana` | Chain to rebalance on |
| `--threshold` | `1` | Minimum drift % to trigger a swap |

Example with options:

```bash
node index.js plan --wallet funded-sol --chain solana --threshold 2
```

## How It Works

1. Fetches current token balances via `mp token balance list`
2. Compares current allocation percentages to targets in `.rebalance.json`
3. Computes the drift for each token and determines sells (over-allocated) and buys (under-allocated)
4. Executes swaps from over-allocated tokens into under-allocated tokens using `mp token swap`
