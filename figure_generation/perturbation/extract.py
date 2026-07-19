"""Extract creature silhouettes, obstacle masks, and centroid paths from the 9 GIFs."""
import numpy as np
from PIL import Image
from scipy import ndimage
import os

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gifs')
OUT = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')
os.makedirs(OUT, exist_ok=True)

EXAMPLES = {
    'black_fish': 'drawing-output-5p011chjr',
    'caterpillar': 'drawing-output-81ex6ixrr',
    'jellyfish': 'drawing-output-lk4650ngy',
}

VARIANT_FILES = {
    ('jellyfish', 2): 'drawing-output-lk4650ngy_v2.gif',
    ('caterpillar', 2): 'drawing-output-lhlwcbaxr_2v2.gif',
}

DEV_THRESH = 60
STATIC_STD = 10
OBST_COLOR_DIST = 120


def load_frames(path):
    im = Image.open(path)
    frames = []
    for i in range(im.n_frames):
        im.seek(i)
        frames.append(np.asarray(im.convert('RGB'), dtype=np.float32))
    return np.stack(frames)


def smooth_path(pts, window=5):
    if len(pts) < window:
        return pts
    kernel = np.ones(window) / window
    out = pts.copy()
    for k in range(2):
        out[:, k] = np.convolve(np.pad(pts[:, k], window // 2, mode='edge'), kernel, mode='valid')
    return out


def process(name, variant):
    fname = VARIANT_FILES.get((name, variant), f'{EXAMPLES[name]}_{variant}.gif')
    path = f'{BASE}/{name}/{fname}'
    fr = load_frames(path)
    T, H, W, _ = fr.shape

    bg = np.median(fr, axis=0)
    corners = np.concatenate([bg[:5, :5].reshape(-1, 3), bg[:5, -5:].reshape(-1, 3),
                              bg[-5:, :5].reshape(-1, 3), bg[-5:, -5:].reshape(-1, 3)])
    bgcol = np.median(corners, axis=0)
    tstd = fr.std(axis=0).mean(axis=-1)

    # obstacle: static pixels whose color differs strongly from the canvas color
    obstacle = (np.abs(bg - bgcol).sum(axis=-1) > OBST_COLOR_DIST) & (tstd < STATIC_STD)
    obstacle = ndimage.binary_closing(obstacle, structure=np.ones((5, 5)))
    obstacle = ndimage.binary_opening(obstacle, structure=np.ones((3, 3)))

    # per-frame creature silhouette: deviation from the static background
    masks = np.zeros((T, H, W), dtype=bool)
    dev_stack = np.zeros((T, H, W), dtype=np.float32)
    for t in range(T):
        dev = np.abs(fr[t] - bg).sum(axis=-1)
        dev_stack[t] = dev
        m = dev > DEV_THRESH
        m = ndimage.binary_opening(m, structure=np.ones((2, 2)))
        masks[t] = m

    # weighted centroid path
    cents = np.full((T, 2), np.nan)
    areas = np.zeros(T)
    for t in range(T):
        m = masks[t]
        areas[t] = m.sum()
        if areas[t] > 80:
            ys, xs = np.nonzero(m)
            w = dev_stack[t][m]
            cents[t] = [(xs * w).sum() / w.sum(), (ys * w).sum() / w.sum()]

    valid = ~np.isnan(cents[:, 0])
    idx = list(np.nonzero(valid)[0])

    def jump(a, b):
        return float(np.hypot(*(cents[a] - cents[b])))

    # drop isolated outliers and anomalous leading/trailing flash frames
    changed = True
    while changed and len(idx) > 2:
        changed = False
        for k in range(1, len(idx) - 1):
            if jump(idx[k], idx[k - 1]) > 60 and jump(idx[k], idx[k + 1]) > 60:
                idx.pop(k)
                changed = True
                break
    while len(idx) > 2 and jump(idx[0], idx[1]) > 60:
        idx.pop(0)
    while len(idx) > 2 and jump(idx[-1], idx[-2]) > 60:
        idx.pop()
    idx = np.array(idx, dtype=int)

    # frames rejected by track cleaning are excluded from every product
    keep = np.zeros(T, dtype=bool)
    keep[idx] = True
    masks[~keep] = False

    path_pts = smooth_path(cents[idx].copy()) if len(idx) else np.zeros((0, 2))

    # first-occupancy time map (normalized 0..1), nan where never visited
    first_t = np.full((H, W), np.nan)
    for t in range(T - 1, -1, -1):
        first_t[masks[t]] = t
    first_t /= max(T - 1, 1)

    envelope = masks.any(axis=0)

    np.savez_compressed(
        f'{OUT}/{name}_{variant}.npz',
        masks=np.packbits(masks, axis=-1), mask_shape=masks.shape,
        obstacle=obstacle, envelope=envelope, first_t=first_t,
        path=path_pts, path_frames=idx, areas=areas,
        bgcol=bgcol, bg=bg.astype(np.uint8),
    )
    print(f'{name}_{variant}: valid_frames={len(idx)} obst_px={obstacle.sum()} '
          f'path {path_pts[0].round(0) if len(path_pts) else "-"} -> {path_pts[-1].round(0) if len(path_pts) else "-"}')


for name in EXAMPLES:
    for v in [1, 2, 3]:
        process(name, v)
