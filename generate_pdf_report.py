#!/usr/bin/env python3
"""Generate professional PDF report for Hot Right Now call analysis"""
import csv
from reportlab.lib.pagesizes import A4
from reportlab.lib.units import inch, mm
from reportlab.lib.colors import HexColor, white, black
from reportlab.lib.styles import ParagraphStyle
from reportlab.lib.enums import TA_LEFT, TA_CENTER, TA_RIGHT
from reportlab.platypus import (SimpleDocTemplate, Paragraph, Spacer, Table, TableStyle,
                                 PageBreak, HRFlowable)
from reportlab.pdfgen import canvas as pdfcanvas

# Colors
DARK = HexColor("#0F172A")
SLATE = HexColor("#334155")
MUTED = HexColor("#64748B")
LIGHT_BG = HexColor("#F8FAFC")
GREEN = HexColor("#166534")
GREEN_BG = HexColor("#DCFCE7")
RED = HexColor("#991B1B")
RED_BG = HexColor("#FEE2E2")
AMBER = HexColor("#92400E")
AMBER_BG = HexColor("#FEF3C7")
BLUE = HexColor("#1E40AF")
BLUE_BG = HexColor("#DBEAFE")
SECTION_BG = HexColor("#E2E8F0")
ACCENT = HexColor("#6366F1")

# Styles
sTitle = ParagraphStyle("Title", fontName="Helvetica-Bold", fontSize=22, textColor=DARK, spaceAfter=4, leading=26)
sSubtitle = ParagraphStyle("Subtitle", fontName="Helvetica", fontSize=11, textColor=MUTED, spaceAfter=20)
sH1 = ParagraphStyle("H1", fontName="Helvetica-Bold", fontSize=15, textColor=DARK, spaceBefore=20, spaceAfter=8, leading=18)
sH2 = ParagraphStyle("H2", fontName="Helvetica-Bold", fontSize=12, textColor=SLATE, spaceBefore=14, spaceAfter=6, leading=15)
sBody = ParagraphStyle("Body", fontName="Helvetica", fontSize=10, textColor=DARK, spaceAfter=4, leading=14)
sBold = ParagraphStyle("Bold", fontName="Helvetica-Bold", fontSize=10, textColor=DARK, spaceAfter=4, leading=14)
sMuted = ParagraphStyle("Muted", fontName="Helvetica", fontSize=9, textColor=MUTED, spaceAfter=3, leading=12)
sGreen = ParagraphStyle("Green", fontName="Helvetica-Bold", fontSize=10, textColor=GREEN, spaceAfter=4, leading=14)
sRed = ParagraphStyle("Red", fontName="Helvetica-Bold", fontSize=10, textColor=RED, spaceAfter=4, leading=14)
sAmber = ParagraphStyle("Amber", fontName="Helvetica-Bold", fontSize=10, textColor=AMBER, spaceAfter=4, leading=14)
sStat = ParagraphStyle("Stat", fontName="Helvetica-Bold", fontSize=24, textColor=DARK, alignment=TA_CENTER, leading=28)
sStatLabel = ParagraphStyle("StatLabel", fontName="Helvetica", fontSize=9, textColor=MUTED, alignment=TA_CENTER, leading=12)

# Load data
rows = []
with open("/Users/kushagrasingh/Development/coindcx-trading-agent/call_analysis_10days.csv") as f:
    for r in csv.DictReader(f):
        r["_ap"] = float(r["Alert Price"])
        r["_cp"] = float(r["Current"])
        r["_ath"] = float(r["Channel ATH"])
        r["_pnl"] = float(r["P&L%"].replace("%","").replace("+",""))
        r["_athpct"] = float(r["ATH%"].replace("%","").replace("+",""))
        r["_change24h"] = float(r["24h%"].replace("%","").replace("+",""))
        r["_mentions"] = int(r["Mentions"])
        r["_date"] = r["First Alert"][:10]
        rows.append(r)

total = len(rows)
wins = [r for r in rows if r["Status"] == "WIN"]
losses = [r for r in rows if r["Status"] == "LOSS"]
avg_pnl = sum(r["_pnl"] for r in rows) / total
avg_ath = sum(r["_athpct"] for r in rows) / total

def fmt_pct(v):
    return f"+{v:.0f}%" if v >= 0 else f"{v:.0f}%"

def fmt_price(v):
    if v >= 1: return f"${v:.4f}"
    if v >= 0.0001: return f"${v:.6f}"
    if v > 0: return f"${v:.8f}"
    return "$0"

# Build PDF
story = []
OUT = "/Users/kushagrasingh/Development/coindcx-trading-agent/Hot_Right_Now_Performance_Report.pdf"

def add_section_bar(text):
    story.append(Spacer(1, 10))
    t = Table([[Paragraph(text, ParagraphStyle("SH", fontName="Helvetica-Bold", fontSize=12, textColor=DARK))]],
              colWidths=[480])
    t.setStyle(TableStyle([("BACKGROUND", (0,0), (-1,-1), SECTION_BG), ("LEFTPADDING", (0,0), (-1,-1), 10),
                           ("TOPPADDING", (0,0), (-1,-1), 6), ("BOTTOMPADDING", (0,0), (-1,-1), 6),
                           ("ROUNDEDCORNERS", [4,4,4,4])]))
    story.append(t)
    story.append(Spacer(1, 8))

def stat_box(label, value, color=DARK):
    return Table(
        [[Paragraph(str(value), ParagraphStyle("SV", fontName="Helvetica-Bold", fontSize=20, textColor=color, alignment=TA_CENTER))],
         [Paragraph(label, ParagraphStyle("SL", fontName="Helvetica", fontSize=8, textColor=MUTED, alignment=TA_CENTER))]],
        colWidths=[110], rowHeights=[30, 16])

# ─── PAGE 1: COVER + KEY METRICS ───
story.append(Spacer(1, 40))
story.append(Paragraph("HOT RIGHT NOW", sTitle))
story.append(Paragraph("Performance Analysis Report", ParagraphStyle("Sub2", fontName="Helvetica", fontSize=14, textColor=SLATE, spaceAfter=6)))
story.append(Spacer(1, 6))
story.append(HRFlowable(width="100%", thickness=2, color=ACCENT))
story.append(Spacer(1, 10))
story.append(Paragraph(f"102 tokens  ·  10 days  ·  March 24 – April 2, 2026  ·  @hotrightn", sMuted))
story.append(Paragraph("Channel: Hotrightnow coins | Data: DexScreener API | Audit: RugCheck", sMuted))
story.append(Spacer(1, 30))

# Key metrics boxes
metrics_table = Table(
    [[stat_box("WIN RATE", f"{len(wins)/total*100:.0f}%", RED),
      stat_box("AVG P&L NOW", f"{avg_pnl:+.0f}%", RED),
      stat_box("AVG ATH GAIN", f"+{avg_ath:.0f}%", GREEN),
      stat_box("PROFIT GAP", f"{avg_ath - avg_pnl:.0f}%", AMBER)]],
    colWidths=[120, 120, 120, 120])
metrics_table.setStyle(TableStyle([
    ("BACKGROUND", (0,0), (0,0), RED_BG), ("BACKGROUND", (1,0), (1,0), RED_BG),
    ("BACKGROUND", (2,0), (2,0), GREEN_BG), ("BACKGROUND", (3,0), (3,0), AMBER_BG),
    ("ROUNDEDCORNERS", [6,6,6,6]), ("LEFTPADDING", (0,0), (-1,-1), 4),
    ("RIGHTPADDING", (0,0), (-1,-1), 4), ("VALIGN", (0,0), (-1,-1), "MIDDLE"),
]))
story.append(metrics_table)
story.append(Spacer(1, 20))

story.append(Paragraph("The bot identifies tokens with strong momentum — average peak gain of +163% after alert. "
    "But without exit signals, users hold through the crash and end up at -56% on average. "
    "The 219% gap between peak and current represents pure timing failure, not bad token selection.", sBody))
story.append(Spacer(1, 10))

# ─── TOP WINNERS TABLE ───
add_section_bar("TOP 5 WINNERS")
winner_data = [["#", "Token", "Alert Price", "Max Gain", "Current P&L", "Alert Date"]]
for j, r in enumerate(sorted(wins, key=lambda x: x["_pnl"], reverse=True)[:5], 1):
    winner_data.append([str(j), r["Token"], fmt_price(r["_ap"]),
                        fmt_pct(r["_athpct"]), fmt_pct(r["_pnl"]), r["_date"][5:]])
wt = Table(winner_data, colWidths=[25, 80, 90, 80, 80, 70])
wt.setStyle(TableStyle([
    ("BACKGROUND", (0,0), (-1,0), HexColor("#166534")), ("TEXTCOLOR", (0,0), (-1,0), white),
    ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("FONTSIZE", (0,0), (-1,-1), 9),
    ("FONTNAME", (0,1), (-1,-1), "Helvetica"),
    ("BACKGROUND", (0,1), (-1,-1), GREEN_BG), ("TEXTCOLOR", (0,1), (-1,-1), GREEN),
    ("GRID", (0,0), (-1,-1), 0.5, HexColor("#BBF7D0")),
    ("TOPPADDING", (0,0), (-1,-1), 4), ("BOTTOMPADDING", (0,0), (-1,-1), 4),
    ("ALIGN", (2,0), (-1,-1), "RIGHT"),
]))
story.append(wt)

# ─── TOP LOSERS TABLE ───
add_section_bar("TOP 5 WORST CALLS")
loser_data = [["#", "Token", "Alert Price", "Max Gain", "Current P&L", "Alert Date"]]
worst = sorted(rows, key=lambda x: x["_pnl"])[:5]
for j, r in enumerate(worst, 1):
    loser_data.append([str(j), r["Token"], fmt_price(r["_ap"]),
                       fmt_pct(r["_athpct"]), fmt_pct(r["_pnl"]), r["_date"][5:]])
lt = Table(loser_data, colWidths=[25, 80, 90, 80, 80, 70])
lt.setStyle(TableStyle([
    ("BACKGROUND", (0,0), (-1,0), HexColor("#991B1B")), ("TEXTCOLOR", (0,0), (-1,0), white),
    ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("FONTSIZE", (0,0), (-1,-1), 9),
    ("FONTNAME", (0,1), (-1,-1), "Helvetica"),
    ("BACKGROUND", (0,1), (-1,-1), RED_BG), ("TEXTCOLOR", (0,1), (-1,-1), RED),
    ("GRID", (0,0), (-1,-1), 0.5, HexColor("#FECACA")),
    ("TOPPADDING", (0,0), (-1,-1), 4), ("BOTTOMPADDING", (0,0), (-1,-1), 4),
    ("ALIGN", (2,0), (-1,-1), "RIGHT"),
]))
story.append(lt)

story.append(PageBreak())

# ─── PAGE 2: DEEP INSIGHTS ───
story.append(Paragraph("DEEP INSIGHTS", sTitle))
story.append(HRFlowable(width="100%", thickness=2, color=ACCENT))
story.append(Spacer(1, 12))

# Insight 1: Alert Threshold
add_section_bar("1. THE EARLIER YOU ALERT, THE BETTER THE OUTCOME")
story.append(Paragraph("Win rate by how much the token had already pumped when we alerted:", sBody))
story.append(Spacer(1, 6))

threshold_data = [["24h Change at Alert", "Tokens", "Win Rate", "Avg P&L"]]
for label, items in [("100-200%", [r for r in rows if 100 <= r["_change24h"] < 200]),
                     ("200-500%", [r for r in rows if 200 <= r["_change24h"] < 500]),
                     ("500-1000%", [r for r in rows if 500 <= r["_change24h"] < 1000]),
                     ("1000%+", [r for r in rows if r["_change24h"] >= 1000])]:
    if not items: continue
    w2 = sum(1 for i in items if i["Status"] == "WIN")
    avg = sum(i["_pnl"] for i in items) / len(items)
    threshold_data.append([label, str(len(items)), f"{w2/len(items)*100:.0f}%", fmt_pct(avg)])

tt = Table(threshold_data, colWidths=[120, 60, 80, 80])
colors_list = [GREEN_BG, AMBER_BG, RED_BG, RED_BG]
tt.setStyle(TableStyle([
    ("BACKGROUND", (0,0), (-1,0), DARK), ("TEXTCOLOR", (0,0), (-1,0), white),
    ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("FONTSIZE", (0,0), (-1,-1), 9),
    ("FONTNAME", (0,1), (-1,-1), "Helvetica"),
    ("GRID", (0,0), (-1,-1), 0.5, HexColor("#E2E8F0")),
    ("TOPPADDING", (0,0), (-1,-1), 5), ("BOTTOMPADDING", (0,0), (-1,-1), 5),
    ("ALIGN", (1,0), (-1,-1), "CENTER"),
] + [("BACKGROUND", (0,i+1), (-1,i+1), colors_list[min(i, len(colors_list)-1)]) for i in range(len(threshold_data)-1)]))
story.append(tt)
story.append(Spacer(1, 6))
story.append(Paragraph("<b>Tokens alerted at +100-200% have 2.5x better win rate</b> and 3x less drawdown "
    "than tokens alerted at +1000%+. The sweet spot is catching tokens early in their pump.", sBold))

# Insight 2: Conviction
add_section_bar("2. BOT CONVICTION PREDICTS SUCCESS")
story.append(Paragraph("Tokens the bot mentions repeatedly across multiple alert cycles perform dramatically better:", sBody))
story.append(Spacer(1, 6))

conv_data = [["Mention Count", "Tokens", "Win Rate", "Avg P&L", "Avg ATH"]]
for label, lo, hi in [("1-5", 1, 5), ("6-50", 6, 50), ("50-200", 50, 200), ("200+", 200, 99999)]:
    items = [r for r in rows if lo <= r["_mentions"] <= hi]
    if not items: continue
    w2 = sum(1 for i in items if i["Status"] == "WIN")
    avg = sum(i["_pnl"] for i in items) / len(items)
    avg_a = sum(i["_athpct"] for i in items) / len(items)
    conv_data.append([label, str(len(items)), f"{w2/len(items)*100:.0f}%", fmt_pct(avg), fmt_pct(avg_a)])

ct = Table(conv_data, colWidths=[100, 55, 70, 70, 70])
ct.setStyle(TableStyle([
    ("BACKGROUND", (0,0), (-1,0), DARK), ("TEXTCOLOR", (0,0), (-1,0), white),
    ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("FONTSIZE", (0,0), (-1,-1), 9),
    ("FONTNAME", (0,1), (-1,-1), "Helvetica"),
    ("GRID", (0,0), (-1,-1), 0.5, HexColor("#E2E8F0")),
    ("TOPPADDING", (0,0), (-1,-1), 5), ("BOTTOMPADDING", (0,0), (-1,-1), 5),
    ("ALIGN", (1,0), (-1,-1), "CENTER"),
    ("BACKGROUND", (0,1), (-1,1), RED_BG), ("BACKGROUND", (0,2), (-1,2), RED_BG),
    ("BACKGROUND", (0,3), (-1,3), AMBER_BG), ("BACKGROUND", (0,4), (-1,4), GREEN_BG),
]))
story.append(ct)
story.append(Spacer(1, 6))
story.append(Paragraph("<b>200+ mention tokens have 19% win rate vs 3% for low-mention tokens</b> — "
    "a 6x improvement. High-mention tokens also have +338% avg ATH vs +9% for single-mention tokens.", sBold))

# Insight 3: Time of day
add_section_bar("3. TIMING: WHEN TO TRADE")
story.append(Spacer(1, 4))
time_data = [["Time (UTC)", "IST Equiv.", "Tokens", "Win Rate", "Avg P&L"]]
for r_item in rows:
    try:
        from datetime import datetime
        dt = datetime.fromisoformat(r_item["First Alert"][:19])
        r_item["_hour"] = dt.hour
    except: r_item["_hour"] = 0

for label, ist, lo, hi in [("0-6 UTC", "5:30-11:30 AM", 0, 6), ("6-12 UTC", "11:30 AM-5:30 PM", 6, 12),
                            ("12-18 UTC", "5:30-11:30 PM", 12, 18), ("18-24 UTC", "11:30 PM-5:30 AM", 18, 24)]:
    items = [r for r in rows if lo <= r["_hour"] < hi]
    if not items: continue
    w2 = sum(1 for i in items if i["Status"] == "WIN")
    avg = sum(i["_pnl"] for i in items) / len(items)
    time_data.append([label, ist, str(len(items)), f"{w2/len(items)*100:.0f}%", fmt_pct(avg)])

tmt = Table(time_data, colWidths=[80, 120, 55, 70, 70])
tmt.setStyle(TableStyle([
    ("BACKGROUND", (0,0), (-1,0), DARK), ("TEXTCOLOR", (0,0), (-1,0), white),
    ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("FONTSIZE", (0,0), (-1,-1), 9),
    ("FONTNAME", (0,1), (-1,-1), "Helvetica"),
    ("GRID", (0,0), (-1,-1), 0.5, HexColor("#E2E8F0")),
    ("TOPPADDING", (0,0), (-1,-1), 5), ("BOTTOMPADDING", (0,0), (-1,-1), 5),
    ("ALIGN", (2,0), (-1,-1), "CENTER"),
    ("BACKGROUND", (0,1), (-1,1), GREEN_BG),
]))
story.append(tmt)
story.append(Spacer(1, 6))
story.append(Paragraph("<b>Early morning IST (0-6 UTC) is the only time bucket with positive avg P&L (+1%).</b> "
    "These alerts catch US-driven pumps when Asian traders discover them fresh.", sBold))

# Insight 4: The dump pattern
add_section_bar("4. THE DUMP PATTERN — 56% OF WINS TURN TO LOSSES")
turned = sum(1 for r in rows if r["_athpct"] > 20 and r["_pnl"] < -20)
story.append(Paragraph(f"<b>{turned} out of {total} tokens (56%)</b> peaked above +20% after our alert "
    "but are now sitting at -20% or worse. These were all profitable at some point — "
    "users could have made money but didn't know when to exit.", sBody))
story.append(Spacer(1, 6))
story.append(Paragraph("Notable missed exits:", sH2))
missed = [("$SATOSHI", "+1,148%", "-97.5%"), ("audiboob", "+1,208%", "-97.8%"),
          ("RAGE", "+804%", "-96.2%"), ("$KHARG", "+981%", "-95.2%"), ("pixelboob", "+636%", "-97.3%")]
for sym, peak, now in missed:
    story.append(Paragraph(f"<b>{sym}</b> — peaked {peak} after alert, now {now}", sRed))
story.append(Spacer(1, 6))
story.append(Paragraph("If users had set a simple 3x take-profit on ALL of these, "
    "they would have exited profitably every single time.", sBold))

story.append(PageBreak())

# ─── PAGE 3: RECOMMENDATIONS ───
story.append(Paragraph("PROFIT MAXIMIZATION ROADMAP", sTitle))
story.append(HRFlowable(width="100%", thickness=2, color=ACCENT))
story.append(Spacer(1, 16))

recs = [
    ("1", "ADD TAKE-PROFIT ALERTS", "HIGH",
     "Alert at +100% ('2x!'), +300% ('4x!'), and -30% from peak ('momentum fading'). "
     "This alone could turn avg returns from -56% to +50% based on ATH data."),
    ("2", "ALERT EARLIER", "HIGH",
     "Lower threshold from +100% to +50% 24h change. Tokens caught at 100-200% "
     "have 2.5x better win rate than those caught at 1000%+."),
    ("3", "ADD CONVICTION SCORE", "HIGH",
     "Show mention count as conviction signal. 200+ mention tokens have 19% win rate "
     "vs 3% for low-mention. Label as 'High/Medium/Low conviction'."),
    ("4", "MINIMUM MCAP FILTER", "MEDIUM",
     "Require MCap > $100K and price > $0.001. Tokens in the $0.001-$0.01 range "
     "have 22% win rate vs 9% for ultra-micro-caps."),
    ("5", "MARKET TEMPERATURE", "MEDIUM",
     "Reduce alerts during cold streaks (5+ consecutive losers). Mar 29-30 had "
     "31 alerts with 0 winners — erodes user trust."),
    ("6", "OPTIMIZE TIMING", "MEDIUM",
     "Weight alert frequency toward 0-6 UTC (IST morning). These have the only "
     "positive avg P&L across all time buckets."),
    ("7", "LIQUIDITY FILTER", "LOW",
     "Require min $30K liquidity. Low-liq tokens can't be sold without massive "
     "slippage, turning paper gains into real losses."),
]

for num, title, impact, desc in recs:
    impact_color = GREEN if impact == "HIGH" else AMBER if impact == "MEDIUM" else MUTED
    impact_bg = GREEN_BG if impact == "HIGH" else AMBER_BG if impact == "MEDIUM" else LIGHT_BG

    rec_table = Table(
        [[Paragraph(f"<b>{num}. {title}</b>", ParagraphStyle("RT", fontName="Helvetica-Bold", fontSize=11, textColor=DARK)),
          Paragraph(f"<b>{impact}</b>", ParagraphStyle("RI", fontName="Helvetica-Bold", fontSize=9, textColor=impact_color, alignment=TA_CENTER))]],
        colWidths=[390, 70])
    rec_table.setStyle(TableStyle([
        ("BACKGROUND", (1,0), (1,0), impact_bg),
        ("ROUNDEDCORNERS", [0,0,4,4]),
        ("VALIGN", (0,0), (-1,-1), "MIDDLE"),
        ("TOPPADDING", (0,0), (-1,-1), 4), ("BOTTOMPADDING", (0,0), (-1,-1), 4),
    ]))
    story.append(rec_table)
    story.append(Paragraph(desc, sBody))
    story.append(Spacer(1, 8))

# Projected impact
story.append(Spacer(1, 10))
add_section_bar("PROJECTED IMPACT IF ALL CHANGES IMPLEMENTED")
story.append(Spacer(1, 6))

proj_data = [["Metric", "Current", "Projected"],
             ["Win Rate", "12%", "25-35%"],
             ["Avg P&L", "-56%", "+20-50%"],
             ["Avg ATH Gain", "+163%", "+200-300%"],
             ["Tokens/Day", "~10", "4-6 (quality over quantity)"],
             ["User Trust", "Low", "High"]]
pt = Table(proj_data, colWidths=[160, 100, 160])
pt.setStyle(TableStyle([
    ("BACKGROUND", (0,0), (-1,0), ACCENT), ("TEXTCOLOR", (0,0), (-1,0), white),
    ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("FONTSIZE", (0,0), (-1,-1), 10),
    ("FONTNAME", (0,1), (-1,-1), "Helvetica"),
    ("BACKGROUND", (1,1), (1,-1), RED_BG), ("BACKGROUND", (2,1), (2,-1), GREEN_BG),
    ("TEXTCOLOR", (1,1), (1,-1), RED), ("TEXTCOLOR", (2,1), (2,-1), GREEN),
    ("GRID", (0,0), (-1,-1), 0.5, HexColor("#E2E8F0")),
    ("TOPPADDING", (0,0), (-1,-1), 6), ("BOTTOMPADDING", (0,0), (-1,-1), 6),
    ("ALIGN", (1,0), (-1,-1), "CENTER"),
]))
story.append(pt)
story.append(Spacer(1, 14))
story.append(Paragraph("<b>The bot already finds tokens that pump +163% on average. The problem isn't "
    "discovery — it's timing and exit strategy. Fix those two things and this becomes "
    "a genuinely profitable tool for the CoinDCX Web3 community.</b>", sBold))

story.append(PageBreak())

# ─── PAGE 4: FULL TOKEN TABLE ───
story.append(Paragraph("COMPLETE CALL LOG — ALL 102 TOKENS", sTitle))
story.append(HRFlowable(width="100%", thickness=2, color=ACCENT))
story.append(Spacer(1, 10))

# Split into chunks of ~35 rows per page
all_data = [["#", "Token", "Alert $", "Date", "ATH%", "Current $", "P&L%", "Status"]]
for i, r in enumerate(sorted(rows, key=lambda x: x["_date"]), 1):
    all_data.append([
        str(i), r["Token"][:12], fmt_price(r["_ap"])[:12], r["_date"][5:],
        fmt_pct(r["_athpct"]), fmt_price(r["_cp"])[:12], fmt_pct(r["_pnl"]),
        "WIN" if r["Status"] == "WIN" else "LOSS"
    ])

# Build table styles
style_cmds = [
    ("BACKGROUND", (0,0), (-1,0), DARK), ("TEXTCOLOR", (0,0), (-1,0), white),
    ("FONTNAME", (0,0), (-1,0), "Helvetica-Bold"), ("FONTSIZE", (0,0), (-1,-1), 7),
    ("FONTNAME", (0,1), (-1,-1), "Helvetica"),
    ("GRID", (0,0), (-1,-1), 0.3, HexColor("#E2E8F0")),
    ("TOPPADDING", (0,0), (-1,-1), 3), ("BOTTOMPADDING", (0,0), (-1,-1), 3),
    ("ALIGN", (0,0), (0,-1), "CENTER"), ("ALIGN", (2,0), (-1,-1), "RIGHT"),
]

for i, r in enumerate(rows, 1):
    bg = GREEN_BG if r["Status"] == "WIN" else RED_BG if r["_pnl"] < -50 else AMBER_BG if r["_pnl"] < 0 else LIGHT_BG
    tc = GREEN if r["Status"] == "WIN" else RED
    style_cmds.append(("BACKGROUND", (0,i), (-1,i), bg))
    style_cmds.append(("TEXTCOLOR", (6,i), (7,i), tc))

ft = Table(all_data, colWidths=[22, 65, 68, 42, 48, 68, 50, 35], repeatRows=1)
ft.setStyle(TableStyle(style_cmds))
story.append(ft)

story.append(Spacer(1, 20))
story.append(HRFlowable(width="100%", thickness=1, color=MUTED))
story.append(Spacer(1, 6))
story.append(Paragraph("Generated by Hot Right Now Analysis Engine | Data: @hotrightn, DexScreener API", sMuted))
story.append(Paragraph("This is not financial advice. Past performance does not guarantee future results. DYOR.", sMuted))

# Build
doc = SimpleDocTemplate(OUT, pagesize=A4, topMargin=30, bottomMargin=30, leftMargin=40, rightMargin=40)
doc.build(story)
print(f"PDF saved: {OUT}")
