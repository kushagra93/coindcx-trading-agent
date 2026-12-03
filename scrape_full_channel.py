#!/usr/bin/env python3
"""Scrape ALL messages from @hotrightn channel and extract token calls"""
import subprocess, re, json, sys, csv, time
from concurrent.futures import ThreadPoolExecutor, as_completed

CHANNEL = "hotrightn"
MAX_ID = 19510  # Latest known ID
BATCH_SIZE = 20  # Telegram returns 20 per page

def fetch_page(before_id):
    """Fetch a page of messages"""
    try:
        r = subprocess.run(
            ["curl", "-s", f"https://t.me/s/{CHANNEL}?before={before_id}"],
            capture_output=True, text=True, timeout=15
        )
        return before_id, r.stdout
    except:
        return before_id, ""

def extract_tokens_from_html(html):
    """Extract all token mentions from a page of HTML"""
    tokens = []

    # Find message blocks with dates
    # Each message has data-post and datetime
    msg_pattern = r'data-post="hotrightn/(\d+)".*?datetime="(\d{4}-\d{2}-\d{2}T[\d:]+[^"]*)".*?tgme_widget_message_text[^>]*>(.*?)</div>'

    for match in re.finditer(msg_pattern, html, re.DOTALL):
        msg_id, datetime_str, text = match.groups()
        # Clean HTML tags
        text = re.sub(r'<[^>]+>', ' ', text)
        text = re.sub(r'&amp;', '&', text)
        text = re.sub(r'&lt;', '<', text)
        text = re.sub(r'&gt;', '>', text)
        text = re.sub(r'&#\d+;', '', text)
        text = re.sub(r'\s+', ' ', text)

        # Extract tokens from various message formats

        # Format 1 (new): "🔴 SYMBOL [RISK] — Name" with 📋 CA
        blocks = text.split('┈┈┈┈')
        for block in blocks:
            # Try new format
            sym_match = re.search(r'[🔴🟡🟢⚠️]\s*(\S+)\s*\[.*?\]\s*[—–-]\s*(.+?)(?:\s*📌|\s*💵)', block)
            if not sym_match:
                # Try: "🔴 SYMBOL — Name" without risk tag
                sym_match = re.search(r'[🔴🟡🟢⚠️]\s*(\S+)\s*[—–-]\s*(.+?)(?:\s*📌|\s*💵)', block)

            price_match = re.search(r'\$([\d.]+(?:e[+-]?\d+)?)', block)
            ca_match = re.search(r'📋\s*([A-Za-z0-9]{20,50})', block)

            # Also try old format: "Contract: ADDRESS" or just a long alphanumeric string after price
            if not ca_match:
                ca_match = re.search(r'(?:CA|Contract|Address)[\s:]*([A-Za-z0-9]{30,50})', block)
            if not ca_match:
                # Look for standalone Solana addresses (base58, 32-44 chars)
                ca_match = re.search(r'`([A-Za-z0-9]{30,50})`', block)

            if sym_match and price_match:
                symbol = sym_match.group(1).strip()
                name = sym_match.group(2).strip()
                price = float(price_match.group(1))
                ca = ca_match.group(1) if ca_match else ""

                change_match = re.search(r'\(([\+\-]?[\d,.]+)%', block)
                change = float(change_match.group(1).replace(',', '')) if change_match else 0

                tokens.append({
                    "msg_id": int(msg_id),
                    "datetime": datetime_str,
                    "symbol": symbol,
                    "name": name,
                    "price": price,
                    "ca": ca,
                    "change24h": change,
                })

        # Format 2 (old v1): "🔥 *Hot Token Alert*" with symbol, price, CA
        if "Hot Token Alert" in text or "Token Alert" in text:
            sym_match = re.search(r'\*(\w+)\*\s*[—–-]', text)
            price_match = re.search(r'Price:\s*\*?\$?([\d.]+)', text)
            ca_match = re.search(r'(?:📋|CA|Contract|`)\s*([A-Za-z0-9]{30,50})', text)

            if sym_match and price_match:
                tokens.append({
                    "msg_id": int(msg_id),
                    "datetime": datetime_str,
                    "symbol": sym_match.group(1),
                    "name": "",
                    "price": float(price_match.group(1)),
                    "ca": ca_match.group(1) if ca_match else "",
                    "change24h": 0,
                })

        # Format 3 (summary): "🥇 🟡 SYMBOL — Name" with price and CA
        for rank_match in re.finditer(r'(?:🥇|🥈|🥉|\d\.)\s*[🔴🟡🟢⚠️]\s*(\w+)\s*[—–-]\s*(.+?)(?:\s*💵)', text):
            sym = rank_match.group(1)
            nm = rank_match.group(2).strip()
            # Find price after this match
            after = text[rank_match.end():]
            p_match = re.search(r'\$([\d.]+)', after[:200])
            c_match = re.search(r'📋\s*([A-Za-z0-9]{30,50})', after[:500])
            if not c_match:
                c_match = re.search(r'([A-Za-z0-9]{30,50}pump)', after[:500])
            if p_match:
                tokens.append({
                    "msg_id": int(msg_id),
                    "datetime": datetime_str,
                    "symbol": sym,
                    "name": nm,
                    "price": float(p_match.group(1)),
                    "ca": c_match.group(1) if c_match else "",
                    "change24h": 0,
                })

    return tokens

def main():
    print("🔍 Scraping ALL messages from @hotrightn...", file=sys.stderr)

    # Generate all page IDs to fetch (every 20 IDs from 80 to MAX_ID)
    page_ids = list(range(MAX_ID + 20, 80, -20))
    print(f"   {len(page_ids)} pages to fetch...", file=sys.stderr)

    all_tokens = []

    # Fetch pages in parallel (10 at a time to avoid rate limiting)
    with ThreadPoolExecutor(max_workers=10) as executor:
        futures = {executor.submit(fetch_page, pid): pid for pid in page_ids}
        done = 0
        for future in as_completed(futures):
            done += 1
            if done % 50 == 0:
                print(f"   Processed {done}/{len(page_ids)} pages...", file=sys.stderr)
            before_id, html = future.result()
            if html:
                tokens = extract_tokens_from_html(html)
                all_tokens.extend(tokens)

    print(f"   Total token mentions extracted: {len(all_tokens)}", file=sys.stderr)

    # Deduplicate by CA — keep first mention (earliest alert)
    token_map = {}  # ca -> first mention + all prices
    for t in sorted(all_tokens, key=lambda x: x["msg_id"]):
        ca = t["ca"]
        if not ca:
            continue
        if ca not in token_map:
            token_map[ca] = {
                "symbol": t["symbol"],
                "name": t["name"],
                "ca": ca,
                "firstPrice": t["price"],
                "firstTime": t["datetime"],
                "firstMsgId": t["msg_id"],
                "allPrices": [],
                "maxPrice": t["price"],
                "maxTime": t["datetime"],
                "mentions": 0,
                "change24h": t["change24h"],
            }
        entry = token_map[ca]
        entry["mentions"] += 1
        entry["allPrices"].append({"price": t["price"], "time": t["datetime"]})
        if t["price"] > entry["maxPrice"]:
            entry["maxPrice"] = t["price"]
            entry["maxTime"] = t["datetime"]

    tokens_list = sorted(token_map.values(), key=lambda x: x["firstMsgId"])

    print(f"   Unique tokens with CA: {len(tokens_list)}", file=sys.stderr)
    print(f"   Date range: {tokens_list[0]['firstTime'] if tokens_list else '?'} to {tokens_list[-1]['firstTime'] if tokens_list else '?'}", file=sys.stderr)

    # Now fetch current prices
    print(f"\n📈 Fetching current prices for {len(tokens_list)} tokens...", file=sys.stderr)

    results = []
    for i, t in enumerate(tokens_list):
        if i % 5 == 0:
            print(f"   {i}/{len(tokens_list)}...", file=sys.stderr)
        try:
            r = subprocess.run(
                ["curl", "-s", f"https://api.dexscreener.com/tokens/v1/solana/{t['ca']}"],
                capture_output=True, text=True, timeout=10
            )
            pairs = json.loads(r.stdout)
            if isinstance(pairs, list) and pairs:
                best = sorted(pairs, key=lambda p: p.get("volume",{}).get("h24",0), reverse=True)[0]
                cp = float(best.get("priceUsd", 0))
            else:
                cp = 0
        except:
            cp = 0

        ap = t["firstPrice"]
        ath = max(t["maxPrice"], cp)
        pnl = ((cp - ap) / ap * 100) if ap > 0 and cp > 0 else -100
        ath_pnl = ((ath - ap) / ap * 100) if ap > 0 else 0

        results.append({
            **t,
            "currentPrice": cp,
            "pnl": pnl,
            "ath": ath,
            "athPnl": ath_pnl,
            "win": cp > ap,
        })

        # Rate limit DexScreener
        if i % 10 == 9:
            time.sleep(1)

    # Sort by first alert time
    results.sort(key=lambda r: r["firstMsgId"])

    # Print report
    wins = sum(1 for r in results if r["win"])
    total = len(results)
    avg_pnl = sum(r["pnl"] for r in results) / total if total else 0
    avg_ath = sum(r["athPnl"] for r in results) / total if total else 0

    def fmt(n):
        if n >= 1e6: return f"${n/1e6:.1f}M"
        if n >= 1e3: return f"${n/1e3:.0f}K"
        if n >= 1: return f"${n:.2f}"
        if n >= 0.01: return f"${n:.4f}"
        if n >= 0.0001: return f"${n:.6f}"
        if n > 0: return f"${n:.8f}"
        return "$0"

    print()
    print("=" * 120)
    print("🔥 HOT RIGHT NOW — COMPLETE 10-DAY CALL ANALYSIS")
    print(f"   Channel: @hotrightn | Period: {results[0]['firstTime'][:10] if results else '?'} to {results[-1]['firstTime'][:10] if results else '?'} | Tokens: {total}")
    print("=" * 120)
    print()
    print(f"{'#':<4} {'Token':<14} {'Alert Price':<14} {'First Alert':<22} {'ATH':<14} {'ATH%':>8} {'Current':>14} {'P&L':>10} {'Status':<6} {'Mentions':>8}")
    print("-" * 120)

    for i, r in enumerate(results, 1):
        status = "✅" if r["win"] else "❌"
        dt = r["firstTime"][:16].replace("T", " ")
        print(f"{i:<4} {r['symbol']:<14} {fmt(r['firstPrice']):<14} {dt:<22} {fmt(r['ath']):<14} {r['athPnl']:>+7.0f}% {fmt(r['currentPrice']):>14} {r['pnl']:>+9.1f}% {status:<6} {r['mentions']:>8}")

    print("-" * 120)
    print()
    print("📊 PERFORMANCE SUMMARY")
    print(f"   Total unique tokens:     {total}")
    print(f"   Currently profitable:    {wins}/{total} ({wins/total*100:.0f}%)" if total else "")
    print(f"   Average P&L (current):   {avg_pnl:+.1f}%")
    print(f"   Average ATH gain:        {avg_ath:+.1f}%")
    if results:
        best_ath = max(results, key=lambda r: r["athPnl"])
        worst = min(results, key=lambda r: r["pnl"])
        print(f"   Best ATH:                {best_ath['symbol']} — {best_ath['athPnl']:+.0f}%")
        print(f"   Worst current:           {worst['symbol']} — {worst['pnl']:+.1f}%")

    # Save CSV
    csv_path = "/Users/kushagrasingh/Development/coindcx-trading-agent/call_analysis_10days.csv"
    with open(csv_path, "w", newline="") as f:
        w = csv.writer(f)
        w.writerow(["#", "Token", "Name", "Contract Address", "First Alert Time", "Alert Price",
                    "24h% at Alert", "Channel ATH", "ATH%", "Current Price", "P&L%", "Status", "Mentions"])
        for i, r in enumerate(results, 1):
            w.writerow([i, r["symbol"], r["name"], r["ca"], r["firstTime"],
                        r["firstPrice"], f"+{r['change24h']}%", r["ath"],
                        f"{r['athPnl']:+.1f}%", r["currentPrice"],
                        f"{r['pnl']:+.1f}%", "WIN" if r["win"] else "LOSS", r["mentions"]])

    print(f"\n📁 Full CSV: {csv_path}")

if __name__ == "__main__":
    main()
