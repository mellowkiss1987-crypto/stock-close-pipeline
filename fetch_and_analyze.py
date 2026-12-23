"""Close-Bell Agent Pipeline: 국장·미장·코인 마감 차트 분석 및 가상 검증 데이터 생성기.

- 국내주식(.KS/.KQ), 미국주식, 대표 코인(CRYPTO)의 확정 마감 일봉 데이터를 분석한다.
- 실제 증권사·거래소 API 연동이나 실계좌 매매 기능은 포함하지 않는다 (조회 및 가상 시뮬레이션 전용).
"""

from __future__ import annotations

import json
import math
from datetime import datetime, time, timezone
from pathlib import Path
from typing import Any
from zoneinfo import ZoneInfo

import numpy as np
import pandas as pd
import yfinance as yf

BASE_DIR = Path(__file__).resolve().parent
WATCHLIST_PATH = BASE_DIR / "watchlist.json"
OUTPUT_DIR = BASE_DIR / "data"
OUTPUT_PATH = OUTPUT_DIR / "market_signals.json"

ALLOWED_MARKETS = {"KR", "US", "CRYPTO"}
VIEWS = ("ALL", "KR", "US", "CRYPTO")

DISCLAIMER_KO = (
    "본 대시보드는 과거 마감 차트 기반의 조건 충족 후보 조회 및 가상 검증(Paper Test) "
    "시뮬레이션 전용이며, 특정 종목에 대한 매수 추천이나 수익을 보장하지 않습니다."
)


def is_valid_ticker_item(item: dict[str, Any]) -> tuple[bool, str]:
    symbol = str(item.get("symbol", "")).strip()
    market = str(item.get("market", "")).strip().upper()
    if not symbol:
        return False, "빈 티커"
    if market not in ALLOWED_MARKETS:
        return False, f"허용되지 않은 시장({market})"
    if market == "KR" and not symbol.upper().endswith((".KS", ".KQ")):
        return False, "국내주식은 .KS/.KQ 접미사가 필요합니다"
    return True, ""


def clean_number(value: Any, digits: int = 2) -> float | None:
    if value is None:
        return None
    try:
        num = float(value)
    except (TypeError, ValueError):
        return None
    if math.isnan(num) or math.isinf(num):
        return None
    return round(num, digits)


def compute_rsi_wilder(close: pd.Series, period: int = 14) -> pd.Series:
    delta = close.diff()
    gain = delta.clip(lower=0.0)
    loss = (-delta).clip(lower=0.0)
    avg_gain = gain.ewm(alpha=1.0 / period, min_periods=period, adjust=False).mean()
    avg_loss = loss.ewm(alpha=1.0 / period, min_periods=period, adjust=False).mean()
    rs = avg_gain / avg_loss.replace(0.0, np.nan)
    rsi = 100.0 - (100.0 / (1.0 + rs))
    # 손실이 0이고 상승만 있으면 RSI 100, 변화가 전혀 없으면 50
    both_zero = (avg_gain == 0.0) & (avg_loss == 0.0)
    only_gain = (avg_gain > 0.0) & (avg_loss == 0.0)
    rsi = rsi.mask(only_gain, 100.0)
    rsi = rsi.mask(both_zero, 50.0)
    return rsi


def drop_incomplete_session(frame: pd.DataFrame, market: str) -> pd.DataFrame:
    """장 마감 전(진행 중인 당일 장중 봉)을 제외해 확정된 마감 일봉만 사용한다."""
    if frame.empty:
        return frame
    now_utc = datetime.now(timezone.utc)
    if market == "CRYPTO":
        # 24시간 시장은 현재 UTC 날짜의 진행 중인 일봉을 항상 제외
        today_utc = pd.Timestamp(now_utc.date())
        return frame[frame.index < today_utc]
    if market == "US":
        now_local = now_utc.astimezone(ZoneInfo("America/New_York"))
        close_time = time(16, 15)
    else:
        now_local = now_utc.astimezone(ZoneInfo("Asia/Seoul"))
        close_time = time(15, 45)

    today_local = pd.Timestamp(now_local.date())
    if now_local.time() < close_time:
        return frame[frame.index < today_local]
    return frame


def normalize_history(df: pd.DataFrame, market: str) -> pd.DataFrame:
    if df is None or df.empty:
        return pd.DataFrame()
    frame = df.copy()
    if isinstance(frame.columns, pd.MultiIndex):
        frame.columns = frame.columns.get_level_values(0)
    if frame.index.tz is not None:
        frame.index = frame.index.tz_localize(None)
    frame.index = pd.to_datetime(frame.index).normalize()
    frame = frame[~frame.index.duplicated(keep="last")].sort_index()
    required_cols = ["Open", "High", "Low", "Close", "Volume"]
    if any(col not in frame.columns for col in required_cols):
        return pd.DataFrame()
    frame = frame[required_cols].dropna(subset=["Close"])
    frame["Volume"] = frame["Volume"].fillna(0.0)
    # 거래일 종가가 유효하지 않거나 0 이하인 행 제거
    frame = frame[frame["Close"] > 0]
    frame = drop_incomplete_session(frame, market)
    return frame


def compute_indicators(frame: pd.DataFrame, rules: dict[str, Any]) -> pd.DataFrame:
    ma_short = int(rules["ma_short"])
    ma_long = int(rules["ma_long"])
    ma_mid = int(rules.get("ma_mid", 60))
    ma_long_term = int(rules.get("ma_long_term", 120))
    vol_window = int(rules["volume_window"])
    rsi_period = int(rules["rsi_period"])
    volat_window = int(rules["volatility_window"])

    df = frame.copy()
    df["ma_short"] = df["Close"].rolling(ma_short).mean()
    df["ma_long"] = df["Close"].rolling(ma_long).mean()
    df["ma_mid"] = df["Close"].rolling(ma_mid).mean()
    df["ma_long_term"] = df["Close"].rolling(ma_long_term).mean()
    df["vol_avg"] = df["Volume"].rolling(vol_window).mean()
    df["volume_ratio"] = np.where(
        df["vol_avg"] > 0, df["Volume"] / df["vol_avg"], np.nan
    )
    df["rsi"] = compute_rsi_wilder(df["Close"], rsi_period)
    df["daily_return"] = df["Close"].pct_change()
    df["daily_change_pct"] = df["daily_return"] * 100.0
    df["volatility_pct"] = (
        df["daily_return"].rolling(volat_window).std(ddof=1) * 100.0
    )
    df["is_bearish"] = df["Close"] < df["Open"]
    df["is_bullish"] = df["Close"] > df["Open"]

    # 캔들 종가 위치 (고가~저가 중 종가 비율, 1.0이면 고가 마감, 0.0이면 저가 마감)
    day_range = df["High"] - df["Low"]
    fallback_pos = np.where(df["Close"] >= df["Open"], 1.0, 0.0)
    df["close_pos_ratio"] = np.where(
        day_range > 0, (df["Close"] - df["Low"]) / day_range, fallback_pos
    )
    df["close_top_pct"] = (1.0 - df["close_pos_ratio"]) * 100.0

    # 볼린저 밴드 하단(20일) & 20일선 이격도(%) & 60일선 상승 여부
    bb_std20 = df["Close"].rolling(ma_long).std(ddof=1)
    df["bb_lower"] = df["ma_long"] - (2.0 * bb_std20)
    df["ma20_disparity_pct"] = np.where(
        df["ma_long"] > 0, ((df["Close"] / df["ma_long"]) - 1.0) * 100.0, np.nan
    )
    df["ma60_rising"] = df["ma_mid"] > df["ma_mid"].shift(5)
    return df


def compute_market_regime(
    frames_by_symbol: dict[str, pd.DataFrame],
    rules: dict[str, Any],
) -> dict[str, dict[str, Any]]:
    """KR/US/CRYPTO 대표 지수 종가와 20일선을 비교해 시장 레짐 필터 산출."""
    benchmarks = rules.get(
        "regime_benchmarks",
        {"KR": "069500.KS", "US": "SPY", "CRYPTO": "BTC-USD"},
    )
    bear_scale = float(rules.get("regime_bear_weight_scale", 0.5))
    regimes: dict[str, dict[str, Any]] = {}

    for mkt in ("KR", "US", "CRYPTO"):
        default_sym = "069500.KS" if mkt == "KR" else "SPY" if mkt == "US" else "BTC-USD"
        sym = str(benchmarks.get(mkt, default_sym))
        df = frames_by_symbol.get(sym)
        if df is None or df.empty:
            try:
                raw = yf.Ticker(sym).history(period="6mo", interval="1d", auto_adjust=False)
                norm = normalize_history(raw, mkt)
                if len(norm) >= 25:
                    df = compute_indicators(norm, rules).dropna(subset=["ma_long"])
                    frames_by_symbol[sym] = df
            except Exception as exc:
                print(f"[WARN] 시장 지수 {sym} 추가 조회 실패: {exc}")

        if df is None or df.empty:
            regimes[mkt] = {
                "symbol": sym,
                "status": "MIXED",
                "close": None,
                "ma20": None,
                "as_of_date": "-",
                "trend_weight_multiplier": 1.0,
                "label_ko": f"{mkt} 지수 데이터 미확인",
            }
            continue

        last = df.iloc[-1]
        close_val = float(last["Close"])
        ma20_val = float(last["ma_long"])
        as_of = df.index[-1].strftime("%Y-%m-%d")
        is_bull = close_val >= ma20_val
        short_name = "BTC" if mkt == "CRYPTO" else f"{mkt} 지수"
        regimes[mkt] = {
            "symbol": sym,
            "status": "BULL" if is_bull else "BEAR",
            "close": clean_number(close_val, 0 if mkt == "KR" else 2),
            "ma20": clean_number(ma20_val, 0 if mkt == "KR" else 2),
            "as_of_date": as_of,
            "trend_weight_multiplier": 1.0 if is_bull else bear_scale,
            "label_ko": (
                f"{short_name} 20일선 상회 · 정상 비중"
                if is_bull
                else f"{short_name} 20일선 하회 · 보수적 비중"
            ),
        }

    statuses = {m: regimes[m]["status"] for m in ("KR", "US", "CRYPTO")}
    if all(v == "BULL" for v in statuses.values()):
        all_status = "BULL"
        all_label = "전 시장 20일선 상회 · 정상 비중"
    elif all(v == "BEAR" for v in statuses.values()):
        all_status = "BEAR"
        all_label = "전 시장 20일선 하회 · 보수적 비중"
    else:
        all_status = "MIXED"
        weak_list = [m if m != "CRYPTO" else "CR" for m, v in statuses.items() if v == "BEAR"]
        all_label = f"{'·'.join(weak_list)} 20일선 하회 · 보수적 비중"

    regimes["ALL"] = {
        "symbol": f"{regimes['KR']['symbol']} / {regimes['US']['symbol']} / {regimes['CRYPTO']['symbol']}",
        "status": all_status,
        "close": None,
        "ma20": None,
        "as_of_date": max(regimes[m]["as_of_date"] for m in ("KR", "US", "CRYPTO")),
        "trend_weight_multiplier": 1.0 if all_status == "BULL" else bear_scale,
        "label_ko": all_label,
    }
    return regimes


def has_recent_dead_cross(df_ind: pd.DataFrame, lookback_days: int = 5) -> bool:
    """최근 lookback_days 거래일 이내 5일선이 20일선을 하향 돌파했는지 확인."""
    if len(df_ind) < 2:
        return False
    tail = df_ind.tail(max(2, lookback_days + 1))
    ma_s = tail["ma_short"]
    ma_l = tail["ma_long"]
    crossed = (ma_s.shift(1) >= ma_l.shift(1)) & (ma_s < ma_l)
    return bool(crossed.fillna(False).any())


def evaluate_ticker(
    df_ind: pd.DataFrame,
    rules: dict[str, Any],
    market: str = "US",
    market_regime_status: str = "BULL",
) -> dict[str, Any]:
    row = df_ind.iloc[-1]
    min_vol_ratio = float(rules["min_volume_ratio"])
    caution_vol_ratio = float(rules.get("caution_volume_ratio", 1.5))
    dead_cross_lookback = int(rules.get("dead_cross_lookback_days", 5))
    rsi_limit = float(rules["rsi_overbought"])
    if market == "CRYPTO":
        max_volat = float(rules.get("crypto_max_daily_volatility_pct", 7.5))
        bounce_max_volat = float(rules.get("crypto_bounce_max_volatility_pct", 9.0))
    else:
        max_volat = float(rules["max_daily_volatility_pct"])
        bounce_max_volat = float(rules.get("bounce_max_volatility_pct", 5.5))
    close_top_limit = float(rules.get("close_top_range_pct", 40.0))
    bounce_rsi_max = float(rules.get("bounce_rsi_max", 35.0))
    bounce_disp_max = float(rules.get("bounce_ma20_disparity_pct", -5.0))
    ma_s = int(rules["ma_short"])
    ma_l = int(rules["ma_long"])

    close = float(row["Close"])
    ma_short_val = float(row["ma_short"])
    ma_long_val = float(row["ma_long"])
    ma_mid_val = float(row["ma_mid"]) if pd.notna(row["ma_mid"]) else None
    ma_lt_val = float(row["ma_long_term"]) if pd.notna(row["ma_long_term"]) else None
    vol_ratio = float(row["volume_ratio"]) if pd.notna(row["volume_ratio"]) else 0.0
    rsi_val = float(row["rsi"]) if pd.notna(row["rsi"]) else 50.0
    volat_val = float(row["volatility_pct"]) if pd.notna(row["volatility_pct"]) else 0.0
    daily_chg = float(row["daily_change_pct"]) if pd.notna(row["daily_change_pct"]) else 0.0
    is_bearish = bool(row["is_bearish"]) if pd.notna(row["is_bearish"]) else False
    is_bullish = bool(row["is_bullish"]) if pd.notna(row["is_bullish"]) else False
    close_top_pct = float(row["close_top_pct"]) if pd.notna(row["close_top_pct"]) else 50.0
    bb_lower = float(row["bb_lower"]) if pd.notna(row["bb_lower"]) else None
    ma20_disp = float(row["ma20_disparity_pct"]) if pd.notna(row["ma20_disparity_pct"]) else 0.0
    ma60_rising = bool(row["ma60_rising"]) if pd.notna(row["ma60_rising"]) else False

    # 단·중·장기 추세 (종목별)
    trend_short = "UP" if ma_short_val > ma_long_val else "DOWN"
    trend_mid = (
        "UP" if (ma_mid_val is not None and ma_long_val > ma_mid_val) else "DOWN"
    )
    trend_long = (
        "UP" if (ma_mid_val is not None and ma_lt_val is not None and ma_mid_val > ma_lt_val) else "DOWN"
    )

    # Track A (추세 추종) 조건
    ma_aligned = (ma_short_val > ma_long_val) and (close >= ma_long_val)
    vol_ok = vol_ratio >= min_vol_ratio
    trend_pass = ma_aligned and vol_ok

    rsi_ok = rsi_val <= rsi_limit
    volat_ok = volat_val <= max_volat
    risk_pass = rsi_ok and volat_ok

    candle_close_pass = close_top_pct <= close_top_limit
    track_a_pass = trend_pass and risk_pass and candle_close_pass

    # Track B (저점·과매도 반등) 조건
    rsi_oversold = rsi_val <= bounce_rsi_max
    bb_touched = (bb_lower is not None) and (close <= bb_lower)
    disp_oversold = ma20_disp <= bounce_disp_max
    oversold_hit = rsi_oversold or bb_touched or disp_oversold
    long_support = ((ma_lt_val is not None) and (close >= ma_lt_val)) or ma60_rising
    bounce_volat_ok = volat_val <= bounce_max_volat
    track_b_pass = (not track_a_pass) and oversold_hit and is_bullish and long_support and bounce_volat_ok

    badges: list[str] = []
    if track_a_pass:
        if ma_short_val > ma_long_val and close >= ma_long_val:
            badges.append(f"{ma_s}/{ma_l} 정배열")
        if vol_ratio >= 1.2:
            badges.append(f"거래량 활발 {vol_ratio:.2f}x")
        elif vol_ok:
            badges.append(f"거래량 {vol_ratio:.2f}x")
        badges.append(f"종가 상위 {close_top_pct:.0f}%")
        if market_regime_status == "BEAR":
            badges.append("지수 약세(비중 50%)")
    elif track_b_pass:
        if rsi_oversold:
            badges.append(f"RSI 과매도({rsi_val:.1f})")
        elif bb_touched:
            badges.append("볼린저 하단 도달")
        else:
            badges.append(f"20일선 {ma20_disp:.1f}%")
        badges.append("양봉 반전")
        if ma_lt_val is not None and close >= ma_lt_val:
            badges.append("120일선 지지")
        elif ma60_rising:
            badges.append("60일선 상승")

    # 매도·주의 점검(CAUTION) 조건
    dead_cross_recent = has_recent_dead_cross(df_ind, dead_cross_lookback)
    short_breakdown = dead_cross_recent or (
        (ma_short_val < ma_long_val) and (close < ma_short_val) and (daily_chg < 0)
    )
    rsi_overheated = rsi_val > rsi_limit
    heavy_bearish_vol = (vol_ratio >= caution_vol_ratio) and is_bearish

    caution_badges: list[str] = []
    caution_reasons: list[str] = []
    if short_breakdown:
        caution_badges.append("단기 추세 이탈")
        if dead_cross_recent:
            caution_reasons.append(f"단기 추세 하향 이탈 (최근 {dead_cross_lookback}일 내 {ma_s}일선<{ma_l}일선 꺾임)")
        else:
            caution_reasons.append(f"단기 추세 이탈 ({ma_s}일선<{ma_l}일선 · 종가가 {ma_s}일선 하회 하락)")
    if rsi_overheated:
        caution_badges.append("RSI 과열")
        caution_reasons.append(f"RSI 과열·단기 조정 주의 (RSI {rsi_val:.1f} > {rsi_limit:.0f})")
    if heavy_bearish_vol:
        caution_badges.append("거래량 실린 하락")
        caution_reasons.append(
            f"거래량 실린 음봉 하락 (20일 평균 대비 {vol_ratio:.2f}배 · 음봉)"
        )

    strategy_type: str | None = None
    regime_reduced = False

    if track_a_pass:
        status = "CANDIDATE"
        filter_stage = "PASSED"
        strategy_type = "TREND"
        caution_badges = []
        regime_reduced = market_regime_status == "BEAR"
        regime_note = " · 시장 지수 약세(비중 50%)" if regime_reduced else ""
        reason_ko = (
            f"{ma_s}일선>{ma_l}일선 정배열 · 캔들 종가위치 상위 {close_top_pct:.0f}% 통과 · "
            f"거래량 {vol_ratio:.2f}배 · RSI {rsi_val:.1f}{regime_note}"
        )
    elif track_b_pass:
        status = "CANDIDATE"
        filter_stage = "PASSED"
        strategy_type = "BOUNCE"
        caution_badges = []
        triggers: list[str] = []
        if rsi_oversold:
            triggers.append(f"RSI {rsi_val:.1f} 과매도")
        if bb_touched:
            triggers.append("볼린저 하단 터치")
        if disp_oversold:
            triggers.append(f"20일선 이격 {ma20_disp:.1f}%")
        support_note = "120일선 이상 유지" if (ma_lt_val is not None and close >= ma_lt_val) else "60일선 상승 유지"
        reason_ko = (
            f"{'·'.join(triggers)} · 양봉 반전 마감(종가 상위 {close_top_pct:.0f}%) · {support_note}"
        )
    elif trend_pass and risk_pass and not candle_close_pass:
        status = "FILTERED"
        filter_stage = "RISK"
        reason_ko = (
            f"윗꼬리·종가 위치 필터 미달 (당일 변동폭 상위 {close_top_pct:.0f}% 마감 > {close_top_limit:.0f}%)"
        )
    elif caution_reasons:
        status = "CAUTION"
        filter_stage = "CAUTION"
        reason_ko = " · ".join(caution_reasons)
    elif not risk_pass:
        status = "FILTERED"
        filter_stage = "RISK"
        risk_reasons: list[str] = []
        if not rsi_ok:
            risk_reasons.append(f"RSI 과열 차단 (RSI {rsi_val:.1f} > {rsi_limit:.0f})")
        if not volat_ok:
            risk_reasons.append(
                f"변동성 과다 차단 (20일 일간변동성 {volat_val:.2f}% > {max_volat:.1f}%)"
            )
        reason_ko = " · ".join(risk_reasons)
    else:
        status = "FILTERED"
        filter_stage = "TREND"
        trend_reasons: list[str] = []
        if ma_short_val <= ma_long_val:
            trend_reasons.append(f"이동평균선 역배열 ({ma_s}일선 ≤ {ma_l}일선)")
        elif close < ma_long_val:
            trend_reasons.append(f"종가가 {ma_l}일 이동평균선 하회")
        if not vol_ok:
            trend_reasons.append(
                f"거래량 부족 (20일 평균 대비 {vol_ratio:.2f}배 < {min_vol_ratio:.1f}배)"
            )
        reason_ko = " · ".join(trend_reasons)

    return {
        "ma_aligned": bool(ma_aligned),
        "trend_pass": bool(trend_pass),
        "risk_pass": bool(risk_pass),
        "candle_close_pass": bool(candle_close_pass),
        "close_top_pct": clean_number(close_top_pct, 1),
        "strategy_type": strategy_type,
        "regime_reduced": bool(regime_reduced),
        "status": status,
        "filter_stage": filter_stage,
        "reason_ko": reason_ko,
        "badges": badges,
        "caution_badges": caution_badges,
        "trends": {
            "short": trend_short,
            "mid": trend_mid,
            "long": trend_long,
        },
    }


def compute_market_wave(subset: list[dict[str, Any]], view: str = "ALL") -> dict[str, Any]:
    """시장 파도 높이(변동성)·조류 방향(단/중/장 추세)·서퍼 위치(평균 RSI) 산출."""
    total = len(subset)
    if total == 0:
        return {
            "avg_volatility_pct": 0.0,
            "wave_height": "CALM",
            "wave_height_ko": "잔잔한 바다",
            "avg_rsi": 50.0,
            "surfer_position": "ENTRY",
            "surfer_position_ko": "파도 초입",
            "tide_direction": "MIXED",
            "tide_direction_ko": "엇갈린 조류",
            "aligned_ratio_pct": 0.0,
            "trends": {
                "short": {"up_count": 0, "total_count": 0, "direction": "DOWN", "label_ko": "하락(썰물)"},
                "mid": {"up_count": 0, "total_count": 0, "direction": "DOWN", "label_ko": "하락"},
                "long": {"up_count": 0, "total_count": 0, "direction": "DOWN", "label_ko": "하락"},
            },
            "summary_ko": "분석 가능한 종목이 없어 대기 상태입니다.",
        }

    vol_vals = [float(s["volatility_20d_pct"]) for s in subset if s.get("volatility_20d_pct") is not None]
    rsi_vals = [float(s["rsi"]) for s in subset if s.get("rsi") is not None]
    avg_vol = sum(vol_vals) / len(vol_vals) if vol_vals else 0.0
    avg_rsi = sum(rsi_vals) / len(rsi_vals) if rsi_vals else 50.0

    if view == "CRYPTO":
        calm_th, swell_th = 3.0, 6.0
    else:
        calm_th, swell_th = 1.8, 3.2

    if avg_vol < calm_th:
        wave_height, wave_height_ko = "CALM", "잔잔한 바다"
    elif avg_vol <= swell_th:
        wave_height, wave_height_ko = "SWELL", "타기 좋은 너울"
    else:
        wave_height, wave_height_ko = "STORM", "높은 파도 주의"

    short_up = sum(1 for s in subset if s["trends"]["short"] == "UP")
    mid_up = sum(1 for s in subset if s["trends"]["mid"] == "UP")
    long_up = sum(1 for s in subset if s["trends"]["long"] == "UP")

    short_dir = "UP" if short_up * 2 >= total else "DOWN"
    mid_dir = "UP" if mid_up * 2 >= total else "DOWN"
    long_dir = "UP" if long_up * 2 >= total else "DOWN"

    aligned_ratio = ((short_up + mid_up + long_up) / (total * 3)) * 100.0
    if aligned_ratio >= 60.0:
        tide_direction, tide_direction_ko = "UP", "밀물"
    elif aligned_ratio >= 40.0:
        tide_direction, tide_direction_ko = "MIXED", "엇갈린 조류"
    else:
        tide_direction, tide_direction_ko = "DOWN", "썰물"

    if avg_rsi < 50.0:
        surfer_pos, surfer_pos_ko = "ENTRY", "파도 초입"
    elif avg_rsi <= 68.0:
        surfer_pos, surfer_pos_ko = "RIDING", "파도 타는 중"
    else:
        surfer_pos, surfer_pos_ko = "PEAK", "꼭대기·낙하 주의"

    # 쉬운 한글 1줄 요약 문구 생성
    if tide_direction == "UP":
        tide_msg = "전반적으로 밀물(상승) 흐름이 우세합니다"
    elif tide_direction == "MIXED":
        tide_msg = "단·중·장기 조류가 서로 엇갈려 방향을 탐색 중입니다"
    else:
        tide_msg = "썰물(하락) 흐름이 강해 무리한 진입을 아끼는 구간입니다"

    if wave_height == "CALM":
        wave_msg = "출렁임이 잔잔해"
    elif wave_height == "SWELL":
        wave_msg = "적당한 너울이 있어"
    else:
        wave_msg = "파도가 높아"

    if surfer_pos == "ENTRY":
        surfer_msg = "서퍼가 파도 초입에서 기회를 살피고 있어요."
    elif surfer_pos == "RIDING":
        surfer_msg = "서퍼가 안정적으로 파도를 타는 구간입니다."
    else:
        surfer_msg = "파도 꼭대기 구간이라 추격보다 균형 점검이 필요해요."

    summary_ko = f"{tide_msg}. {wave_msg} {surfer_msg}"

    return {
        "avg_volatility_pct": round(avg_vol, 2),
        "wave_height": wave_height,
        "wave_height_ko": wave_height_ko,
        "avg_rsi": round(avg_rsi, 1),
        "surfer_position": surfer_pos,
        "surfer_position_ko": surfer_pos_ko,
        "tide_direction": tide_direction,
        "tide_direction_ko": tide_direction_ko,
        "aligned_ratio_pct": round(aligned_ratio, 1),
        "trends": {
            "short": {
                "up_count": short_up,
                "total_count": total,
                "direction": short_dir,
                "label_ko": "상승(밀물)" if short_dir == "UP" else "하락(썰물)",
            },
            "mid": {
                "up_count": mid_up,
                "total_count": total,
                "direction": mid_dir,
                "label_ko": "상승" if mid_dir == "UP" else "하락",
            },
            "long": {
                "up_count": long_up,
                "total_count": total,
                "direction": long_dir,
                "label_ko": "상승" if long_dir == "UP" else "하락",
            },
        },
        "summary_ko": summary_ko,
    }


def compute_view_weights(
    signals: list[dict[str, Any]],
    view: str,
    initial_capital: int,
    max_single_weight_pct: float,
    market_regime: dict[str, dict[str, Any]],
) -> tuple[float, float]:
    subset = signals if view == "ALL" else [s for s in signals if s["market"] == view]
    candidates = [s for s in subset if s["status"] == "CANDIDATE"]
    count = len(candidates)

    for s in subset:
        s["weights"][view] = 0.0
        s["allocated_krw"][view] = 0

    if count == 0:
        return 0.0, 100.0

    base_weight = min(float(max_single_weight_pct), round(100.0 / count, 1))
    invested = 0.0
    for s in candidates:
        mult = 1.0
        if s.get("strategy_type") == "TREND":
            mkt_reg = market_regime.get(s["market"], {})
            mult = float(mkt_reg.get("trend_weight_multiplier", 1.0))
        per_weight = round(base_weight * mult, 1)
        alloc = int(round(initial_capital * per_weight / 100.0))
        s["weights"][view] = per_weight
        s["allocated_krw"][view] = alloc
        invested += per_weight

    invested = round(min(100.0, invested), 1)
    cash = round(max(0.0, 100.0 - invested), 1)
    return invested, cash


def run_backtest(
    frames_by_symbol: dict[str, pd.DataFrame],
    symbols: list[str],
    market_by_symbol: dict[str, str],
    rules: dict[str, Any],
    initial_capital: int,
    backtest_days: int,
) -> tuple[list[dict[str, Any]], dict[str, Any]]:
    valid_symbols = [sym for sym in symbols if sym in frames_by_symbol and not frames_by_symbol[sym].empty]
    if not valid_symbols:
        return [], {
            "start_capital": initial_capital,
            "end_equity": initial_capital,
            "total_return_pct": 0.0,
            "max_drawdown_pct": 0.0,
            "win_rate_pct": 0.0,
            "avg_active_count": 0.0,
            "trading_days": 0,
            "closed_trades": 0,
            "total_trades": 0,
        }

    all_dates_set: set[pd.Timestamp] = set()
    for sym in valid_symbols:
        all_dates_set.update(frames_by_symbol[sym].index.tolist())
    all_dates = sorted(all_dates_set)
    if len(all_dates) < 2:
        return [], {
            "start_capital": initial_capital,
            "end_equity": initial_capital,
            "total_return_pct": 0.0,
            "max_drawdown_pct": 0.0,
            "win_rate_pct": 0.0,
            "avg_active_count": 0.0,
            "trading_days": 0,
            "closed_trades": 0,
            "total_trades": 0,
        }

    selected_dates = all_dates[-(backtest_days + 1):]
    min_vol_ratio = float(rules["min_volume_ratio"])
    rsi_limit = float(rules["rsi_overbought"])
    max_volat_stock = float(rules["max_daily_volatility_pct"])
    bounce_max_volat_stock = float(rules.get("bounce_max_volatility_pct", 5.5))
    max_volat_crypto = float(rules.get("crypto_max_daily_volatility_pct", 7.5))
    bounce_max_volat_crypto = float(rules.get("crypto_bounce_max_volatility_pct", 9.0))
    close_top_limit = float(rules.get("close_top_range_pct", 40.0))
    bounce_rsi_max = float(rules.get("bounce_rsi_max", 35.0))
    bounce_disp_max = float(rules.get("bounce_ma20_disparity_pct", -5.0))
    max_weight = float(rules["max_single_weight_pct"]) / 100.0
    stop_loss = float(rules.get("stop_loss_pct", -4.0)) / 100.0
    bounce_tp = float(rules.get("bounce_take_profit_pct", 5.0)) / 100.0
    bear_scale = float(rules.get("regime_bear_weight_scale", 0.5))
    benchmarks = rules.get("regime_benchmarks", {"KR": "069500.KS", "US": "SPY", "CRYPTO": "BTC-USD"})

    aligned_df: dict[str, pd.DataFrame] = {}
    sig_trend: dict[str, pd.Series] = {}
    sig_bounce: dict[str, pd.Series] = {}

    for sym in valid_symbols:
        df = frames_by_symbol[sym].reindex(all_dates).ffill()
        aligned_df[sym] = df
        is_crypto = market_by_symbol.get(sym) == "CRYPTO"
        sym_max_volat = max_volat_crypto if is_crypto else max_volat_stock
        sym_bounce_volat = bounce_max_volat_crypto if is_crypto else bounce_max_volat_stock
        tr_sig = (
            (df["ma_short"] > df["ma_long"])
            & (df["Close"] >= df["ma_long"])
            & (df["volume_ratio"] >= min_vol_ratio)
            & (df["rsi"] <= rsi_limit)
            & (df["volatility_pct"] <= sym_max_volat)
            & (df["close_top_pct"] <= close_top_limit)
        ).fillna(False)
        sig_trend[sym] = tr_sig

        oversold = (
            (df["rsi"] <= bounce_rsi_max)
            | (df["Close"] <= df["bb_lower"])
            | (df["ma20_disparity_pct"] <= bounce_disp_max)
        )
        long_support = (
            (df["ma_long_term"].notna() & (df["Close"] >= df["ma_long_term"]))
            | df["ma60_rising"].fillna(False)
        )
        bn_sig = (
            (~tr_sig)
            & oversold
            & df["is_bullish"].fillna(False)
            & long_support
            & (df["volatility_pct"] <= sym_bounce_volat)
        ).fillna(False)
        sig_bounce[sym] = bn_sig

    # 시장 레짐 시계열 (Look-ahead bias 없이 당일 종가 기준)
    regime_bull_series: dict[str, pd.Series] = {}
    for mkt in ("KR", "US", "CRYPTO"):
        default_sym = "069500.KS" if mkt == "KR" else "SPY" if mkt == "US" else "BTC-USD"
        bench_sym = str(benchmarks.get(mkt, default_sym))
        bdf = frames_by_symbol.get(bench_sym)
        if bdf is not None and not bdf.empty:
            br = bdf.reindex(all_dates).ffill()
            regime_bull_series[mkt] = (br["Close"] >= br["ma_long"]).fillna(True)
        else:
            regime_bull_series[mkt] = pd.Series(True, index=all_dates)

    # 포지션 상태: {sym: {"entry_price": float, "strategy_type": str, "weight": float}}
    positions: dict[str, dict[str, Any]] = {}
    trade_returns: list[float] = []
    equity = float(initial_capital)
    peak_equity = equity
    max_dd = 0.0
    curve: list[dict[str, Any]] = []
    active_counts: list[int] = []

    def enter_signals(dt: pd.Timestamp) -> None:
        used_weight = sum(pos["weight"] for pos in positions.values())
        for sym in valid_symbols:
            if sym in positions or used_weight >= 0.999:
                continue
            price = aligned_df[sym]["Close"].loc[dt]
            if pd.isna(price) or price <= 0:
                continue
            stype: str | None = None
            w = 0.0
            if bool(sig_trend[sym].loc[dt]):
                stype = "TREND"
                mkt = market_by_symbol.get(sym, "US")
                is_bull = bool(regime_bull_series.get(mkt, pd.Series(True, index=all_dates)).loc[dt])
                w = max_weight * (1.0 if is_bull else bear_scale)
            elif bool(sig_bounce[sym].loc[dt]):
                stype = "BOUNCE"
                w = max_weight
            if stype is not None and w > 0:
                alloc_w = min(w, 1.0 - used_weight)
                if alloc_w > 0.01:
                    positions[sym] = {
                        "entry_price": float(price),
                        "strategy_type": stype,
                        "weight": alloc_w,
                    }
                    used_weight += alloc_w

    # 첫날(selected_dates[0]) 마감 시그널로 초기 포지션 진입
    enter_signals(selected_dates[0])

    for idx in range(1, len(selected_dates)):
        prev_dt = selected_dates[idx - 1]
        cur_dt = selected_dates[idx]

        # 1) 보유 포지션 당일(t) 수익률 반영
        port_ret = 0.0
        for sym, pos in positions.items():
            p0 = aligned_df[sym]["Close"].loc[prev_dt]
            p1 = aligned_df[sym]["Close"].loc[cur_dt]
            if pd.notna(p0) and pd.notna(p1) and p0 > 0:
                port_ret += pos["weight"] * ((float(p1) / float(p0)) - 1.0)

        active_counts.append(len(positions))
        equity *= (1.0 + port_ret)
        peak_equity = max(peak_equity, equity)
        drawdown = ((equity / peak_equity) - 1.0) * 100.0 if peak_equity > 0 else 0.0
        max_dd = min(max_dd, drawdown)

        # 2) 당일(t) 종가 기준 청산 규칙 점검
        to_close: list[str] = []
        for sym, pos in positions.items():
            cur_close = aligned_df[sym]["Close"].loc[cur_dt]
            cur_ma5 = aligned_df[sym]["ma_short"].loc[cur_dt]
            cur_ma20 = aligned_df[sym]["ma_long"].loc[cur_dt]
            if pd.isna(cur_close) or cur_close <= 0:
                continue
            cum_ret = (float(cur_close) / pos["entry_price"]) - 1.0
            should_exit = False
            # 공통 손절 -4%
            if cum_ret <= stop_loss:
                should_exit = True
            elif pos["strategy_type"] == "TREND":
                if pd.notna(cur_ma5) and float(cur_close) < float(cur_ma5):
                    should_exit = True
            else:  # BOUNCE
                if cum_ret >= bounce_tp or (pd.notna(cur_ma20) and float(cur_close) >= float(cur_ma20)):
                    should_exit = True

            if should_exit:
                trade_returns.append(cum_ret)
                to_close.append(sym)

        for sym in to_close:
            del positions[sym]

        # 3) 당일(t) 종가 기준 신규 진입
        enter_signals(cur_dt)

        total_ret_pct = ((equity / initial_capital) - 1.0) * 100.0
        curve.append(
            {
                "date": cur_dt.strftime("%Y-%m-%d"),
                "equity": int(round(equity)),
                "return_pct": round(total_ret_pct, 2),
                "active_count": len(positions),
            }
        )

    # 최종일 보유 중인 포지션도 승률 통계에 미실현 손익으로 포함
    all_trade_outcomes = list(trade_returns)
    last_dt = selected_dates[-1]
    for sym, pos in positions.items():
        cur_close = aligned_df[sym]["Close"].loc[last_dt]
        if pd.notna(cur_close) and cur_close > 0:
            all_trade_outcomes.append((float(cur_close) / pos["entry_price"]) - 1.0)

    win_rate = (
        (sum(1 for r in all_trade_outcomes if r > 0) / len(all_trade_outcomes)) * 100.0
        if all_trade_outcomes
        else 0.0
    )
    trading_days = len(curve)
    avg_active = sum(active_counts) / trading_days if trading_days > 0 else 0.0
    end_equity = int(round(equity))
    total_return_pct = round(((equity / initial_capital) - 1.0) * 100.0, 2)

    stats = {
        "start_capital": initial_capital,
        "end_equity": end_equity,
        "total_return_pct": total_return_pct,
        "max_drawdown_pct": round(max_dd, 2),
        "win_rate_pct": round(win_rate, 1),
        "avg_active_count": round(avg_active, 2),
        "trading_days": trading_days,
        "closed_trades": len(trade_returns),
        "total_trades": len(all_trade_outcomes),
    }
    return curve, stats


def main() -> None:
    if not WATCHLIST_PATH.exists():
        raise FileNotFoundError(f"watchlist.json을 찾을 수 없습니다: {WATCHLIST_PATH}")

    config = json.loads(WATCHLIST_PATH.read_text(encoding="utf-8"))
    initial_capital = int(config.get("initial_capital_krw", 10_000_000))
    lookback_days = int(config.get("lookback_trading_days", 60))
    backtest_days = int(config.get("backtest_trading_days", 30))
    rules = config["rules"]
    tickers = config.get("tickers", [])

    print(f"[SCANNER] watchlist.json 로드 완료: 총 {len(tickers)}개 항목")

    frames_by_symbol: dict[str, pd.DataFrame] = {}
    market_by_symbol: dict[str, str] = {}
    meta_by_symbol: dict[str, dict[str, Any]] = {}
    signals: list[dict[str, Any]] = []
    skipped: list[dict[str, str]] = []

    for item in tickers:
        ok, reason = is_valid_ticker_item(item)
        symbol = str(item.get("symbol", "")).strip()
        if not ok:
            print(f"[SKIP] {symbol}: {reason}")
            skipped.append({"symbol": symbol, "reason": reason})
            continue

        name = str(item.get("name", symbol)).strip()
        market = str(item["market"]).strip().upper()
        currency = str(item.get("currency", "KRW" if market == "KR" else "USD")).strip().upper()

        try:
            raw = yf.Ticker(symbol).history(
                period="1y", interval="1d", auto_adjust=False
            )
            df = normalize_history(raw, market)
        except Exception as exc:
            print(f"[WARN] {symbol} 수집 실패: {exc}")
            skipped.append({"symbol": symbol, "reason": f"데이터 수집 실패: {exc}"})
            continue

        if len(df) < max(35, int(rules["ma_long"]) + 10):
            print(f"[WARN] {symbol}: 분석에 충분한 거래일 부족 ({len(df)}일)")
            skipped.append({"symbol": symbol, "reason": f"데이터 부족 ({len(df)}일)"})
            continue

        df_ind = compute_indicators(df, rules)
        df_ind = df_ind.dropna(subset=["ma_short", "ma_long", "rsi", "volatility_pct"])
        if df_ind.empty:
            print(f"[WARN] {symbol}: 지표 계산 결과가 비어 있음")
            skipped.append({"symbol": symbol, "reason": "지표 계산 불가"})
            continue

        frames_by_symbol[symbol] = df_ind.tail(max(lookback_days, 180))
        market_by_symbol[symbol] = market
        meta_by_symbol[symbol] = {
            "name": name,
            "market": market,
            "currency": currency,
            "trading_days_fetched": int(len(df)),
        }

    if not frames_by_symbol:
        raise RuntimeError("수집된 유효 종목이 0건입니다. 네트워크 또는 티커를 확인하세요.")

    # 시장 지수 레짐 필터 계산
    market_regime = compute_market_regime(frames_by_symbol, rules)
    for mkt in ("KR", "US", "CRYPTO"):
        print(f"[REGIME] {mkt}={market_regime[mkt]['status']} ({market_regime[mkt]['label_ko']})")

    for symbol, info in meta_by_symbol.items():
        df_ind = frames_by_symbol[symbol]
        latest = df_ind.iloc[-1]
        latest_date = df_ind.index[-1].strftime("%Y-%m-%d")
        market = info["market"]
        currency = info["currency"]
        close_raw = float(latest["Close"])
        digits = 0 if currency == "KRW" else (4 if abs(close_raw) < 2.0 else 2)

        evaluation = evaluate_ticker(df_ind, rules, market, market_regime[market]["status"])
        signal_obj: dict[str, Any] = {
            "symbol": symbol,
            "name": info["name"],
            "market": market,
            "currency": currency,
            "as_of_date": latest_date,
            "close": clean_number(latest["Close"], digits),
            "daily_change_pct": clean_number(latest["daily_change_pct"], 2),
            "volume": int(round(float(latest["Volume"]))),
            "ma5": clean_number(latest["ma_short"], digits),
            "ma20": clean_number(latest["ma_long"], digits),
            "ma60": clean_number(latest["ma_mid"], digits),
            "ma120": clean_number(latest["ma_long_term"], digits),
            "ma_aligned": evaluation["ma_aligned"],
            "trends": evaluation["trends"],
            "volume_ratio": clean_number(latest["volume_ratio"], 2),
            "rsi": clean_number(latest["rsi"], 1),
            "volatility_20d_pct": clean_number(latest["volatility_pct"], 2),
            "close_top_pct": evaluation["close_top_pct"],
            "candle_close_pass": evaluation["candle_close_pass"],
            "strategy_type": evaluation["strategy_type"],
            "regime_reduced": evaluation["regime_reduced"],
            "trend_pass": evaluation["trend_pass"],
            "risk_pass": evaluation["risk_pass"],
            "status": evaluation["status"],
            "filter_stage": evaluation["filter_stage"],
            "reason_ko": evaluation["reason_ko"],
            "badges": evaluation["badges"],
            "caution_badges": evaluation["caution_badges"],
            "weights": {v: 0.0 for v in VIEWS},
            "allocated_krw": {v: 0 for v in VIEWS},
            "trading_days_fetched": info["trading_days_fetched"],
        }
        signals.append(signal_obj)
        tr = signal_obj["trends"]
        st_tag = f"/{signal_obj['strategy_type']}" if signal_obj["strategy_type"] else ""
        print(
            f"  - [{market}] {info['name']} ({symbol}) | {latest_date} | "
            f"Close={signal_obj['close']} | RSI={signal_obj['rsi']} | "
            f"Top={signal_obj['close_top_pct']}% | "
            f"T={tr['short'][0]}/{tr['mid'][0]}/{tr['long'][0]} | "
            f"{signal_obj['status']}{st_tag}"
        )

    max_single_weight = float(rules["max_single_weight_pct"])
    equity_curves: dict[str, list[dict[str, Any]]] = {}
    market_wave: dict[str, dict[str, Any]] = {}
    summary: dict[str, dict[str, Any]] = {}
    as_of_dates: dict[str, str] = {}

    for view in VIEWS:
        subset = signals if view == "ALL" else [s for s in signals if s["market"] == view]
        invested_pct, cash_pct = compute_view_weights(
            signals, view, initial_capital, max_single_weight, market_regime
        )
        symbols_in_view = [s["symbol"] for s in subset]
        curve, stats = run_backtest(
            frames_by_symbol,
            symbols_in_view,
            market_by_symbol,
            rules,
            initial_capital,
            backtest_days,
        )
        equity_curves[view] = curve
        market_wave[view] = compute_market_wave(subset, view)
        latest_dt = max((s["as_of_date"] for s in subset), default="-")
        as_of_dates[view] = latest_dt

        candidate_count = sum(1 for s in subset if s["status"] == "CANDIDATE")
        trend_candidate_count = sum(
            1 for s in subset if s["status"] == "CANDIDATE" and s["strategy_type"] == "TREND"
        )
        bounce_candidate_count = sum(
            1 for s in subset if s["status"] == "CANDIDATE" and s["strategy_type"] == "BOUNCE"
        )
        caution_count = sum(1 for s in subset if s["status"] == "CAUTION")
        filtered_count = sum(1 for s in subset if s["status"] == "FILTERED")
        trend_pass_count = sum(1 for s in subset if s["trend_pass"])
        risk_blocked_count = sum(
            1 for s in subset if s["filter_stage"] in ("RISK", "CAUTION")
        )

        summary[view] = {
            "total_count": len(subset),
            "candidate_count": candidate_count,
            "trend_candidate_count": trend_candidate_count,
            "bounce_candidate_count": bounce_candidate_count,
            "caution_count": caution_count,
            "filtered_count": filtered_count,
            "trend_pass_count": trend_pass_count,
            "risk_blocked_count": risk_blocked_count,
            "invested_weight_pct": invested_pct,
            "cash_weight_pct": cash_pct,
            "as_of_date": latest_dt,
            "backtest_stats": stats,
        }

    # 정렬: CANDIDATE(TREND -> BOUNCE) → CAUTION → FILTERED, KR -> US -> CRYPTO
    status_rank = {"CANDIDATE": 0, "CAUTION": 1, "FILTERED": 2}
    strategy_rank = {"TREND": 0, "BOUNCE": 1, None: 2}
    market_rank = {"KR": 0, "US": 1, "CRYPTO": 2}
    signals.sort(
        key=lambda s: (
            status_rank.get(s["status"], 9),
            strategy_rank.get(s["strategy_type"], 2),
            market_rank.get(s["market"], 3),
            -(s["volume_ratio"] or 0.0),
        )
    )

    output = {
        "meta": {
            "generated_at": datetime.now(timezone.utc).astimezone().isoformat(timespec="seconds"),
            "as_of_date": as_of_dates["ALL"],
            "as_of_dates": as_of_dates,
            "initial_capital_krw": initial_capital,
            "lookback_trading_days": lookback_days,
            "backtest_trading_days": backtest_days,
            "rules": rules,
            "allowed_markets": sorted(ALLOWED_MARKETS),
            "skipped": skipped,
            "disclaimer": DISCLAIMER_KO,
        },
        "summary": summary,
        "market_regime": market_regime,
        "market_wave": market_wave,
        "equity_curves": equity_curves,
        "signals": signals,
    }

    OUTPUT_DIR.mkdir(parents=True, exist_ok=True)
    OUTPUT_PATH.write_text(
        json.dumps(output, ensure_ascii=False, indent=2, allow_nan=False),
        encoding="utf-8",
    )

    print("\n[SUMMARY]")
    for view in VIEWS:
        sm = summary[view]
        bt = sm["backtest_stats"]
        wv = market_wave[view]
        print(
            f"  {view:>6}: 분석 {sm['total_count']} | 후보 {sm['candidate_count']} "
            f"(TREND {sm['trend_candidate_count']}, BOUNCE {sm['bounce_candidate_count']}) | "
            f"주의 {sm['caution_count']} | 차단 {sm['filtered_count']} | "
            f"파도={wv['wave_height']}({wv['wave_height_ko']}, vol={wv['avg_volatility_pct']}%) · "
            f"조류={wv['tide_direction']}({wv['tide_direction_ko']}) · "
            f"서퍼={wv['surfer_position']}({wv['surfer_position_ko']}) | "
            f"가상자산 {bt['end_equity']:,}원 ({bt['total_return_pct']:+.2f}%) | "
            f"MDD {bt['max_drawdown_pct']:.2f}% | 승률 {bt['win_rate_pct']:.1f}%"
        )
    print(f"\n[DONE] 저장 완료: {OUTPUT_PATH}")


if __name__ == "__main__":
    main()
