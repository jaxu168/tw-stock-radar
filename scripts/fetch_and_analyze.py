#!/usr/bin/env python3
"""
台股輪動雷達與技術分析 — 資料抓取與運算引擎（零金鑰／零付費 API）
執行環境：GitHub Actions (Python 3.12) 或任何安裝 Python 的電腦
輸出位置：docs/data/latest.json, docs/data/history/YYYY-MM-DD.json, docs/data/stocks/<SYM>.json
"""
from __future__ import annotations

import datetime as dt
import html
import json
import math
import os
import re
import time
from pathlib import Path
from typing import Any

import feedparser
import requests

ROOT = Path(__file__).resolve().parent.parent
CONFIG_PATH = ROOT / "config" / "themes.json"
OUT_DIR = ROOT / "docs" / "data"
HISTORY_DIR = OUT_DIR / "history"
STOCKS_DIR = OUT_DIR / "stocks"

TZ_TW = dt.timezone(dt.timedelta(hours=8))
HEADERS = {
    "User-Agent": (
        "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 "
        "(KHTML, like Gecko) Chrome/128.0.0.0 Safari/537.36"
    ),
    "Accept": "application/json, application/xml, text/xml, */*;q=0.8",
}

POSITIVE_KEYWORDS = [
    "創高", "新高", "大漲", "急單", "爆量", "調升", "上看", "看好", "成長",
    "擴產", "突破", "營收增", "年增", "獲利增", "利多", "買超", "受惠",
    "轉強", "回溫", "訂單", "亮眼", "超預期", "上修", "強勢", "噴出",
    "rally", "surge", "beat", "upgrade", "record", "boom", "growth",
]
NEGATIVE_KEYWORDS = [
    "砍單", "下修", "修正", "重挫", "跌停", "大跌", "衰退", "虧損", "警訊",
    "利空", "賣超", "轉弱", "疲弱", "低迷", "探底", "破底", "保守", "風險",
    "下滑", "年減", "衝擊", "關稅", "制裁", "萎縮", "疑慮", "暴跌",
    "drop", "fall", "cut", "downgrade", "slump", "risk", "miss", "plunge",
]


def safe_slug(symbol: str) -> str:
    return re.sub(r"[^A-Za-z0-9._=-]", "_", symbol.upper())


def strip_html(raw: str, max_len: int = 200) -> str:
    if not raw:
        return ""
    text = html.unescape(raw)
    text = re.sub(r"<[^>]+>", " ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return (text[:max_len] + "...") if len(text) > max_len else text


def load_json_safe(path: Path) -> Any:
    if path.exists():
        try:
            return json.loads(path.read_text(encoding="utf-8"))
        except Exception:
            return None
    return None


def write_json(path: Path, data: Any) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(data, ensure_ascii=False, indent=2), encoding="utf-8")


# -------------------------
# 1. Yahoo Finance OHLCV
# -------------------------
def fetch_yahoo_bars(symbol: str, rng: str = "1y", interval: str = "1d") -> dict[str, Any]:
    url = f"https://query1.finance.yahoo.com/v8/finance/chart/{requests.utils.quote(symbol, safe='')}"
    params = {"range": rng, "interval": interval, "includePrePost": "false"}
    resp = requests.get(url, params=params, headers=HEADERS, timeout=12)
    resp.raise_for_status()
    payload = resp.json()
    results = payload.get("chart", {}).get("result") or []
    if not results:
        raise ValueError(f"Empty Yahoo result for {symbol}")
    res = results[0]
    meta = res.get("meta") or {}
    timestamps = res.get("timestamp") or []
    quote = (res.get("indicators", {}).get("quote") or [{}])[0]
    tz_offset = int(meta.get("gmtoffset") or 0)

    dedup: dict[str, dict[str, Any]] = {}
    for i, ts in enumerate(timestamps):
        o = (quote.get("open") or [None] * len(timestamps))[i]
        h = (quote.get("high") or [None] * len(timestamps))[i]
        l = (quote.get("low") or [None] * len(timestamps))[i]
        c = (quote.get("close") or [None] * len(timestamps))[i]
        if None in (o, h, l, c):
            continue
        v_list = quote.get("volume") or []
        v = int(v_list[i]) if i < len(v_list) and v_list[i] is not None else 0
        date_str = dt.datetime.fromtimestamp(int(ts) + tz_offset, tz=dt.timezone.utc).strftime("%Y-%m-%d")
        dedup[date_str] = {
            "date": date_str,
            "open": round(float(o), 3),
            "high": round(float(h), 3),
            "low": round(float(l), 3),
            "close": round(float(c), 3),
            "volume": v,
        }
    bars = [dedup[k] for k in sorted(dedup.keys())]
    if not bars:
        raise ValueError(f"No valid bars for {symbol}")
    return {
        "symbol": meta.get("symbol") or symbol,
        "currency": meta.get("currency") or "",
        "shortName": meta.get("shortName") or meta.get("longName") or "",
        "bars": bars,
    }


def fetch_stock_with_fallback(symbol: str, rng: str = "1y") -> dict[str, Any]:
    candidates = [symbol]
    if symbol.endswith(".TW"):
        candidates.append(symbol[:-3] + ".TWO")
    elif symbol.endswith(".TWO"):
        candidates.append(symbol[:-4] + ".TW")

    last_err = None
    for cand in candidates:
        try:
            data = fetch_yahoo_bars(cand, rng=rng)
            return data
        except Exception as e:
            last_err = e
            time.sleep(0.25)
    raise RuntimeError(f"Failed to fetch {symbol}: {last_err}")


# -------------------------
# 2. 技術指標運算 (全免費純 Python)
# -------------------------
def calc_sma(values: list[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    total = 0.0
    for i, v in enumerate(values):
        total += v
        if i >= period:
            total -= values[i - period]
        if i >= period - 1:
            out[i] = round(total / period, 3)
    return out


def calc_ema(values: list[float], period: int) -> list[float | None]:
    out: list[float | None] = [None] * len(values)
    if len(values) < period:
        return out
    k = 2.0 / (period + 1)
    sma_init = sum(values[:period]) / period
    out[period - 1] = sma_init
    prev = sma_init
    for i in range(period, len(values)):
        prev = values[i] * k + prev * (1 - k)
        out[i] = prev
    return out


def calc_bollinger(closes: list[float], period: int = 20, mult: float = 2.0) -> dict[str, list[float | None]]:
    mid = calc_sma(closes, period)
    upper: list[float | None] = [None] * len(closes)
    lower: list[float | None] = [None] * len(closes)
    for i in range(period - 1, len(closes)):
        window = closes[i - period + 1 : i + 1]
        m = mid[i]
        assert m is not None
        var = sum((x - m) ** 2 for x in window) / period
        std = math.sqrt(var)
        upper[i] = round(m + mult * std, 3)
        lower[i] = round(m - mult * std, 3)
    return {"upper": upper, "mid": mid, "lower": lower}


def calc_rsi(closes: list[float], period: int = 14) -> list[float | None]:
    out: list[float | None] = [None] * len(closes)
    if len(closes) <= period:
        return out
    gains = []
    losses = []
    for i in range(1, period + 1):
        diff = closes[i] - closes[i - 1]
        gains.append(max(diff, 0.0))
        losses.append(max(-diff, 0.0))
    avg_gain = sum(gains) / period
    avg_loss = sum(losses) / period
    out[period] = 100.0 if avg_loss == 0 else round(100.0 - 100.0 / (1.0 + avg_gain / avg_loss), 2)
    for i in range(period + 1, len(closes)):
        diff = closes[i] - closes[i - 1]
        avg_gain = (avg_gain * (period - 1) + max(diff, 0.0)) / period
        avg_loss = (avg_loss * (period - 1) + max(-diff, 0.0)) / period
        out[i] = 100.0 if avg_loss == 0 else round(100.0 - 100.0 / (1.0 + avg_gain / avg_loss), 2)
    return out


def calc_macd(closes: list[float], fast: int = 12, slow: int = 26, signal: int = 9) -> dict[str, list[float | None]]:
    ema_f = calc_ema(closes, fast)
    ema_s = calc_ema(closes, slow)
    dif: list[float | None] = [None] * len(closes)
    valid_dif: list[float] = []
    valid_idx: list[int] = []
    for i in range(len(closes)):
        if ema_f[i] is not None and ema_s[i] is not None:
            d = ema_f[i] - ema_s[i]
            dif[i] = round(d, 3)
            valid_dif.append(d)
            valid_idx.append(i)
    dea: list[float | None] = [None] * len(closes)
    hist: list[float | None] = [None] * len(closes)
    sig_ema = calc_ema(valid_dif, signal)
    for pos, idx in enumerate(valid_idx):
        if sig_ema[pos] is not None and dif[idx] is not None:
            dea[idx] = round(sig_ema[pos], 3)
            hist[idx] = round(dif[idx] - sig_ema[pos], 3)
    return {"dif": dif, "dea": dea, "hist": hist}


def calc_kd(bars: list[dict[str, Any]], period: int = 9) -> dict[str, list[float | None]]:
    n = len(bars)
    k_out: list[float | None] = [None] * n
    d_out: list[float | None] = [None] * n
    if n < period:
        return {"k": k_out, "d": d_out}
    prev_k = 50.0
    prev_d = 50.0
    for i in range(period - 1, n):
        window = bars[i - period + 1 : i + 1]
        hi = max(b["high"] for b in window)
        lo = min(b["low"] for b in window)
        rsv = 50.0 if hi == lo else ((bars[i]["close"] - lo) / (hi - lo)) * 100.0
        cur_k = (2.0 / 3.0) * prev_k + (1.0 / 3.0) * rsv
        cur_d = (2.0 / 3.0) * prev_d + (1.0 / 3.0) * cur_k
        k_out[i] = round(cur_k, 2)
        d_out[i] = round(cur_d, 2)
        prev_k, prev_d = cur_k, cur_d
    return {"k": k_out, "d": d_out}


def analyze_stock(bars: list[dict[str, Any]], is_fx: bool = False) -> dict[str, Any]:
    closes = [b["close"] for b in bars]
    vols = [b["volume"] for b in bars]
    ma5 = calc_sma(closes, 5)
    ma20 = calc_sma(closes, 20)
    ma60 = calc_sma(closes, 60)
    bb = calc_bollinger(closes, 20, 2.0)
    rsi14 = calc_rsi(closes, 14)
    macd = calc_macd(closes, 12, 26, 9)
    kd = calc_kd(bars, 9)

    last_close = closes[-1]
    prev_close = closes[-2] if len(closes) > 1 else last_close
    chg = round(last_close - prev_close, 3)
    chg_pct = round((chg / prev_close) * 100, 2) if prev_close else 0.0

    def pct_back(days: int) -> float:
        if len(closes) > days and closes[-1 - days]:
            return round(((last_close - closes[-1 - days]) / closes[-1 - days]) * 100, 2)
        return 0.0

    ret_5d = pct_back(5)
    ret_20d = pct_back(20)
    ret_60d = pct_back(60)

    w20 = bars[-20:] if len(bars) >= 20 else bars
    w60 = bars[-60:] if len(bars) >= 60 else bars
    sup_20 = round(min(b["low"] for b in w20), 3)
    res_20 = round(max(b["high"] for b in w20), 3)
    sup_60 = round(min(b["low"] for b in w60), 3)
    res_60 = round(max(b["high"] for b in w60), 3)

    avg_vol_20 = sum(b["volume"] for b in w20) / max(1, len(w20))
    vol_ratio = round(vols[-1] / avg_vol_20, 2) if (avg_vol_20 > 0 and not is_fx) else 1.0

    # 量化多空總評（0-100，基準 50）
    score = 50
    reasons: list[dict[str, str]] = []

    m5, m20, m60 = ma5[-1], ma20[-1], ma60[-1]
    if m5 is not None and m20 is not None and m60 is not None:
        if last_close > m5 > m20 > m60:
            score += 18
            reasons.append({"type": "pos", "text": "短中長均線多頭排列，股價站穩 MA5/20/60 之上"})
        elif last_close < m5 < m20 < m60:
            score -= 18
            reasons.append({"type": "neg", "text": "均線空頭排列，股價位於 MA5/20/60 之下"})
        elif last_close >= m20:
            score += 8
            reasons.append({"type": "pos", "text": "收盤守在月線 (MA20) 之上"})
        else:
            score -= 8
            reasons.append({"type": "neg", "text": "收盤跌破月線 (MA20) 轉弱"})
    elif m20 is not None:
        if last_close >= m20:
            score += 8
            reasons.append({"type": "pos", "text": "收盤站上月線 (MA20)"})
        else:
            score -= 8
            reasons.append({"type": "neg", "text": "收盤跌破月線 (MA20)"})

    h_now = macd["hist"][-1]
    h_prev = macd["hist"][-2] if len(bars) > 1 else None
    if h_now is not None and h_prev is not None:
        if h_now > 0 and h_now >= h_prev:
            score += 12
            reasons.append({"type": "pos", "text": "MACD 柱狀體為正且持續放大，動能偏強"})
        elif h_now > 0:
            score += 5
            reasons.append({"type": "pos", "text": "MACD 維持零軸上方，但紅柱收斂"})
        elif h_now < 0 and h_now > h_prev:
            score += 2
            reasons.append({"type": "neu", "text": "MACD 負柱收斂，跌勢有趨緩跡象"})
        else:
            score -= 10
            reasons.append({"type": "neg", "text": "MACD 柱狀體為負且擴大，動能偏空"})

    r_now = rsi14[-1]
    if r_now is not None:
        if 52 <= r_now <= 70:
            score += 8
            reasons.append({"type": "pos", "text": f"RSI(14)={r_now} 處於健康強勢區"})
        elif r_now > 75:
            score -= 4
            reasons.append({"type": "neu", "text": f"RSI(14)={r_now} 進入超買區，留意短線乖離過大"})
        elif r_now < 30:
            score -= 6
            reasons.append({"type": "neu", "text": f"RSI(14)={r_now} 進入超賣區，弱勢中留意反彈訊號"})
        elif r_now < 45:
            score -= 6
            reasons.append({"type": "neg", "text": f"RSI(14)={r_now} 偏弱"})

    k_now, d_now = kd["k"][-1], kd["d"][-1]
    k_prev, d_prev = (kd["k"][-2], kd["d"][-2]) if len(bars) > 1 else (None, None)
    if None not in (k_now, d_now, k_prev, d_prev):
        if k_prev <= d_prev and k_now > d_now:
            score += 10
            reasons.append({"type": "pos", "text": f"KD 黃金交叉（K={k_now} > D={d_now}）"})
        elif k_prev >= d_prev and k_now < d_now:
            score -= 10
            reasons.append({"type": "neg", "text": f"KD 死亡交叉（K={k_now} < D={d_now}）"})
        elif k_now > d_now and k_now < 85:
            score += 4
            reasons.append({"type": "pos", "text": f"KD 維持多頭排列（K={k_now}, D={d_now}）"})
        elif k_now < d_now:
            score -= 4
            reasons.append({"type": "neg", "text": f"KD 維持偏空（K={k_now}, D={d_now}）"})

    if not is_fx and avg_vol_20 > 0:
        if chg_pct >= 1.0 and vol_ratio >= 1.3:
            score += 8
            reasons.append({"type": "pos", "text": f"價漲量增（成交量為 20 日均量 {vol_ratio}x）"})
        elif chg_pct <= -1.5 and vol_ratio >= 1.4:
            score -= 9
            reasons.append({"type": "neg", "text": f"帶量下殺（成交量為 20 日均量 {vol_ratio}x）"})

    score = max(0, min(100, int(round(score))))
    if score >= 72:
        verdict = "偏多"
    elif score >= 58:
        verdict = "中性偏多"
    elif score >= 44:
        verdict = "區間震盪"
    elif score >= 30:
        verdict = "中性偏空"
    else:
        verdict = "偏空"

    above_ma20 = bool(m20 is not None and last_close >= m20)
    bias_ma20 = round(((last_close - m20) / m20) * 100, 2) if m20 else 0.0

    return {
        "summary": {
            "date": bars[-1]["date"],
            "close": last_close,
            "change": chg,
            "changePct": chg_pct,
            "volume": vols[-1],
            "volRatio20": vol_ratio,
            "ret5d": ret_5d,
            "ret20d": ret_20d,
            "ret60d": ret_60d,
            "ma5": m5,
            "ma20": m20,
            "ma60": m60,
            "biasMa20": bias_ma20,
            "aboveMa20": above_ma20,
            "rsi14": r_now,
            "macdDif": macd["dif"][-1],
            "macdDea": macd["dea"][-1],
            "macdHist": h_now,
            "k": k_now,
            "d": d_now,
            "support20": sup_20,
            "resistance20": res_20,
            "support60": sup_60,
            "resistance60": res_60,
            "score": score,
            "verdict": verdict,
            "reasons": reasons,
        },
        "series": {
            "ma5": ma5,
            "ma20": ma20,
            "ma60": ma60,
            "bbUpper": bb["upper"],
            "bbLower": bb["lower"],
            "rsi14": rsi14,
            "macdDif": macd["dif"],
            "macdDea": macd["dea"],
            "macdHist": macd["hist"],
            "k": kd["k"],
            "d": kd["d"],
        },
    }


# -------------------------
# 3. 證交所 TWSE 免費三大法人籌碼
# -------------------------
def _parse_int(s: Any) -> int:
    try:
        return int(str(s).replace(",", "").replace(" ", "").strip())
    except Exception:
        return 0


def fetch_twse_market_inst() -> dict[str, Any] | None:
    url = "https://www.twse.com.tw/rwd/zh/fund/BFI82U?response=json"
    resp = requests.get(url, headers=HEADERS, timeout=12)
    resp.raise_for_status()
    data = resp.json()
    if data.get("stat") != "OK" or not data.get("data"):
        return None
    raw_date = str(data.get("date") or "")
    date_str = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}" if len(raw_date) == 8 else ""
    foreign = trust = dealer = total = 0
    for row in data["data"]:
        name = str(row[0])
        diff = _parse_int(row[3])
        if "外資及陸資(不含" in name or name.startswith("外資及陸資"):
            if "外資自營商" not in name:
                foreign += diff
        elif "投信" in name:
            trust += diff
        elif "自營商" in name:
            dealer += diff
        elif "合計" in name:
            total = diff
    if total == 0:
        total = foreign + trust + dealer
    return {
        "date": date_str,
        "foreign": round(foreign / 1e8, 2),  # 億元
        "trust": round(trust / 1e8, 2),
        "dealer": round(dealer / 1e8, 2),
        "total": round(total / 1e8, 2),
        "unit": "億元",
    }


def fetch_twse_stock_inst(target_codes: set[str]) -> tuple[str, dict[str, dict[str, int]]]:
    url = "https://www.twse.com.tw/rwd/zh/fund/T86?response=json&selectType=ALLBUT0999"
    resp = requests.get(url, headers=HEADERS, timeout=15)
    resp.raise_for_status()
    data = resp.json()
    if data.get("stat") != "OK" or not data.get("data"):
        return "", {}
    raw_date = str(data.get("date") or "")
    date_str = f"{raw_date[:4]}-{raw_date[4:6]}-{raw_date[6:8]}" if len(raw_date) == 8 else ""
    fields = [str(f) for f in (data.get("fields") or [])]

    def find_col(keywords: list[str], fallback: int) -> int:
        for i, f in enumerate(fields):
            if all(kw in f for kw in keywords):
                return i
        return fallback

    col_foreign = find_col(["外陸資買賣超股數", "不含外資自營商"], 4)
    col_trust = find_col(["投信買賣超股數"], 10)
    col_dealer = find_col(["自營商買賣超股數"], 11)
    col_total = find_col(["三大法人買賣超股數"], -1)

    out: dict[str, dict[str, int]] = {}
    for row in data["data"]:
        code = str(row[0]).strip()
        if code not in target_codes:
            continue
        f_sh = _parse_int(row[col_foreign]) if col_foreign < len(row) else 0
        t_sh = _parse_int(row[col_trust]) if col_trust < len(row) else 0
        d_sh = _parse_int(row[col_dealer]) if col_dealer < len(row) else 0
        tot_sh = _parse_int(row[col_total]) if (0 <= col_total < len(row)) else (f_sh + t_sh + d_sh)
        out[code] = {
            "foreignLots": round(f_sh / 1000),  # 張
            "trustLots": round(t_sh / 1000),
            "dealerLots": round(d_sh / 1000),
            "totalLots": round(tot_sh / 1000),
        }
    return date_str, out


# -------------------------
# 4. RSS 新聞彙整與情緒標記
# -------------------------
def score_sentiment(text: str) -> str:
    low = text.lower()
    pos = sum(1 for kw in POSITIVE_KEYWORDS if kw in low)
    neg = sum(1 for kw in NEGATIVE_KEYWORDS if kw in low)
    if pos > neg:
        return "pos"
    if neg > pos:
        return "neg"
    return "neu"


def fetch_rss_news(feeds: list[dict[str, Any]], themes: list[dict[str, Any]]) -> list[dict[str, Any]]:
    seen_titles: set[str] = set()
    articles: list[dict[str, Any]] = []

    for feed in feeds:
        if not feed.get("enabled", True):
            continue
        url = feed.get("url", "")
        if not url:
            continue
        try:
            resp = requests.get(url, headers=HEADERS, timeout=12)
            resp.raise_for_status()
            parsed = feedparser.parse(resp.content)
            for entry in parsed.entries[:30]:
                title = strip_html(entry.get("title", ""), 180)
                if not title:
                    continue
                norm_title = re.sub(r"\s+", "", title.lower())[:40]
                if norm_title in seen_titles:
                    continue
                seen_titles.add(norm_title)

                link = entry.get("link", "")
                summary = strip_html(entry.get("summary") or entry.get("description") or "", 200)
                pub_dt = ""
                if entry.get("published_parsed"):
                    try:
                        pub_dt = (
                            dt.datetime(*entry.published_parsed[:6], tzinfo=dt.timezone.utc)
                            .astimezone(TZ_TW)
                            .strftime("%Y-%m-%d %H:%M")
                        )
                    except Exception:
                        pass
                elif entry.get("updated_parsed"):
                    try:
                        pub_dt = (
                            dt.datetime(*entry.updated_parsed[:6], tzinfo=dt.timezone.utc)
                            .astimezone(TZ_TW)
                            .strftime("%Y-%m-%d %H:%M")
                        )
                    except Exception:
                        pass

                hay = (title + " " + summary).lower()
                matched_themes: list[str] = []
                for th in themes:
                    if any(kw.lower() in hay for kw in th.get("keywords", [])):
                        matched_themes.append(th["id"])

                sentiment = score_sentiment(title + " " + summary)
                articles.append({
                    "title": title,
                    "link": link,
                    "summary": summary,
                    "source": feed.get("name", ""),
                    "category": feed.get("category", "industry"),
                    "pubDate": pub_dt,
                    "themes": matched_themes,
                    "sentiment": sentiment,
                })
        except Exception as e:
            print(f"[WARN] RSS failed ({feed.get('name')}): {e}")

    articles.sort(key=lambda x: x.get("pubDate") or "", reverse=True)
    return articles[:140]


# -------------------------
# 5. 13 大族群輪動雷達運算
# -------------------------
def load_recent_history(today_str: str, days: int = 7) -> list[dict[str, Any]]:
    if not HISTORY_DIR.exists():
        return []
    files = sorted(HISTORY_DIR.glob("*.json"))
    past: list[dict[str, Any]] = []
    for f in files:
        if f.stem == today_str:
            continue
        obj = load_json_safe(f)
        if isinstance(obj, dict) and obj.get("themes"):
            past.append(obj)
    return past[-days:]


def compute_theme_radar(
    themes: list[dict[str, Any]],
    news: list[dict[str, Any]],
    stock_summaries: dict[str, dict[str, Any]],
    past_snaps: list[dict[str, Any]],
) -> list[dict[str, Any]]:
    results: list[dict[str, Any]] = []

    for th in themes:
        tid = th["id"]
        th_news = [a for a in news if tid in (a.get("themes") or [])]
        mentions = len(th_news)
        pos_cnt = sum(1 for a in th_news if a.get("sentiment") == "pos")
        neg_cnt = sum(1 for a in th_news if a.get("sentiment") == "neg")

        # 過去 7 日平均聲量
        hist_mentions = []
        for snap in past_snaps:
            for pt in snap.get("themes", []):
                if pt.get("id") == tid:
                    hist_mentions.append(float(pt.get("mentions", 0)))
        avg_prev_mentions = sum(hist_mentions) / len(hist_mentions) if hist_mentions else max(1.0, mentions * 0.85)
        accel_ratio = (mentions + 0.5) / (avg_prev_mentions + 0.5) if mentions > 0 else 0.3

        # 聲量分數 (0-100)
        base_buzz = min(65.0, mentions * 9.0)
        accel_bonus = min(35.0, max(0.0, (accel_ratio - 0.8) * 28.0))
        buzz_score = round(min(100.0, base_buzz + accel_bonus), 1)

        # 情緒分數 (0-100, 基準 50)
        if mentions > 0:
            sent_score = round(max(10.0, min(95.0, 50.0 + ((pos_cnt - neg_cnt) / mentions) * 45.0)), 1)
        else:
            sent_score = 50.0

        # 代表股價量動能
        reps = th.get("stocks", [])
        rep_stats = []
        above_ma20_cnt = 0
        sum_ret5 = 0.0
        sum_vol_r = 0.0
        sum_score = 0.0
        valid_n = 0
        for st in reps:
            sym = st["symbol"]
            summ = stock_summaries.get(sym)
            if not summ:
                continue
            valid_n += 1
            if summ.get("aboveMa20"):
                above_ma20_cnt += 1
            sum_ret5 += float(summ.get("ret5d", 0.0))
            sum_vol_r += float(summ.get("volRatio20", 1.0))
            sum_score += float(summ.get("score", 50.0))
            rep_stats.append({
                "symbol": sym,
                "name": st["name"],
                "close": summ["close"],
                "changePct": summ["changePct"],
                "ret5d": summ["ret5d"],
                "volRatio20": summ["volRatio20"],
                "score": summ["score"],
                "verdict": summ["verdict"],
                "aboveMa20": summ["aboveMa20"],
            })

        if valid_n > 0:
            pct_above_ma20 = (above_ma20_cnt / valid_n) * 100.0
            avg_ret5 = round(sum_ret5 / valid_n, 2)
            avg_vol_ratio = round(sum_vol_r / valid_n, 2)
            avg_tech_score = round(sum_score / valid_n, 1)
            momentum_score = round(
                max(
                    0.0,
                    min(
                        100.0,
                        pct_above_ma20 * 0.45
                        + max(0.0, min(100.0, 50.0 + avg_ret5 * 5.0)) * 0.35
                        + max(0.0, min(100.0, (avg_vol_ratio - 0.6) * 55.0)) * 0.20,
                    ),
                ),
                1,
            )
        else:
            pct_above_ma20 = 0.0
            avg_ret5 = 0.0
            avg_vol_ratio = 1.0
            avg_tech_score = 50.0
            momentum_score = 50.0

        # 綜合輪動熱度分數：聲量 40% + 價量動能 40% + 情緒 20%
        total_score = round(buzz_score * 0.40 + momentum_score * 0.40 + sent_score * 0.20, 1)

        # 四象限判定
        if mentions >= 2 and accel_ratio >= 1.15 and momentum_score >= 48 and avg_ret5 < 9.0:
            stage = "悄悄升溫"
        elif buzz_score >= 52 and momentum_score >= 58:
            stage = "主升發燒"
        elif buzz_score >= 50 and momentum_score < 50:
            stage = "高檔分歧"
        elif momentum_score >= 60 and buzz_score < 50:
            stage = "悄悄升溫"
        else:
            stage = "冷門潛伏"

        # 計算較前一次快照變化
        prev_total = None
        if past_snaps:
            for pt in past_snaps[-1].get("themes", []):
                if pt.get("id") == tid:
                    prev_total = pt.get("totalScore")
        delta_score = round(total_score - prev_total, 1) if prev_total is not None else 0.0

        results.append({
            "id": tid,
            "name": th["name"],
            "description": th.get("description", ""),
            "stage": stage,
            "totalScore": total_score,
            "deltaScore": delta_score,
            "buzzScore": buzz_score,
            "momentumScore": momentum_score,
            "sentimentScore": sent_score,
            "mentions": mentions,
            "accelRatio": round(accel_ratio, 2),
            "posNews": pos_cnt,
            "negNews": neg_cnt,
            "pctAboveMa20": round(pct_above_ma20, 1),
            "avgRet5d": avg_ret5,
            "avgVolRatio": avg_vol_ratio,
            "avgTechScore": avg_tech_score,
            "stocks": sorted(rep_stats, key=lambda x: x["score"], reverse=True),
            "topNews": [{"title": a["title"], "link": a["link"], "source": a["source"], "sentiment": a["sentiment"]} for a in th_news[:4]],
        })

    results.sort(key=lambda x: (x["stage"] == "悄悄升溫", x["totalScore"]), reverse=True)
    return results


# -------------------------
# Main
# -------------------------
def main() -> None:
    now_tw = dt.datetime.now(TZ_TW)
    today_str = now_tw.strftime("%Y-%m-%d")
    print(f"=== TW Stock Radar Update Start: {now_tw.isoformat()} ===")

    config = json.loads(CONFIG_PATH.read_text(encoding="utf-8"))
    benchmarks = config.get("benchmarks", [])
    themes = config.get("themes", [])
    feeds = config.get("rssFeeds", [])

    OUT_DIR.mkdir(parents=True, exist_ok=True)
    HISTORY_DIR.mkdir(parents=True, exist_ok=True)
    STOCKS_DIR.mkdir(parents=True, exist_ok=True)

    # 1. 抓取基準指數 / 美股 / 匯率
    bench_out = []
    stock_summaries: dict[str, dict[str, Any]] = {}
    all_symbols_meta: dict[str, dict[str, Any]] = {}

    for b in benchmarks:
        sym = b["symbol"]
        all_symbols_meta[sym] = {"symbol": sym, "name": b["name"], "market": b.get("market", ""), "isFx": bool(b.get("isFx")), "themes": []}
        try:
            raw = fetch_stock_with_fallback(sym, rng="1y")
            ana = analyze_stock(raw["bars"], is_fx=bool(b.get("isFx")))
            stock_summaries[sym] = ana["summary"]
            write_json(STOCKS_DIR / f"{safe_slug(sym)}.json", {
                "symbol": sym,
                "actualSymbol": raw["symbol"],
                "name": b["name"],
                "market": b.get("market", ""),
                "isFx": bool(b.get("isFx")),
                "updatedAt": now_tw.isoformat(),
                "summary": ana["summary"],
                "bars": raw["bars"][-260:],
                "series": {k: v[-260:] for k, v in ana["series"].items()},
            })
            bench_out.append({
                "symbol": sym,
                "name": b["name"],
                "market": b.get("market", ""),
                "isFx": bool(b.get("isFx")),
                **ana["summary"],
            })
            print(f"[OK] Benchmark {sym}: {ana['summary']['close']}")
        except Exception as e:
            print(f"[WARN] Benchmark {sym} failed: {e}")
            prev = load_json_safe(STOCKS_DIR / f"{safe_slug(sym)}.json")
            if prev and prev.get("summary"):
                stock_summaries[sym] = prev["summary"]
                bench_out.append({"symbol": sym, "name": b["name"], "market": b.get("market", ""), "isFx": bool(b.get("isFx")), **prev["summary"]})
        time.sleep(0.15)

    # 2. 抓取 13 族群代表股
    tw_codes: set[str] = set()
    for th in themes:
        for st in th.get("stocks", []):
            sym = st["symbol"]
            if sym not in all_symbols_meta:
                all_symbols_meta[sym] = {"symbol": sym, "name": st["name"], "market": "台股", "isFx": False, "themes": [th["id"]]}
            else:
                if th["id"] not in all_symbols_meta[sym]["themes"]:
                    all_symbols_meta[sym]["themes"].append(th["id"])
            code = sym.split(".")[0]
            if code.isdigit():
                tw_codes.add(code)

    # 3. 抓取證交所三大法人籌碼
    market_inst = None
    stock_inst_map: dict[str, dict[str, int]] = {}
    stock_inst_date = ""
    try:
        market_inst = fetch_twse_market_inst()
        if market_inst:
            print(f"[OK] TWSE BFI82U {market_inst['date']}: foreign={market_inst['foreign']}億")
    except Exception as e:
        print(f"[WARN] TWSE BFI82U failed: {e}")

    try:
        stock_inst_date, stock_inst_map = fetch_twse_stock_inst(tw_codes)
        print(f"[OK] TWSE T86 {stock_inst_date}: matched {len(stock_inst_map)} stocks")
    except Exception as e:
        print(f"[WARN] TWSE T86 failed: {e}")

    # 保留前次大盤法人歷史趨勢
    prev_latest = load_json_safe(OUT_DIR / "latest.json") or {}
    inst_history: list[dict[str, Any]] = list(prev_latest.get("institutionalHistory") or [])
    if market_inst and market_inst.get("date"):
        inst_history = [x for x in inst_history if x.get("date") != market_inst["date"]]
        inst_history.append(market_inst)
        inst_history.sort(key=lambda x: x["date"])
        inst_history = inst_history[-15:]

    # 4. 逐檔抓取並計算技術指標
    stocks_catalog: list[dict[str, Any]] = []
    bench_syms = {b["symbol"] for b in benchmarks}
    for sym, meta in all_symbols_meta.items():
        if sym in bench_syms:
            continue
        code = sym.split(".")[0]
        inst_info = stock_inst_map.get(code)
        try:
            raw = fetch_stock_with_fallback(sym, rng="1y")
            ana = analyze_stock(raw["bars"], is_fx=False)
            if inst_info:
                ana["summary"]["inst"] = {**inst_info, "date": stock_inst_date}
            stock_summaries[sym] = ana["summary"]
            write_json(STOCKS_DIR / f"{safe_slug(sym)}.json", {
                "symbol": sym,
                "actualSymbol": raw["symbol"],
                "name": meta["name"],
                "market": "台股",
                "themes": meta["themes"],
                "isFx": False,
                "updatedAt": now_tw.isoformat(),
                "summary": ana["summary"],
                "bars": raw["bars"][-260:],
                "series": {k: v[-260:] for k, v in ana["series"].items()},
            })
            print(f"[OK] Stock {sym} ({meta['name']}): {ana['summary']['close']} score={ana['summary']['score']}")
        except Exception as e:
            print(f"[WARN] Stock {sym} failed: {e}")
            prev = load_json_safe(STOCKS_DIR / f"{safe_slug(sym)}.json")
            if prev and prev.get("summary"):
                stock_summaries[sym] = prev["summary"]
        if sym in stock_summaries:
            s = stock_summaries[sym]
            stocks_catalog.append({
                "symbol": sym,
                "name": meta["name"],
                "themes": meta["themes"],
                "close": s["close"],
                "changePct": s["changePct"],
                "ret5d": s["ret5d"],
                "ret20d": s["ret20d"],
                "volRatio20": s["volRatio20"],
                "rsi14": s["rsi14"],
                "score": s["score"],
                "verdict": s["verdict"],
                "aboveMa20": s["aboveMa20"],
                "inst": s.get("inst"),
            })
        time.sleep(0.18)

    stocks_catalog.sort(key=lambda x: x["score"], reverse=True)

    # 5. RSS 新聞彙整
    news = fetch_rss_news(feeds, themes)
    print(f"[OK] RSS articles collected: {len(news)}")

    # 6. 13 大族群輪動雷達
    past_snaps = load_recent_history(today_str, days=7)
    radar = compute_theme_radar(themes, news, stock_summaries, past_snaps)

    # 7. 寫入每日快照
    snapshot = {
        "date": today_str,
        "updatedAt": now_tw.isoformat(),
        "themes": [
            {
                "id": t["id"],
                "name": t["name"],
                "stage": t["stage"],
                "totalScore": t["totalScore"],
                "buzzScore": t["buzzScore"],
                "momentumScore": t["momentumScore"],
                "sentimentScore": t["sentimentScore"],
                "mentions": t["mentions"],
                "avgRet5d": t["avgRet5d"],
            }
            for t in radar
        ],
    }
    write_json(HISTORY_DIR / f"{today_str}.json", snapshot)

    # 建立最近 30 天歷史索引供前端「熱度歷史」繪圖
    hist_index = []
    for f in sorted(HISTORY_DIR.glob("*.json"))[-30:]:
        obj = load_json_safe(f)
        if obj and obj.get("themes"):
            hist_index.append(obj)

    # 8. 輸出全站 latest.json
    latest = {
        "updatedAt": now_tw.isoformat(),
        "dataDate": today_str,
        "isDemo": False,
        "benchmarks": bench_out,
        "institutional": market_inst or (inst_history[-1] if inst_history else None),
        "institutionalHistory": inst_history,
        "themes": radar,
        "stocks": stocks_catalog,
        "news": news,
        "historyIndex": hist_index,
    }
    write_json(OUT_DIR / "latest.json", latest)
    print("=== TW Stock Radar Update Complete ===")


if __name__ == "__main__":
    main()
