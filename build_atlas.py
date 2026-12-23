"""도트 스프라이트 아틀라스 자동 추출 및 경량 패킹 스크립트.

- 입력: stock-close-pipeline/assets/Gemini_Generated_Image_*.png (원본 유지)
- 출력:
    stock-close-pipeline/assets/surfer_atlas.png (투명 배경 경량 PNG, 목표 300KB 이하)
    stock-close-pipeline/assets/surfer_atlas.json (카테고리별 프레임 좌표)
"""

from __future__ import annotations

import json
from collections import deque
from pathlib import Path
from typing import Any

import numpy as np
from PIL import Image

BASE_DIR = Path(__file__).resolve().parent
ASSETS_DIR = BASE_DIR / "assets"
OUT_PNG = ASSETS_DIR / "surfer_atlas.png"
OUT_JSON = ASSETS_DIR / "surfer_atlas.json"

ENV_NAMES = [
    "palm_1",
    "palm_2",
    "palm_3",
    "palm_4",
    "rock_1",
    "rock_2",
    "gulls_color",
    "gulls_silhouette",
    "moon",
    "stars",
    "rain_cloud",
    "dark_cloud",
    "lightning_1",
    "lightning_2",
]

# 각 행(0-indexed, 9개 스프라이트 행) -> 카테고리 및 목표 최대 높이(px)
ROW_CATEGORIES = [
    ("surfer_entry", 44),    # 1행
    ("surfer_riding", 44),   # 2행
    ("surfer_riding", 44),   # 3행
    ("surfer_wipeout", 44),  # 4행
    ("wave_calm", 46),       # 5행
    ("wave_swell", 46),      # 6행
    ("wave_storm", 46),      # 7행
    ("splash", 36),          # 8행
    ("env", 54),             # 9행
]

TARGET_MAX_BYTES = 300 * 1024
ATLAS_MAX_WIDTH = 768
PADDING = 2


def find_source_image() -> Path:
    candidates = sorted(ASSETS_DIR.glob("Gemini_Generated_Image_*.png"))
    if not candidates:
        raise FileNotFoundError(
            f"원본 스프라이트 시트(Gemini_Generated_Image_*.png)를 찾을 수 없습니다: {ASSETS_DIR}"
        )
    return candidates[0]


def estimate_bg_color(arr: np.ndarray) -> np.ndarray:
    h, w, _ = arr.shape
    samples = np.array(
        [
            arr[2, 2, :3],
            arr[2, w - 3, :3],
            arr[h - 3, 2, :3],
            arr[h - 3, 120, :3],
            arr[h - 3, w // 2, :3],
        ],
        dtype=np.int16,
    )
    return np.median(samples, axis=0).astype(np.int16)


def detect_sprite_row_bands(mask: np.ndarray, min_height: int = 60) -> list[tuple[int, int]]:
    row_counts = mask.sum(axis=1)
    bands: list[tuple[int, int]] = []
    in_band = False
    start = 0
    for y, count in enumerate(row_counts):
        if count > 5 and not in_band:
            in_band = True
            start = y
        elif count <= 5 and in_band:
            in_band = False
            if y - start >= min_height:
                bands.append((start, y))
    if in_band and mask.shape[0] - start >= min_height:
        bands.append((start, mask.shape[0]))
    return bands


def detect_slot_edges(mask: np.ndarray, bands: list[tuple[int, int]], num_slots: int = 14) -> list[int]:
    # 전체 스프라이트 행의 x 좌우 최소/최대 범위를 자동 산출
    x_min = mask.shape[1]
    x_max = 0
    for y0, y1 in bands:
        col_counts = mask[y0:y1, :].sum(axis=0)
        xs = np.where(col_counts > 1)[0]
        if len(xs) > 0:
            x_min = min(x_min, int(xs[0]))
            x_max = max(x_max, int(xs[-1]) + 1)

    pad_left = max(0, x_min - 8)
    pad_right = min(mask.shape[1], x_max + 8)
    return [int(round(pad_left + i * (pad_right - pad_left) / num_slots)) for i in range(num_slots + 1)]


def remove_background_slot(crop_rgba: np.ndarray, bg_rgb: np.ndarray, outer_tol: int = 28, inner_tol: int = 15) -> np.ndarray:
    """외부 테두리 flood-fill + 내부 배경 근사색 제거로 깔끔한 투명 스프라이트 생성."""
    out = crop_rgba.copy()
    h, w, _ = out.shape
    diff = np.max(np.abs(out[:, :, :3].astype(np.int16) - bg_rgb), axis=2)

    is_outer_cand = diff <= outer_tol
    visited = np.zeros((h, w), dtype=bool)
    queue: deque[tuple[int, int]] = deque()

    # 4개 테두리 픽셀을 시드로 추가
    for x in range(w):
        if is_outer_cand[0, x] and not visited[0, x]:
            visited[0, x] = True
            queue.append((0, x))
        if is_outer_cand[h - 1, x] and not visited[h - 1, x]:
            visited[h - 1, x] = True
            queue.append((h - 1, x))
    for y in range(h):
        if is_outer_cand[y, 0] and not visited[y, 0]:
            visited[y, 0] = True
            queue.append((y, 0))
        if is_outer_cand[y, w - 1] and not visited[y, w - 1]:
            visited[y, w - 1] = True
            queue.append((y, w - 1))

    while queue:
        cy, cx = queue.popleft()
        if cy > 0 and is_outer_cand[cy - 1, cx] and not visited[cy - 1, cx]:
            visited[cy - 1, cx] = True
            queue.append((cy - 1, cx))
        if cy + 1 < h and is_outer_cand[cy + 1, cx] and not visited[cy + 1, cx]:
            visited[cy + 1, cx] = True
            queue.append((cy + 1, cx))
        if cx > 0 and is_outer_cand[cy, cx - 1] and not visited[cy, cx - 1]:
            visited[cy, cx - 1] = True
            queue.append((cy, cx - 1))
        if cx + 1 < w and is_outer_cand[cy, cx + 1] and not visited[cy, cx + 1]:
            visited[cy, cx + 1] = True
            queue.append((cy, cx + 1))

    # 외부 배경 + 내부 폐곡선 중 배경과 거의 동일한 픽셀 투명화
    transparent_mask = visited | (diff <= inner_tol)
    out[transparent_mask, 3] = 0
    return out


def extract_sprites(
    arr: np.ndarray, bg_rgb: np.ndarray, bands: list[tuple[int, int]], slot_edges: list[int]
) -> dict[str, list[dict[str, Any]]]:
    extracted: dict[str, list[dict[str, Any]]] = {
        "surfer_entry": [],
        "surfer_riding": [],
        "surfer_wipeout": [],
        "wave_calm": [],
        "wave_swell": [],
        "wave_storm": [],
        "splash": [],
        "env": [],
    }

    for row_idx, (y0, y1) in enumerate(bands):
        if row_idx >= len(ROW_CATEGORIES):
            break
        cat, target_max_h = ROW_CATEGORIES[row_idx]
        # 행 전체 기준 높이를 기준으로 같은 행 내 스프라이트 비율 유지
        row_h = y1 - y0
        scale = min(1.0, target_max_h / max(1, row_h))

        for slot_idx in range(len(slot_edges) - 1):
            x0, x1 = slot_edges[slot_idx], slot_edges[slot_idx + 1]
            # 파도 행은 타일 가장자리까지 포함하되, 여백 픽셀만 정리
            crop = arr[y0:y1, x0:x1]
            if crop.size == 0:
                continue

            cleaned = remove_background_slot(crop, bg_rgb)
            ys, xs = np.where(cleaned[:, :, 3] > 0)
            if len(ys) < 25:
                continue

            ty0, ty1 = int(ys.min()), int(ys.max()) + 1
            tx0, tx1 = int(xs.min()), int(xs.max()) + 1
            tight = cleaned[ty0:ty1, tx0:tx1]

            spr_img = Image.fromarray(tight, mode="RGBA")
            new_w = max(1, int(round(spr_img.width * scale)))
            new_h = max(1, int(round(spr_img.height * scale)))
            if new_w != spr_img.width or new_h != spr_img.height:
                spr_img = spr_img.resize((new_w, new_h), Image.Resampling.NEAREST)

            entry: dict[str, Any] = {"img": spr_img}
            if cat == "env" and slot_idx < len(ENV_NAMES):
                entry["name"] = ENV_NAMES[slot_idx]
            extracted[cat].append(entry)

    return extracted


def pack_atlas(
    sprites_by_cat: dict[str, list[dict[str, Any]]], max_width: int = ATLAS_MAX_WIDTH, pad: int = PADDING
) -> tuple[Image.Image, dict[str, list[dict[str, Any]]]]:
    items: list[tuple[str, int, dict[str, Any]]] = []
    for cat, lst in sprites_by_cat.items():
        for idx, entry in enumerate(lst):
            items.append((cat, idx, entry))

    # 선반 패킹 효율을 위해 높이 내림차순 정렬
    items.sort(key=lambda t: (-t[2]["img"].height, -t[2]["img"].width))

    cur_x = pad
    cur_y = pad
    shelf_h = 0
    used_w = 0
    placements: list[tuple[str, int, int, int, dict[str, Any]]] = []

    for cat, idx, entry in items:
        im: Image.Image = entry["img"]
        w, h = im.size
        if cur_x + w + pad > max_width and cur_x > pad:
            cur_x = pad
            cur_y += shelf_h + pad
            shelf_h = 0
        placements.append((cat, idx, cur_x, cur_y, entry))
        cur_x += w + pad
        used_w = max(used_w, cur_x)
        shelf_h = max(shelf_h, h)

    atlas_w = used_w
    atlas_h = cur_y + shelf_h + pad
    atlas = Image.new("RGBA", (atlas_w, atlas_h), (0, 0, 0, 0))

    frames_meta: dict[str, list[dict[str, Any]]] = {
        cat: [{} for _ in lst] for cat, lst in sprites_by_cat.items()
    }
    for cat, idx, px, py, entry in placements:
        im = entry["img"]
        atlas.paste(im, (px, py))
        meta_obj: dict[str, Any] = {"x": px, "y": py, "w": im.width, "h": im.height}
        if "name" in entry:
            meta_obj["name"] = entry["name"]
        frames_meta[cat][idx] = meta_obj

    return atlas, frames_meta


def save_lightweight_png(atlas: Image.Image, out_path: Path) -> int:
    # 1차: 무손실 RGBA PNG 최적화
    atlas.save(out_path, format="PNG", optimize=True)
    size = out_path.stat().st_size
    if size <= TARGET_MAX_BYTES:
        return size

    # 2차: 픽셀아트용 256색 RGBA 양자화(FASTOCTREE)로 투명도 유지 + 초경량화
    quant = atlas.quantize(colors=256, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    quant.save(out_path, format="PNG", optimize=True)
    size = out_path.stat().st_size
    if size <= TARGET_MAX_BYTES:
        return size

    # 3차: 128색 양자화
    quant = atlas.quantize(colors=128, method=Image.Quantize.FASTOCTREE, dither=Image.Dither.NONE)
    quant.save(out_path, format="PNG", optimize=True)
    return out_path.stat().st_size


def main() -> None:
    src_path = find_source_image()
    print(f"[INPUT] {src_path.name}")
    src_img = Image.open(src_path).convert("RGBA")
    arr = np.array(src_img)
    bg_rgb = estimate_bg_color(arr)
    print(f"[BG] 추정 배경색 RGB = {bg_rgb.tolist()}")

    diff = np.max(np.abs(arr[:, :, :3].astype(np.int16) - bg_rgb), axis=2)
    mask = diff > 22

    bands = detect_sprite_row_bands(mask, min_height=60)
    if len(bands) != 9:
        print(f"[WARN] 예상 9개 스프라이트 행과 다름: {len(bands)}개 검출")
    slot_edges = detect_slot_edges(mask, bands, num_slots=14)
    print(f"[GRID] 스프라이트 행 {len(bands)}개, 가로 슬롯 {len(slot_edges) - 1}개 ({slot_edges[0]}..{slot_edges[-1]})")

    sprites = extract_sprites(arr, bg_rgb, bands, slot_edges)
    atlas, frames_meta = pack_atlas(sprites)
    byte_size = save_lightweight_png(atlas, OUT_PNG)

    meta_json = {
        "meta": {
            "image": OUT_PNG.name,
            "width": atlas.width,
            "height": atlas.height,
            "bytes": byte_size,
            "source": src_path.name,
        },
        "frames": frames_meta,
    }
    OUT_JSON.write_text(
        json.dumps(meta_json, ensure_ascii=False, indent=2),
        encoding="utf-8",
    )

    print(f"\n[OUTPUT] {OUT_PNG.name}: {atlas.width}x{atlas.height}px, {byte_size / 1024:.1f} KB")
    print(f"[OUTPUT] {OUT_JSON.name}:")
    total_frames = 0
    for cat, lst in frames_meta.items():
        total_frames += len(lst)
        print(f"  - {cat:15s}: {len(lst):2d} 프레임")
    print(f"  총합: {total_frames} 프레임")
    if byte_size > TARGET_MAX_BYTES:
        print(f"[WARN] 목표 용량(300KB) 초과: {byte_size / 1024:.1f} KB")


if __name__ == "__main__":
    main()
