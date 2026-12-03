#!/usr/bin/env python3
"""Scrape ALL messages from @hotrightn — handles both old and new format"""
import subprocess, re, json, sys, csv, time
from concurrent.futures import ThreadPoolExecutor, as_completed

def fetch_page(before_id):
    try:
        r = subprocess.run(["curl", "-s", f"https://t.me/s/hotrightn?before={before_id}"],
                           capture_output=True, text=True, timeout=15)
        return before_id, r.stdout
    except:
        return before_id, ""

def extract_from_page(html):
    tokens = []
    # Get raw message blocks with their IDs, dates, and FULL HTML (including links)
    # Split by message wrapper
    parts = re.split(r'data-post="hotrightn/(\d+)"', html)

    for j in range(1, len(parts), 2):
        mid = int(parts[j])
        block_html = parts[j + 1] if j + 1 < len(parts) else ""

        # Get datetime
        dt_match = re.search(r'datetime="(\d{4}-\d{2}-\d{2}T[\d:]+[^"]*)"', block_html)
        dt = dt_match.group(1) if dt_match else ""

        # Get message text (clean)
        text_match = re.search(r'class="tgme_widget_message_text[^"]*"[^>]*>(.*?)</div>', block_html, re.DOTALL)
        if not text_match:
            continue
        raw_text = text_match.group(1)

        # Extract CA from links (works for ALL formats)
        ca_from_links = set()
        for link in re.findall(r'href="https://(?:dexscreener\.com/solana|pump\.fun/coin)/([^"]+)"', block_html):
            if len(link) >= 25:
                ca_from_links.add(link)

        # Clean text
        text = re.sub(r'<br\s*/?>', '\n', raw_text)
        text = re.sub(r'<[^>]+>', '', text)
        text = re.sub(r'&#036;', '$', text)
        text = re.sub(r'&amp;', '&', text)
        text = re.sub(r'&[a-z]+;', '', text)
        text = re.sub(r'&#\d+;', '', text)

        # Also get CAs from 📋 line (new format)
        for ca in re.findall(r'📋\s*(\S{25,50})', text):
            ca_from_links.add(ca)

        if not ca_from_links:
            continue

        # NEW FORMAT: multiple tokens per message separated by ┈
        blocks = re.split(r'┈+', text)

        for block in blocks:
            sym_match = re.search(r'(?:🔴|🟡|🟢|⚠️)\s*(\S+)\s*\[.*?\]\s*[—–-]\s*(.+?)(?:\n|📌)', block)
            price_match = re.search(r'💵\s*\$([\d.]+)', block)
            ca_match = re.search(r'📋\s*(\S{25,50})', block)
            change_match = re.search(r'\(([\+\-]?[\d,.]+)%\s*today', block)

            if sym_match and price_match and ca_match:
                tokens.append({
                    "msg_id": mid, "datetime": dt,
                    "symbol": sym_match.group(1).strip(),
                    "name": sym_match.group(2).strip()[:40],
                    "price": float(price_match.group(1)),
                    "ca": ca_match.group(1).strip(),
                    "change24h": float(change_match.group(1).replace(',','')) if change_match else 0,
                })

        # OLD FORMAT: single token per message "🔥 Hot Token Alert"
        if "Hot Token Alert" in text:
            # Symbol is on 2nd non-empty line: "SYMBOL — Name"
            lines = [l.strip() for l in text.split('\n') if l.strip()]
            sym_line = None
            for l in lines:
                if '—' in l or '–' in l:
                    sym_line = l
                    break

            price_match = re.search(r'💵\s*(?:Price:?\s*)?\$([\d.]+)', text)
            change_match = re.search(r'24h:\s*\*?([\+\-]?[\d,.]+)%', text)

            if sym_line and price_match and ca_from_links:
                parts2 = re.split(r'[—–]', sym_line, maxsplit=1)
                symbol = parts2[0].strip()
                name = parts2[1].strip() if len(parts2) > 1 else ""
                ca = list(ca_from_links)[0]  # First CA from links

                tokens.append({
                    "msg_id": mid, "datetime": dt,
                    "symbol": symbol, "name": name[:40],
                    "price": float(price_match.group(1)),
                    "ca": ca,
                    "change24h": float(change_match.group(1).replace(',','')) if change_match else 0,
                })

    return tokens

# Fetch ALL pages
MAX_ID = 22900
page_ids = list(range(MAX_ID + 20, 60, -20))
print(f"Fetching {len(page_ids)} pages...", file=sys.stderr)

all_tokens = []
with ThreadPoolExecutor(max_workers=15) as executor:
    futures = {executor.submit(fetch_page, pid): pid for pid in page_ids}
    done = 0
    for future in as_completed(futures):
        done += 1
        if done % 100 == 0: print(f"  {done}/{len(page_ids)}...", file=sys.stderr)
        _, html = future.result()
        if html: all_tokens.extend(extract_from_page(html))

print(f"Total mentions: {len(all_tokens)}", file=sys.stderr)

# Deduplicate by CA
token_map = {}
for t in sorted(all_tokens, key=lambda x: x["msg_id"]):
    ca = t["ca"]
    if not ca or len(ca) < 25: continue
    if ca not in token_map:
        token_map[ca] = {**t, "maxPrice": t["price"], "mentions": 0, "firstPrice": t["price"]}
    entry = token_map[ca]
    entry["mentions"] += 1
    if t["price"] > entry["maxPrice"]: entry["maxPrice"] = t["price"]

tokens_list = sorted(token_map.values(), key=lambda x: x["msg_id"])
print(f"Unique tokens: {len(tokens_list)}", file=sys.stderr)
if tokens_list:
    print(f"Range: {tokens_list[0]['datetime'][:10]} to {tokens_list[-1]['datetime'][:10]}", file=sys.stderr)

# Fetch current prices
print(f"Fetching prices for {len(tokens_list)} tokens...", file=sys.stderr)
results = []
for i, t in enumerate(tokens_list):
    if i % 20 == 0: print(f"  {i}/{len(tokens_list)}...", file=sys.stderr)
    try:
        r = subprocess.run(["curl", "-s", f"https://api.dexscreener.com/tokens/v1/solana/{t['ca']}"],
                           capture_output=True, text=True, timeout=10)
        pairs = json.loads(r.stdout)
        cp = float(sorted(pairs, key=lambda p: p.get("volume",{}).get("h24",0), reverse=True)[0].get("priceUsd",0)) if isinstance(pairs, list) and pairs else 0
    except: cp = 0
    ap = t["firstPrice"]; ath = max(t["maxPrice"], cp)
    pnl = ((cp - ap) / ap * 100) if ap > 0 and cp > 0 else -100
    ath_pnl = ((ath - ap) / ap * 100) if ap > 0 else 0
    results.append({**t, "currentPrice": cp, "pnl": pnl, "ath": ath, "athPnl": ath_pnl, "win": cp > ap})
    if i % 10 == 9: time.sleep(1)

def fmt(n):
    if n >= 1e6: return f"${n/1e6:.1f}M"
    if n >= 1e3: return f"${n/1e3:.0f}K"
    if n >= 1: return f"${n:.4f}"
    if n >= 0.0001: return f"${n:.6f}"
    if n > 0: return f"${n:.8f}"
    return "$0"

wins = sum(1 for r in results if r["win"]); total = len(results)
print()
print("=" * 120)
print(f"🔥 HOT RIGHT NOW — COMPLETE 10-DAY ANALYSIS ({total} tokens)")
dt0 = results[0]['datetime'][:10] if results else '?'
dt1 = results[-1]['datetime'][:10] if results else '?'
print(f"   @hotrightn | {dt0} to {dt1}")
print("=" * 120)
print(f"{'#':<4} {'Token':<16} {'Alert$':<14} {'Date':<8} {'ATH':<14} {'ATH%':>8} {'Current':>14} {'P&L':>10} {'W':>2} {'#':>3}")
print("-" * 110)
for i, r in enumerate(results, 1):
    d = r["datetime"][5:10] if r["datetime"] else "?"
    w = "✅" if r["win"] else "❌"
    print(f"{i:<4} {r['symbol']:<16} {fmt(r['firstPrice']):<14} {d:<8} {fmt(r['ath']):<14} {r['athPnl']:>+7.0f}% {fmt(r['currentPrice']):>14} {r['pnl']:>+9.1f}% {w:>2} {r['mentions']:>3}")
print("-" * 110)
if total:
    print(f"\n📊 Win: {wins}/{total} ({wins/total*100:.0f}%) | Avg P&L: {sum(r['pnl'] for r in results)/total:+.1f}% | Avg ATH: {sum(r['athPnl'] for r in results)/total:+.1f}%")

# By date breakdown
by_date = {}
for r in results:
    d = r["datetime"][:10] if r["datetime"] else "unknown"
    if d not in by_date: by_date[d] = {"total": 0, "wins": 0, "pnls": []}
    by_date[d]["total"] += 1
    if r["win"]: by_date[d]["wins"] += 1
    by_date[d]["pnls"].append(r["pnl"])

print(f"\n📅 BY DATE:")
for d in sorted(by_date):
    b = by_date[d]
    avg = sum(b["pnls"])/len(b["pnls"])
    print(f"   {d}: {b['total']} tokens, {b['wins']} wins ({b['wins']/b['total']*100:.0f}%), avg P&L: {avg:+.1f}%")

csv_path = "/Users/kushagrasingh/Development/coindcx-trading-agent/call_analysis_10days.csv"
with open(csv_path, "w", newline="") as f:
    w = csv.writer(f)
    w.writerow(["#","Token","Name","CA","First Alert","Alert Price","24h%","Channel ATH","ATH%","Current","P&L%","Status","Mentions"])
    for i, r in enumerate(results, 1):
        w.writerow([i, r["symbol"], r["name"], r["ca"], r["datetime"], r["firstPrice"],
                    f"+{r['change24h']}%", r["ath"], f"{r['athPnl']:+.1f}%", r["currentPrice"],
                    f"{r['pnl']:+.1f}%", "WIN" if r["win"] else "LOSS", r["mentions"]])
print(f"\n📁 CSV: {csv_path}")
