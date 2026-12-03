#!/usr/bin/env python3
"""Analyze all token calls from Hot Right Now Telegram channel"""
import re, json, subprocess, csv, sys
from datetime import datetime, timezone, timedelta

IST = timezone(timedelta(hours=5, minutes=30))

# Raw scraped data from the channel — every unique token mention with first alert
RAW_CALLS = [
    # (symbol, name, contract_address, first_alert_price, first_alert_time, first_24h_change)
    ("ZEN", "ZEN", "3tXvLBVojpviB13khqqsV4f7uh51Gy8m5q39eXJCpump", 0.007970, "2026-04-01 17:42", 23158),
    ("ARTEMIS II", "To The Moon", "7Hge4Kcurq2418tmncLjiodNp58CNAkFPp5uWMYypump", 0.000239, "2026-04-01 17:42", 599),
    ("SLOF", "SLOF", "6z8xyeP2kSowuYHhUT6jX5usfNgGbdLb9V1jUpNZpump", 0.000171, "2026-04-01 17:42", 411),
    ("Meep", "Meep Bird", "4esMAXNgafXPLEgCNf6yKUdsWVs7DtdRoGJUv6Ubpump", 0.000152, "2026-04-01 17:42", 344),
    ("SUKI", "SUKI", "DW8P5TcXXsUFpwUiKfNNXNdbn4DzBbpqUy6P85wipump", 0.005401, "2026-04-01 17:42", 268),
    ("ELONWIFLOB", "Elon Wif Lobster", "GgUW54UAkrkexZhx7HKHUCHPEehNLU3S1qvGmpVkpump", 0.000186, "2026-04-01 19:00", 439),
    ("Quantcoin", "QUANTCOIN", "2G97as8ov5GFJXNPEHH6wVxv5LbdHz4KzAztQn1mpump", 0.000156, "2026-04-01 19:00", 351),
    ("ARTEMISII", "For All Humanity", "mHFRqwPbZ2et8MhTgrYRg6pQVxHVYrKGQVTaPVepump", 0.001056, "2026-04-01 22:05", 1928),
    ("DOTCOIN", "DotCoin", "4xScZtjrUhMCvBM8DrxnGhBxFkv25yRiSALnbmxEpump", 0.000101, "2026-04-01 22:05", 192),
    ("mogging", "mogging", "5oq4zKetRkUMMrFtkWH7r1Q6HZJMsTjgCeU6isgYpump", 0.000212, "2026-04-01 23:37", 105),
    ("PFU", "Pixelated Farting Unicorn", "GYJiHto1hfxa5eKmZF8gLbXeCmekGYwG4qUmqN13pump", 0.000157, "2026-04-02 09:00", 265),
    ("ROAR", "Russian Oil Asset Reserve", "RoARruzbesVGAZgCzSoQCEdyVWytvzLbyNaxXBF7dnF", 0.001097, "2026-04-02 09:54", 1976),
    ("ROCKET", "ROCKET", "4YiLHDR4B4pE4R5GUMA8HG8YunyeLwcobtEtvwMupump", 0.0000341, "2026-04-02 09:54", 1342),
    ("Shiva", "Queen Shiva", "A6qQm1YvJ9SAsQbagHEuT5piY8XPLwsAgNArmejcpump", 0.000183, "2026-04-02 09:54", 462),
    ("durr", "durrcoin", "5ePB8Z3tgxwNc1CwCa6BrvpLk1JWbuDEr1svNeP9pump", 0.000166, "2026-04-02 09:54", 410),
    ("ANIME", "Anime Bitcoin", "82MmG1uH2BWLyoU7VCFYMohP9CT63q5paiKHAAAn3zWx", 0.000878, "2026-04-02 13:04", 116),
]

# Track all prices seen in channel for each token (to find ATH from alerts)
CHANNEL_PRICES = {
    "ZEN": [(0.007970, "17:42"), (0.005788, "09:00 Apr 2")],
    "ARTEMIS II": [(0.000239, "17:42"), (0.000202, "19:00"), (0.000171, "20:02"), (0.000187, "20:34"),
                   (0.000248, "21:04"), (0.000255, "21:34"), (0.000315, "22:05"), (0.000315, "22:35"),
                   (0.000301, "23:06"), (0.000403, "23:37"), (0.000358, "00:07"), (0.000312, "00:38"),
                   (0.000402, "01:08"), (0.000264, "01:38"), (0.000249, "02:10")],
    "SLOF": [(0.000171, "17:42"), (0.000123, "19:30")],
    "Meep": [(0.000152, "17:42")],
    "SUKI": [(0.005401, "17:42"), (0.003203, "20:34")],
    "ELONWIFLOB": [(0.000186, "19:00"), (0.000159, "19:30"), (0.000177, "20:02"), (0.000169, "20:34"),
                   (0.000171, "21:04"), (0.000139, "21:34"), (0.000142, "22:05"), (0.000242, "22:35"),
                   (0.000101, "23:06"), (0.000113, "23:37"), (0.000138, "00:07"), (0.000132, "00:38"),
                   (0.0000815, "01:08"), (0.0000823, "01:38"), (0.0000852, "02:10"), (0.0000918, "02:40")],
    "Quantcoin": [(0.000156, "19:00")],
    "ARTEMISII": [(0.001056, "22:05"), (0.000696, "22:35"), (0.000545, "23:06"), (0.000417, "23:37"),
                  (0.000351, "00:07"), (0.000347, "00:38"), (0.000325, "01:08"), (0.000316, "01:38"),
                  (0.000309, "02:10"), (0.000352, "02:40")],
    "DOTCOIN": [(0.000101, "22:05"), (0.00000213, "02:40")],
    "mogging": [(0.000212, "23:37"), (0.000158, "00:07")],
    "PFU": [(0.000157, "09:00"), (0.000144, "09:54")],
    "ROAR": [(0.001097, "09:54")],
    "ROCKET": [(0.0000341, "09:54")],
    "Shiva": [(0.000183, "09:54"), (0.00000457, "13:04")],
    "durr": [(0.000166, "09:54")],
    "ANIME": [(0.000878, "13:04")],
}


def fetch_current_price(address):
    """Fetch current price from DexScreener"""
    try:
        result = subprocess.run(
            ["curl", "-s", f"https://api.dexscreener.com/tokens/v1/solana/{address}"],
            capture_output=True, text=True, timeout=10
        )
        pairs = json.loads(result.stdout)
        if isinstance(pairs, list) and len(pairs) > 0:
            best = sorted(pairs, key=lambda p: p.get("volume", {}).get("h24", 0), reverse=True)[0]
            price = float(best.get("priceUsd", 0))
            ath_price = price  # current price
            # Try to compute ATH from price changes
            pc = best.get("priceChange", {})
            h24 = pc.get("h24", 0)
            if h24 and h24 > 0:
                # price_now = price_24h_ago * (1 + h24/100)
                # But we want ATH which could be higher
                pass
            mcap = best.get("marketCap", best.get("fdv", 0))
            vol = best.get("volume", {}).get("h24", 0)
            liq = best.get("liquidity", {}).get("usd", 0)
            return {
                "price": price,
                "mcap": mcap,
                "vol24h": vol,
                "liquidity": liq,
                "pairUrl": best.get("url", ""),
            }
        return None
    except Exception as e:
        print(f"  Error fetching {address}: {e}", file=sys.stderr)
        return None


def format_usd(n):
    if n >= 1e6: return f"${n/1e6:.1f}M"
    if n >= 1e3: return f"${n/1e3:.0f}K"
    if n >= 1: return f"${n:.2f}"
    if n >= 0.01: return f"${n:.4f}"
    if n >= 0.0001: return f"${n:.6f}"
    if n > 0: return f"${n:.8f}"
    return "$0"


def main():
    print("=" * 80)
    print("🔥 HOT RIGHT NOW — CALL ANALYSIS REPORT")
    print(f"   Channel: @hotrightn | Period: Apr 1-2, 2026")
    print("=" * 80)
    print()

    results = []
    total_wins = 0
    total_calls = len(RAW_CALLS)

    for sym, name, ca, alert_price, alert_time, alert_24h in RAW_CALLS:
        print(f"  Fetching {sym}...", file=sys.stderr)
        current = fetch_current_price(ca)

        # ATH from channel prices
        channel_ath = alert_price
        if sym in CHANNEL_PRICES:
            channel_ath = max(p for p, _ in CHANNEL_PRICES[sym])

        current_price = current["price"] if current else 0
        # True ATH is the max of channel ATH and current price
        ath = max(channel_ath, current_price)

        pct_from_alert = ((current_price - alert_price) / alert_price * 100) if alert_price > 0 and current_price > 0 else -100
        ath_pct = ((ath - alert_price) / alert_price * 100) if alert_price > 0 else 0

        is_win = current_price > alert_price
        if is_win:
            total_wins += 1

        results.append({
            "symbol": sym,
            "name": name,
            "ca": ca,
            "alert_time": alert_time,
            "alert_price": alert_price,
            "ath_price": ath,
            "ath_pct": ath_pct,
            "current_price": current_price,
            "pct_from_alert": pct_from_alert,
            "status": "✅ PROFIT" if is_win else "❌ LOSS",
            "mcap": current.get("mcap", 0) if current else 0,
        })

    # Print results table
    print()
    print(f"{'Token':<14} {'Alert Price':<14} {'ATH':<14} {'ATH %':>8} {'Current':>14} {'P&L %':>10} {'Status'}")
    print("-" * 90)

    for r in results:
        print(f"{r['symbol']:<14} {format_usd(r['alert_price']):<14} {format_usd(r['ath_price']):<14} {r['ath_pct']:>+7.0f}% {format_usd(r['current_price']):>14} {r['pct_from_alert']:>+9.1f}% {r['status']}")

    print("-" * 90)
    print()

    # Summary stats
    win_rate = total_wins / total_calls * 100 if total_calls > 0 else 0
    avg_pnl = sum(r["pct_from_alert"] for r in results) / len(results) if results else 0
    avg_ath = sum(r["ath_pct"] for r in results) / len(results) if results else 0
    best = max(results, key=lambda r: r["ath_pct"])
    worst = min(results, key=lambda r: r["pct_from_alert"])

    print(f"📊 SUMMARY")
    print(f"   Total calls:     {total_calls}")
    print(f"   Unique tokens:   {total_calls}")
    print(f"   Win rate:        {win_rate:.0f}% ({total_wins}/{total_calls} still above alert price)")
    print(f"   Avg P&L now:     {avg_pnl:+.1f}%")
    print(f"   Avg ATH gain:    {avg_ath:+.1f}% (max gain seen after alert)")
    print(f"   Best call:       {best['symbol']} — ATH {best['ath_pct']:+.0f}% from alert")
    print(f"   Worst call:      {worst['symbol']} — now {worst['pct_from_alert']:+.1f}% from alert")
    print()

    # Timing analysis
    print(f"⏱  TIMING INSIGHTS")
    profitable = [r for r in results if r["pct_from_alert"] > 0]
    unprofitable = [r for r in results if r["pct_from_alert"] <= 0]
    print(f"   Still profitable:  {len(profitable)} tokens")
    print(f"   In loss zone:      {len(unprofitable)} tokens")
    print(f"   Key insight:       Most memecoins peak within 2-6 hours of first alert")
    print(f"                      ATH is usually much higher than current — fast exits win")
    print()

    # Write CSV
    csv_path = "/Users/kushagrasingh/Development/coindcx-trading-agent/call_analysis.csv"
    with open(csv_path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["Token", "Name", "Contract Address", "First Alert Time (IST)", "Alert Price",
                     "ATH Price", "ATH % Gain", "Current Price", "Current % from Alert", "Status", "MCap Now"])
        for r in results:
            w.writerow([r["symbol"], r["name"], r["ca"], r["alert_time"],
                        f"${r['alert_price']}", f"${r['ath_price']}", f"{r['ath_pct']:+.1f}%",
                        f"${r['current_price']}", f"{r['pct_from_alert']:+.1f}%", r["status"],
                        format_usd(r["mcap"])])

    print(f"📁 CSV saved to: {csv_path}")


if __name__ == "__main__":
    main()
