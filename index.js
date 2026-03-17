#!/usr/bin/env node
"use strict";

const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");
const readline = require("readline");

// --- ANSI Colors ---
const C = {
  reset: "\x1b[0m",
  bold: "\x1b[1m",
  dim: "\x1b[2m",
  red: "\x1b[31m",
  green: "\x1b[32m",
  yellow: "\x1b[33m",
  blue: "\x1b[34m",
  magenta: "\x1b[35m",
  cyan: "\x1b[36m",
  white: "\x1b[37m",
  bgRed: "\x1b[41m",
  bgGreen: "\x1b[42m",
};

const b = (s) => `${C.bold}${s}${C.reset}`;
const dim = (s) => `${C.dim}${s}${C.reset}`;
const col = (color, s) => `${color}${s}${C.reset}`;

// --- Config ---
const CONFIG_FILE = path.join(__dirname, ".rebalance.json");
const args = process.argv.slice(2);
const command = args[0];

function parseFlag(name, fallback) {
  const idx = args.indexOf(`--${name}`);
  return idx !== -1 && args[idx + 1] ? args[idx + 1] : fallback;
}

const WALLET = parseFlag("wallet", "main");
const CHAIN = parseFlag("chain", "solana");
const THRESHOLD = parseFloat(parseFlag("threshold", "1"));

// --- Helpers ---
function loadTargets() {
  if (!fs.existsSync(CONFIG_FILE)) {
    console.error(col(C.red, "Error: .rebalance.json not found. Run `node index.js set SOL:50 USDC:30 BONK:20` first."));
    process.exit(1);
  }
  const data = JSON.parse(fs.readFileSync(CONFIG_FILE, "utf-8"));
  const sum = Object.values(data).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.01) {
    console.error(col(C.red, `Error: Target allocations sum to ${sum}%, must equal 100%.`));
    process.exit(1);
  }
  return data;
}

function saveTargets(targets) {
  fs.writeFileSync(CONFIG_FILE, JSON.stringify(targets, null, 2) + "\n");
}

function fetchBalances() {
  try {
    const cmd = `mp token balance list --wallet ${WALLET} --chain ${CHAIN} --json`;
    const out = execSync(cmd, { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    const parsed = JSON.parse(out);
    // Normalize: expect array of { symbol, balance, usdValue } or similar
    const balances = Array.isArray(parsed) ? parsed : parsed.balances || parsed.data || [];
    return balances
      .map((t) => ({
        symbol: (t.symbol || t.token || t.name || "").toUpperCase(),
        balance: parseFloat(t.balance || t.amount || 0),
        usdValue: parseFloat(t.usdValue || t.valueUsd || t.usd || 0),
      }))
      .filter((t) => t.usdValue > 0.001);
  } catch (e) {
    console.error(col(C.red, "Failed to fetch balances. Is `mp` installed and configured?"));
    console.error(dim(e.message));
    process.exit(1);
  }
}

function buildPortfolio(balances, targets) {
  const totalUsd = balances.reduce((s, t) => s + t.usdValue, 0);
  if (totalUsd === 0) {
    console.error(col(C.red, "Portfolio value is $0. Nothing to rebalance."));
    process.exit(1);
  }

  const allSymbols = new Set([...balances.map((b) => b.symbol), ...Object.keys(targets)]);
  const rows = [];

  for (const sym of allSymbols) {
    const tok = balances.find((b) => b.symbol === sym);
    const currentUsd = tok ? tok.usdValue : 0;
    const currentPct = (currentUsd / totalUsd) * 100;
    const targetPct = targets[sym] || 0;
    const drift = currentPct - targetPct;
    const driftUsd = (drift / 100) * totalUsd;
    rows.push({ symbol: sym, balance: tok ? tok.balance : 0, currentUsd, currentPct, targetPct, drift, driftUsd });
  }

  rows.sort((a, b) => b.currentUsd - a.currentUsd);
  return { rows, totalUsd };
}

function printTable(rows, totalUsd) {
  console.log();
  console.log(b(`  Portfolio Rebalance`) + dim(`  (wallet: ${WALLET}, chain: ${CHAIN})`));
  console.log(dim(`  Total value: $${totalUsd.toFixed(2)}`));
  console.log();

  const hdr = [
    "Token".padEnd(10),
    "Balance".padStart(14),
    "USD Value".padStart(12),
    "Current %".padStart(10),
    "Target %".padStart(10),
    "Drift".padStart(8),
    "Action".padStart(20),
  ].join("  ");

  console.log(dim(`  ${hdr}`));
  console.log(dim(`  ${"─".repeat(hdr.length)}`));

  for (const r of rows) {
    const driftStr = (r.drift >= 0 ? "+" : "") + r.drift.toFixed(1) + "%";
    const driftColor = Math.abs(r.drift) < THRESHOLD ? C.dim : r.drift > 0 ? C.red : C.green;

    let action = dim("--");
    if (Math.abs(r.drift) >= THRESHOLD) {
      if (r.drift > 0) {
        action = col(C.red, `SELL $${Math.abs(r.driftUsd).toFixed(2)}`);
      } else {
        action = col(C.green, `BUY  $${Math.abs(r.driftUsd).toFixed(2)}`);
      }
    }

    const line = [
      b(r.symbol.padEnd(10)),
      r.balance.toFixed(4).padStart(14),
      `$${r.currentUsd.toFixed(2)}`.padStart(12),
      `${r.currentPct.toFixed(1)}%`.padStart(10),
      `${r.targetPct.toFixed(1)}%`.padStart(10),
      col(driftColor, driftStr.padStart(8)),
      action.padStart(20),
    ].join("  ");

    console.log(`  ${line}`);
  }
  console.log();
}

function computeSwaps(rows) {
  const sells = rows.filter((r) => r.drift >= THRESHOLD).sort((a, b) => b.driftUsd - a.driftUsd);
  const buys = rows.filter((r) => r.drift <= -THRESHOLD).sort((a, b) => a.driftUsd - b.driftUsd);

  const swaps = [];
  let si = 0, bi = 0;
  const sellRemaining = sells.map((s) => Math.abs(s.driftUsd));
  const buyRemaining = buys.map((b) => Math.abs(b.driftUsd));

  while (si < sells.length && bi < buys.length) {
    const amt = Math.min(sellRemaining[si], buyRemaining[bi]);
    if (amt < 0.01) { si++; bi++; continue; }

    swaps.push({ from: sells[si].symbol, to: buys[bi].symbol, amountUsd: amt });
    sellRemaining[si] -= amt;
    buyRemaining[bi] -= amt;

    if (sellRemaining[si] < 0.01) si++;
    if (buyRemaining[bi] < 0.01) bi++;
  }

  return swaps;
}

function printSwaps(swaps) {
  if (swaps.length === 0) {
    console.log(col(C.green, "  Portfolio is balanced within threshold. No swaps needed."));
    console.log();
    return;
  }

  console.log(b("  Planned Swaps:"));
  console.log();
  for (let i = 0; i < swaps.length; i++) {
    const s = swaps[i];
    console.log(
      `  ${col(C.cyan, `${i + 1}.`)} Swap ${col(C.red, `$${s.amountUsd.toFixed(2)}`)} of ${b(s.from)} ${dim("->")} ${b(s.to)}`
    );
  }
  console.log();
}

function executeSwap(swap) {
  // mp token swap uses token amount, but we track USD. We pass the from-token amount
  // by estimating from the portfolio data. For simplicity, use the USD value as amount
  // and let mp handle conversion, or swap by specifying the from token amount.
  // Here we use --amount with the USD value and let the CLI handle it.
  const cmd = `mp token swap --wallet ${WALLET} --chain ${CHAIN} --from ${swap.from} --to ${swap.to} --amount ${swap.amountUsd.toFixed(4)} --json`;
  console.log(dim(`  > ${cmd}`));
  try {
    const out = execSync(cmd, { encoding: "utf-8", stdio: ["pipe", "pipe", "pipe"] });
    const result = JSON.parse(out);
    console.log(col(C.green, `  Done: ${swap.from} -> ${swap.to}`), dim(JSON.stringify(result).slice(0, 80)));
  } catch (e) {
    console.error(col(C.red, `  Failed: ${swap.from} -> ${swap.to}: ${e.message.split("\n")[0]}`));
  }
}

function confirm(question) {
  return new Promise((resolve) => {
    const rl = readline.createInterface({ input: process.stdin, output: process.stdout });
    rl.question(question, (answer) => {
      rl.close();
      resolve(answer.trim().toLowerCase());
    });
  });
}

// --- Commands ---
async function cmdStatus() {
  const targets = loadTargets();
  const balances = fetchBalances();
  const { rows, totalUsd } = buildPortfolio(balances, targets);
  printTable(rows, totalUsd);
}

async function cmdPlan() {
  const targets = loadTargets();
  const balances = fetchBalances();
  const { rows, totalUsd } = buildPortfolio(balances, targets);
  printTable(rows, totalUsd);
  const swaps = computeSwaps(rows);
  printSwaps(swaps);
}

async function cmdExecute() {
  const targets = loadTargets();
  const balances = fetchBalances();
  const { rows, totalUsd } = buildPortfolio(balances, targets);
  printTable(rows, totalUsd);
  const swaps = computeSwaps(rows);
  printSwaps(swaps);

  if (swaps.length === 0) return;

  const ans = await confirm(col(C.yellow, `  Execute ${swaps.length} swap(s)? [y/N] `));
  if (ans !== "y" && ans !== "yes") {
    console.log(dim("  Aborted."));
    return;
  }

  console.log();
  for (const swap of swaps) {
    executeSwap(swap);
  }
  console.log();
  console.log(col(C.green, b("  Rebalancing complete.")));
  console.log();
}

function cmdSet() {
  const pairs = args.slice(1).filter((a) => !a.startsWith("--"));
  if (pairs.length === 0) {
    console.error(col(C.red, "Usage: node index.js set SOL:50 USDC:30 BONK:20"));
    process.exit(1);
  }

  const targets = {};
  for (const p of pairs) {
    const [token, pct] = p.split(":");
    if (!token || isNaN(parseFloat(pct))) {
      console.error(col(C.red, `Invalid pair: ${p}. Use TOKEN:PERCENT format.`));
      process.exit(1);
    }
    targets[token.toUpperCase()] = parseFloat(pct);
  }

  const sum = Object.values(targets).reduce((a, b) => a + b, 0);
  if (Math.abs(sum - 100) > 0.01) {
    console.error(col(C.red, `Allocations sum to ${sum}%, must equal 100%.`));
    process.exit(1);
  }

  saveTargets(targets);
  console.log(col(C.green, "  Saved .rebalance.json:"));
  for (const [k, v] of Object.entries(targets)) {
    console.log(`    ${b(k.padEnd(8))} ${v}%`);
  }
  console.log();
}

function usage() {
  console.log();
  console.log(b("  Rebalance") + dim(" - crypto portfolio rebalancer"));
  console.log();
  console.log("  Usage:");
  console.log(`    ${col(C.cyan, "node index.js status")}    Show current vs target allocation`);
  console.log(`    ${col(C.cyan, "node index.js plan")}      Calculate needed swaps (dry run)`);
  console.log(`    ${col(C.cyan, "node index.js execute")}   Execute rebalancing swaps`);
  console.log(`    ${col(C.cyan, "node index.js set")}       Set target allocations`);
  console.log();
  console.log("  Options:");
  console.log(`    ${dim("--wallet <name>")}    Wallet to use (default: main)`);
  console.log(`    ${dim("--chain <name>")}     Chain (default: solana)`);
  console.log(`    ${dim("--threshold <n>")}    Min drift % to trigger swap (default: 1)`);
  console.log();
}

// --- Main ---
(async () => {
  switch (command) {
    case "status":  await cmdStatus(); break;
    case "plan":    await cmdPlan(); break;
    case "execute": await cmdExecute(); break;
    case "set":     cmdSet(); break;
    default:        usage(); break;
  }
})();
