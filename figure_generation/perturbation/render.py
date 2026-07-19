"""Render five static figure versions from the extracted GIF data."""
import numpy as np
import matplotlib
matplotlib.use('Agg')
import matplotlib.pyplot as plt
from matplotlib.collections import LineCollection
from matplotlib.colors import LinearSegmentedColormap, to_rgb
from matplotlib.lines import Line2D
from matplotlib.patches import Circle, Patch
from scipy import ndimage
from PIL import Image
import os

BASE = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'output')
DATA = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'data')
SIZE = 512
os.makedirs(BASE, exist_ok=True)

plt.rcParams.update({
    'font.family': 'serif',
    'font.serif': ['Georgia', 'Times New Roman', 'DejaVu Serif'],
    'figure.facecolor': 'white',
    'savefig.facecolor': 'white',
})

EXAMPLES = {
    'black_fish': ('drawing-output-5p011chjr', 'Fish'),
    'caterpillar': ('drawing-output-81ex6ixrr', 'Caterpillar'),
    'jellyfish': ('drawing-output-lk4650ngy', 'Jellyfish'),
}
ROWS = ['black_fish', 'caterpillar', 'jellyfish']
COLS = ['Original', 'Perturbation A', 'Perturbation B']

VARIANT_FILES = {
    ('jellyfish', 2): 'drawing-output-lk4650ngy_v2.gif',
    ('caterpillar', 2): 'drawing-output-lhlwcbaxr_2v2.gif',
}

INK = '#23252d'
WALL = '#17181c'
REF = '#8f8f98'
FRAME = '#d4d4da'
PATH_CMAP = LinearSegmentedColormap.from_list(
    'path', ['#f6c2ae', '#ef7a58', '#e8362d', '#8c150e'])
TRAIL_CMAP = LinearSegmentedColormap.from_list(
    'trail', ['#fbe3d8', '#f29a7b', '#e8362d', '#5f0e09'])


class PanelData:
    _cache = {}

    def __init__(self, name, variant):
        d = np.load(f'{DATA}/{name}_{variant}.npz')
        shape = tuple(d['mask_shape'])
        self.masks = np.unpackbits(d['masks'], axis=-1, count=shape[-1]).astype(bool).reshape(shape)
        self.obstacle = d['obstacle']
        self.envelope = d['envelope']
        self.first_t = d['first_t']
        self.path = d['path']
        self.path_frames = d['path_frames']
        self.bg = d['bg'].astype(np.float32)
        fname = VARIANT_FILES.get((name, variant), f'{EXAMPLES[name][0]}_{variant}.gif')
        self.gif = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'gifs', name, fname)

    @classmethod
    def get(cls, name, variant):
        key = (name, variant)
        if key not in cls._cache:
            cls._cache[key] = cls(name, variant)
        return cls._cache[key]

    def soft_alpha(self, t):
        im = Image.open(self.gif)
        im.seek(int(t))
        fr = np.asarray(im.convert('RGB'), dtype=np.float32)
        dev = np.abs(fr - self.bg).sum(axis=-1)
        a = np.clip((dev - 35.0) / 130.0, 0.0, 1.0)
        a = a * a * (3 - 2 * a)
        a[self.obstacle] = 0.0
        return a


def setup_axis(ax):
    ax.set_xlim(-0.5, SIZE - 0.5)
    ax.set_ylim(SIZE - 0.5, -0.5)
    ax.set_xticks([])
    ax.set_yticks([])
    ax.set_aspect('equal')
    for s in ax.spines.values():
        s.set_color(FRAME)
        s.set_linewidth(1.0)


def rgba_layer(alpha, color):
    rgba = np.zeros((SIZE, SIZE, 4), dtype=np.float32)
    rgba[..., :3] = to_rgb(color)
    rgba[..., 3] = alpha
    return rgba


def draw_obstacle(ax, pd, zorder=6):
    if not pd.obstacle.any():
        return
    a = ndimage.gaussian_filter(pd.obstacle.astype(np.float32), 1.2)
    a = np.clip((a - 0.25) * 2.2, 0, 1)
    ax.imshow(rgba_layer(a, WALL), zorder=zorder, interpolation='bilinear')


def path_diag(pts):
    if len(pts) < 2:
        return 0.0
    return float(np.hypot(*(pts.max(0) - pts.min(0))))


import matplotlib.patheffects as pe


def draw_path(ax, pts, lw=3.2, zorder=8, dots_every=None, arrow=True, halo=False):
    if len(pts) < 2:
        return
    if path_diag(pts) < 30:
        c = pts.mean(0)
        ax.add_patch(Circle(c, 5, facecolor=PATH_CMAP(0.75), edgecolor='none', zorder=zorder))
        ax.add_patch(Circle(c, 13, facecolor='none', edgecolor=PATH_CMAP(0.45),
                            linewidth=1.6, zorder=zorder))
        return
    seg_pts = pts.reshape(-1, 1, 2)
    segs = np.concatenate([seg_pts[:-1], seg_pts[1:]], axis=1)
    lc = LineCollection(segs, cmap=PATH_CMAP, array=np.linspace(0, 1, len(segs)),
                        linewidths=lw, capstyle='round', zorder=zorder)
    if halo:
        lc.set_path_effects([pe.Stroke(linewidth=lw + 2.0, foreground='white'), pe.Normal()])
    ax.add_collection(lc)
    ax.add_patch(Circle(pts[0], lw * 1.25, facecolor='white',
                        edgecolor=PATH_CMAP(0.0), linewidth=1.6, zorder=zorder + 1))
    if dots_every:
        d = pts[::dots_every]
        t = np.linspace(0, 1, len(pts))[::dots_every]
        ax.scatter(d[:, 0], d[:, 1], s=16, c=t, cmap=PATH_CMAP,
                   zorder=zorder + 1, edgecolors='white', linewidths=0.5)
    if arrow:
        v = pts[-1] - pts[max(0, len(pts) - 4)]
        n = np.hypot(*v)
        if n > 1:
            v = v / n
            ax.annotate('', xy=pts[-1] + v * 14, xytext=pts[-1] - v * 2,
                        arrowprops=dict(arrowstyle='-|>,head_width=0.5,head_length=0.9',
                                        color=PATH_CMAP(1.0), linewidth=2.4),
                        zorder=zorder + 1, annotation_clip=False)


def draw_ref_path(ax, pts, zorder=7):
    if len(pts) < 2:
        return
    if path_diag(pts) < 30:
        c = pts.mean(0)
        ax.add_patch(Circle(c, 13, facecolor='none', edgecolor=REF,
                            linewidth=1.8, linestyle=(0, (3, 2.2)), zorder=zorder))
        return
    ax.plot(pts[:, 0], pts[:, 1], linestyle=(0, (4.2, 3.0)), color=REF,
            linewidth=2.0, zorder=zorder, solid_capstyle='round',
            dash_capstyle='round')


def pick_frames(pd, k):
    f = pd.path_frames
    if len(f) == 0:
        return []
    return [int(f[i]) for i in np.round(np.linspace(0, len(f) - 1, k)).astype(int)]


def make_grid(render_panel, fname, legend_items, note=None,
              legend_fontsize=13, legend_expand=False, title_fontsize=17):
    fig, axes = plt.subplots(3, 3, figsize=(12.9, 13.9))
    fig.subplots_adjust(left=0.055, right=0.985, top=0.955, bottom=0.085,
                        wspace=0.055, hspace=0.055)
    originals = {name: PanelData.get(name, 1) for name in ROWS}
    for r, name in enumerate(ROWS):
        for c, variant in enumerate([1, 2, 3]):
            ax = axes[r][c]
            setup_axis(ax)
            pd = PanelData.get(name, variant)
            render_panel(ax, pd, originals[name] if variant > 1 else None)
            if r == 0:
                ax.set_title(COLS[c], fontsize=title_fontsize, pad=11)
            if c == 0:
                ax.set_ylabel(EXAMPLES[name][1], fontsize=title_fontsize, labelpad=11)
    if legend_expand:
        # one legend per item, laid out with equal gaps: measure real widths
        # first, then distribute the leftover space evenly
        # borderpad ~0 so each bbox hugs its content: layout and centering
        # then work on what is actually visible
        legs = [fig.legend(handles=[h], labels=[l], loc='lower left',
                           bbox_to_anchor=(0, 0.012), frameon=False,
                           fontsize=legend_fontsize, handlelength=2.6,
                           borderpad=0.15)
                for h, l in legend_items]
        fig.canvas.draw()
        widths = [leg.get_window_extent().width / fig.bbox.width for leg in legs]
        span = 0.89
        gap = (span - sum(widths)) / (len(legs) - 1)
        x = 0.5 - span / 2
        anchors = []
        for leg, width in zip(legs, widths):
            anchors.append(x)
            leg.set_bbox_to_anchor((x, 0.012))
            x += width + gap
        # bbox extents differ from visible ink: measure rendered pixels in the
        # legend strip and shift the whole group to true center
        fig.canvas.draw()
        buf = np.asarray(fig.canvas.buffer_rgba())
        strip = buf[int(buf.shape[0] * 0.955):, :, :3].min(axis=-1)
        cols = np.nonzero((strip < 200).any(axis=0))[0]
        if len(cols):
            shift = (buf.shape[1] / 2 - (cols.min() + cols.max()) / 2) / buf.shape[1]
            for leg, ax_x in zip(legs, anchors):
                leg.set_bbox_to_anchor((ax_x + shift, 0.012))
    else:
        fig.legend(handles=[h for h, _ in legend_items],
                   labels=[l for _, l in legend_items],
                   ncol=len(legend_items), frameon=False,
                   fontsize=legend_fontsize, handlelength=2.6,
                   columnspacing=2.2, loc='lower center',
                   bbox_to_anchor=(0.5, 0.028))
    if note:
        fig.text(0.5, 0.012, note, ha='center', fontsize=11, color='#666')
    out = f'{BASE}/{fname}'
    fig.savefig(out, dpi=200)
    plt.close(fig)
    print('wrote', out)


LEG_WALL = Line2D([], [], color=WALL, linewidth=7, solid_capstyle='round')
LEG_PATH = Line2D([], [], color='#e8362d', linewidth=3.2, solid_capstyle='round')
LEG_REF = Line2D([], [], color=REF, linewidth=2.0, linestyle=(0, (4.2, 3.0)))


# ---------------------------------------------------------------- version 1
def v1_panel(ax, pd, orig):
    frames = pick_frames(pd, 6)
    alphas = np.linspace(0.13, 0.85, len(frames))
    for t, a in zip(frames, alphas):
        ax.imshow(rgba_layer(pd.soft_alpha(t) * a, INK), zorder=2, interpolation='bilinear')
    draw_obstacle(ax, pd)
    if orig is not None:
        draw_ref_path(ax, orig.path)
    draw_path(ax, pd.path)


# ---------------------------------------------------------------- version 2
def v2_panel(ax, pd, orig):
    ft = pd.first_t
    img = np.ones((SIZE, SIZE, 4), dtype=np.float32)
    visited = ~np.isnan(ft)
    a = ndimage.gaussian_filter(visited.astype(np.float32), 0.8)
    tvals = np.nan_to_num(ft, nan=0.0)
    tsm = ndimage.gaussian_filter(tvals, 0.8)
    colors = TRAIL_CMAP(np.clip(tsm, 0, 1))[..., :3]
    img[..., :3] = colors
    img[..., 3] = np.clip(a, 0, 1)
    img[~visited & (a < 0.05)] = [1, 1, 1, 0]
    ax.imshow(img, zorder=2, interpolation='bilinear')
    draw_obstacle(ax, pd)
    if orig is not None:
        draw_ref_path(ax, orig.path)


# ---------------------------------------------------------------- version 3
def v3_panel(ax, pd, orig):
    frames = pick_frames(pd, 11)
    for i, t in enumerate(frames):
        u = i / max(len(frames) - 1, 1)
        m = ndimage.gaussian_filter(pd.masks[t].astype(np.float32), 1.4)
        if m.max() < 0.5:
            continue
        ax.contour(m, levels=[0.5], colors=[TRAIL_CMAP(0.12 + 0.88 * u)],
                    linewidths=1.1, zorder=2)
    draw_obstacle(ax, pd)
    if orig is not None:
        draw_ref_path(ax, orig.path)


# ---------------------------------------------------------------- version 4
def v4_panel(ax, pd, orig):
    f = pd.path_frames
    if len(f):
        t_start = int(f[0])
        t_key = int(f[int(len(f) * 0.7)])
        ax.imshow(rgba_layer(pd.soft_alpha(t_start) * 0.18, INK), zorder=2,
                  interpolation='bilinear')
        ax.imshow(rgba_layer(pd.soft_alpha(t_key) * 0.9, INK), zorder=2,
                  interpolation='bilinear')
    draw_obstacle(ax, pd)
    if orig is not None:
        draw_ref_path(ax, orig.path)
    draw_path(ax, pd.path, lw=2.6, dots_every=6)


# ------------------------------------------------------- version 5, take 2
def extend_to_edges(obst, reach=45):
    # a stroke whose end stops just short of the canvas edge was clipped by
    # detection, not by the artist: run it out to the border
    lbl, n = ndimage.label(obst)
    H, W = obst.shape
    for i in range(1, n + 1):
        ys, xs = np.nonzero(lbl == i)
        if 0 < xs.min() < reach:
            rows = ys[xs <= xs.min() + 2]
            obst[rows.min():rows.max() + 1, :xs.min()] = True
        if W - 1 - reach < xs.max() < W - 1:
            rows = ys[xs >= xs.max() - 2]
            obst[rows.min():rows.max() + 1, xs.max():] = True
    return obst


def clean_obstacle(pd):
    if not hasattr(pd, '_obstacle2'):
        obst = pd.obstacle.copy()
        corners = np.concatenate([pd.bg[:5, :5].reshape(-1, 3), pd.bg[:5, -5:].reshape(-1, 3),
                                  pd.bg[-5:, :5].reshape(-1, 3), pd.bg[-5:, -5:].reshape(-1, 3)])
        bgcol = np.median(corners, axis=0)
        if np.abs(bgcol - [255, 0, 0]).sum() < 60:
            # on the red canvas the drawn strokes render cyan; the static test
            # misses stroke pixels that animated white bands keep covering
            cyan = (pd.bg[..., 0] < 90) & (pd.bg[..., 1] > 140) & (pd.bg[..., 2] > 140)
            obst |= cyan
        obst = ndimage.binary_closing(obst, structure=np.ones((7, 7)))
        obst = ndimage.binary_closing(obst, structure=np.ones((3, 61)))
        obst = ndimage.binary_fill_holes(obst)
        obst = ndimage.binary_opening(obst, structure=np.ones((3, 3)))
        if obst.any():
            obst = extend_to_edges(obst)
        pd._obstacle2 = obst
    return pd._obstacle2


def draw_obstacle_solid(ax, obst, zorder=6):
    if not obst.any():
        return
    a = ndimage.gaussian_filter(obst.astype(np.float32), 1.0)
    a = np.clip((a - 0.35) * 3.0, 0, 1)
    ax.imshow(rgba_layer(a, WALL), zorder=zorder, interpolation='bilinear')


def v5b_panel(ax, pd, orig):
    obst = clean_obstacle(pd)
    keepout = ndimage.binary_dilation(obst, iterations=2)
    if orig is not None:
        eo = ndimage.gaussian_filter(orig.envelope.astype(np.float32), 1.5)
        ax.imshow(rgba_layer(np.clip(eo * 1.4, 0, 1) * 0.14, '#55565e'),
                  zorder=1, interpolation='bilinear')
        ax.contour(eo, levels=[0.5], colors=[REF], linewidths=1.3,
                    linestyles='dashed', zorder=2)
    env = pd.envelope & ~keepout
    e = ndimage.gaussian_filter(env.astype(np.float32), 1.5)
    ax.imshow(rgba_layer(np.clip(e * 1.4, 0, 1) * 0.16, '#e8362d'),
              zorder=3, interpolation='bilinear')
    ax.contour(e, levels=[0.5], colors=['#e8362d'], linewidths=1.1, zorder=4)
    f = pd.path_frames
    if len(f):
        t_key = int(f[int(len(f) * 0.7)])
        alpha = pd.soft_alpha(t_key)
        alpha[keepout] = 0.0
        ax.imshow(rgba_layer(alpha * 0.85, INK), zorder=5, interpolation='bilinear')
    draw_obstacle_solid(ax, obst)
    draw_path(ax, pd.path, lw=2.4, arrow=True)


# ---------------------------------------------------------------- version 5
def v5_panel(ax, pd, orig):
    if orig is not None:
        eo = ndimage.gaussian_filter(orig.envelope.astype(np.float32), 1.5)
        ax.imshow(rgba_layer(np.clip(eo * 1.4, 0, 1) * 0.14, '#55565e'),
                  zorder=1, interpolation='bilinear')
        ax.contour(eo, levels=[0.5], colors=[REF], linewidths=1.3,
                    linestyles='dashed', zorder=2)
    e = ndimage.gaussian_filter(pd.envelope.astype(np.float32), 1.5)
    ax.imshow(rgba_layer(np.clip(e * 1.4, 0, 1) * 0.16, '#e8362d'),
              zorder=3, interpolation='bilinear')
    ax.contour(e, levels=[0.5], colors=['#e8362d'], linewidths=1.1, zorder=4)
    f = pd.path_frames
    if len(f):
        t_key = int(f[int(len(f) * 0.7)])
        ax.imshow(rgba_layer(pd.soft_alpha(t_key) * 0.85, INK), zorder=5,
                  interpolation='bilinear')
    draw_obstacle(ax, pd)
    draw_path(ax, pd.path, lw=2.4, arrow=True)


BEING = '#bf4136'


def v5c_panel(ax, pd, orig):
    obst = clean_obstacle(pd)
    keepout = ndimage.binary_dilation(obst, iterations=2)
    if orig is not None:
        eo_mask = ndimage.binary_fill_holes(orig.envelope)
        eo = ndimage.gaussian_filter(eo_mask.astype(np.float32), 2.0)
        ax.imshow(rgba_layer(np.clip(eo * 1.4, 0, 1) * 0.13, '#55565e'),
                  zorder=1, interpolation='bilinear')
        ax.contour(eo, levels=[0.5], colors=[REF], linewidths=1.3,
                    linestyles='dashed', zorder=2)
    env = pd.envelope & ~keepout
    e = ndimage.gaussian_filter(env.astype(np.float32), 2.5)
    ax.imshow(rgba_layer(np.clip(e * 1.4, 0, 1) * 0.13, '#e8362d'),
              zorder=3, interpolation='bilinear')
    ax.contour(e, levels=[0.5], colors=['#e8362d'], linewidths=0.8,
                alpha=0.85, zorder=4)
    f = pd.path_frames
    if len(f):
        t_key = int(f[int(len(f) * 0.7)])
        alpha = pd.soft_alpha(t_key)
        alpha[keepout] = 0.0
        ax.imshow(rgba_layer(alpha * 0.9, BEING), zorder=5, interpolation='bilinear')
    draw_obstacle_solid(ax, obst)
    draw_path(ax, pd.path, lw=2.4, arrow=True, halo=True)


def v5d_panel(ax, pd, orig):
    obst = clean_obstacle(pd)
    keepout = ndimage.binary_dilation(obst, iterations=2)
    if orig is not None:
        eo_mask = ndimage.binary_fill_holes(orig.envelope)
        eo = ndimage.gaussian_filter(eo_mask.astype(np.float32), 2.0)
        ax.imshow(rgba_layer(np.clip(eo * 1.4, 0, 1) * 0.13, '#55565e'),
                  zorder=1, interpolation='bilinear')
        ax.contour(eo, levels=[0.5], colors=[REF], linewidths=1.3,
                    linestyles='dashed', zorder=2)
    env = pd.envelope & ~keepout
    e = ndimage.gaussian_filter(env.astype(np.float32), 2.5)
    ax.imshow(rgba_layer(np.clip(e * 1.4, 0, 1) * 0.18, '#e8362d'),
              zorder=3, interpolation='bilinear')
    ax.contour(e, levels=[0.5], colors=['#e8362d'], linewidths=0.9,
                alpha=0.9, zorder=4)
    draw_obstacle_solid(ax, obst)
    draw_path(ax, pd.path, lw=2.4, arrow=True, halo=True)


def render_v5d():
    make_grid(v5d_panel, 'perturbation_figure_v5_envelope_v4.png',
              [(LEG_WALL, 'drawn perturbation'),
               (Patch(facecolor='#f6c4bc', edgecolor='#e8362d', linewidth=1.1), 'region swept'),
               (Patch(facecolor='#e4e4e7', edgecolor=REF, linewidth=1.1, linestyle='--'), 'region swept (original)'),
               (LEG_PATH, 'motion path')],
              note='Shaded regions show every pixel the pattern occupied during the animation.')


def render_v5e():
    make_grid(v5d_panel, 'perturbation_figure_v5_envelope_v5.png',
              [(LEG_WALL, 'drawn perturbation'),
               (Patch(facecolor='#f6c4bc', edgecolor='#e8362d', linewidth=1.1), 'region swept'),
               (Patch(facecolor='#e4e4e7', edgecolor=REF, linewidth=1.1, linestyle='--'), 'region swept (original)'),
               (LEG_PATH, 'motion path')],
              legend_fontsize=17, legend_expand=True)


TTC_FACES = {
    'Helvetica Neue Bold': '/System/Library/Fonts/HelveticaNeue.ttc',
    'Optima Bold': '/System/Library/Fonts/Optima.ttc',
    'Charter Bold': '/System/Library/Fonts/Supplemental/Charter.ttc',
    'Avenir Next Demi Bold': '/System/Library/Fonts/Avenir Next.ttc',
}


def ensure_bold_faces():
    # macOS ships these bold faces inside .ttc collections that matplotlib
    # cannot select weights from; extract each face to its own ttf
    from fontTools.ttLib import TTCollection
    from matplotlib import font_manager
    font_dir = os.path.join(os.path.dirname(os.path.abspath(__file__)), 'fonts')
    os.makedirs(font_dir, exist_ok=True)
    for face, src in TTC_FACES.items():
        out = f'{font_dir}/{face.replace(" ", "_")}.ttf'
        if not os.path.exists(out):
            tc = TTCollection(src, lazy=True)
            for f in tc.fonts:
                if f['name'].getDebugName(4) == face:
                    f.save(out)
                    break
        font_manager.fontManager.addfont(out)


FONT_OPTIONS = [
    # Georgia bold runs wide: 17pt keeps the legend from colliding
    ('georgia_bold', {'font.family': 'serif', 'font.serif': ['Georgia'],
                      'font.weight': 'bold', 'axes.titleweight': 'bold',
                      'axes.labelweight': 'bold'}, 16),
    ('helvetica_bold', {'font.family': 'sans-serif', 'font.sans-serif': ['Helvetica Neue'],
                        'font.weight': 'bold', 'axes.titleweight': 'bold',
                        'axes.labelweight': 'bold'}),
    ('avenir_demibold', {'font.family': 'sans-serif', 'font.sans-serif': ['Avenir Next'],
                         'font.weight': 'demibold', 'axes.titleweight': 'demibold',
                         'axes.labelweight': 'demibold'}),
    ('charter_bold', {'font.family': 'serif', 'font.serif': ['Charter'],
                      'font.weight': 'bold', 'axes.titleweight': 'bold',
                      'axes.labelweight': 'bold'}),
    ('optima_bold', {'font.family': 'sans-serif', 'font.sans-serif': ['Optima'],
                     'font.weight': 'bold', 'axes.titleweight': 'bold',
                     'axes.labelweight': 'bold'}),
]


def fill_small_holes(mask, max_hole=400):
    filled = ndimage.binary_fill_holes(mask)
    holes = filled & ~mask
    lbl, n = ndimage.label(holes)
    out = mask.copy()
    for i in range(1, n + 1):
        comp = lbl == i
        if comp.sum() <= max_hole:
            out |= comp
    return out


def v5f_panel(ax, pd, orig):
    # like v5d, but the original envelope keeps its real topology
    # (jellyfish is a donut, not a disc); only speck holes get filled
    obst = clean_obstacle(pd)
    keepout = ndimage.binary_dilation(obst, iterations=2)
    if orig is not None:
        eo_mask = fill_small_holes(orig.envelope)
        eo = ndimage.gaussian_filter(eo_mask.astype(np.float32), 2.0)
        ax.imshow(rgba_layer(np.clip(eo * 1.4, 0, 1) * 0.13, '#55565e'),
                  zorder=1, interpolation='bilinear')
        ax.contour(eo, levels=[0.5], colors=[REF], linewidths=1.3,
                    linestyles='dashed', zorder=2)
    env = pd.envelope & ~keepout
    e = ndimage.gaussian_filter(env.astype(np.float32), 2.5)
    ax.imshow(rgba_layer(np.clip(e * 1.4, 0, 1) * 0.18, '#e8362d'),
              zorder=3, interpolation='bilinear')
    ax.contour(e, levels=[0.5], colors=['#e8362d'], linewidths=0.9,
                alpha=0.9, zorder=4)
    draw_obstacle_solid(ax, obst)
    draw_path(ax, pd.path, lw=2.4, arrow=True, halo=True)


def render_charter_v2():
    ensure_bold_faces()
    os.makedirs(f'{BASE}/v5_font_options', exist_ok=True)
    rc = {'font.family': 'serif', 'font.serif': ['Charter'],
          'axes.titleweight': 'bold', 'axes.labelweight': 'bold'}
    with plt.rc_context(rc):
        make_grid(v5f_panel, 'v5_font_options/v5_v5_charter_v2.png',
                  [(LEG_WALL, 'drawn perturbation'),
                   (Patch(facecolor='#f6c4bc', edgecolor='#e8362d', linewidth=1.1), 'region swept'),
                   (Patch(facecolor='#e4e4e7', edgecolor=REF, linewidth=1.1, linestyle='--'), 'region swept (original)'),
                   (LEG_PATH, 'motion path')],
                  legend_fontsize=18, legend_expand=True, title_fontsize=19)


def render_font_options():
    ensure_bold_faces()
    os.makedirs(f'{BASE}/v5_font_options', exist_ok=True)
    for opt in FONT_OPTIONS:
        label, rc = opt[0], opt[1]
        legend_fs = opt[2] if len(opt) > 2 else 18
        with plt.rc_context(rc):
            make_grid(v5d_panel, f'v5_font_options/v5_v5_{label}.png',
                      [(LEG_WALL, 'drawn perturbation'),
                       (Patch(facecolor='#f6c4bc', edgecolor='#e8362d', linewidth=1.1), 'region swept'),
                       (Patch(facecolor='#e4e4e7', edgecolor=REF, linewidth=1.1, linestyle='--'), 'region swept (original)'),
                       (LEG_PATH, 'motion path')],
                      legend_fontsize=legend_fs, legend_expand=True, title_fontsize=19)


def render_v5c():
    make_grid(v5c_panel, 'perturbation_figure_v5_envelope_v3.png',
              [(LEG_WALL, 'drawn perturbation'),
               (Patch(facecolor=BEING, edgecolor='none'), 'pattern (late frame)'),
               (Patch(facecolor='#f8d3cd', edgecolor='#e8362d', linewidth=1.1), 'region swept'),
               (Patch(facecolor='#e4e4e7', edgecolor=REF, linewidth=1.1, linestyle='--'), 'region swept (original)'),
               (LEG_PATH, 'motion path')],
              note='Shaded regions show every pixel the pattern occupied during the animation.')


def render_v5b():
    make_grid(v5b_panel, 'perturbation_figure_v5_envelope_v2.png',
              [(LEG_WALL, 'drawn perturbation'),
               (Patch(facecolor='#f8d3cd', edgecolor='#e8362d', linewidth=1.1), 'region swept'),
               (Patch(facecolor='#e4e4e7', edgecolor=REF, linewidth=1.1, linestyle='--'), 'region swept (original)'),
               (LEG_PATH, 'motion path')],
              note='Shaded regions show every pixel the pattern occupied during the animation.')


if __name__ == '__main__':
    import sys
    if sys.argv[1:] == ['v5b']:
        render_v5b()
        raise SystemExit
    if sys.argv[1:] == ['v5c']:
        render_v5c()
        raise SystemExit
    if sys.argv[1:] == ['v5d']:
        render_v5d()
        raise SystemExit
    if sys.argv[1:] == ['v5e']:
        render_v5e()
        raise SystemExit
    if sys.argv[1:] == ['fonts']:
        render_font_options()
        raise SystemExit
    if sys.argv[1:] == ['charter2']:
        render_charter_v2()
        raise SystemExit
    make_grid(v1_panel, 'perturbation_figure_v1_ghosts.png',
              [(LEG_WALL, 'drawn perturbation'),
               (LEG_PATH, 'motion path (light = early, dark = late)'),
               (LEG_REF, 'original path')],
              note='Ghosted frames show the pattern at six evenly spaced times; opacity increases with time.')
    make_grid(v2_panel, 'perturbation_figure_v2_timefield.png',
              [(LEG_WALL, 'drawn perturbation'),
               (Patch(facecolor=TRAIL_CMAP(0.15), edgecolor='none'), 'visited early'),
               (Patch(facecolor=TRAIL_CMAP(0.85), edgecolor='none'), 'visited late'),
               (LEG_REF, 'original path')],
              note='Each pixel is colored by the first time the pattern occupied it.')
    make_grid(v3_panel, 'perturbation_figure_v3_contours.png',
              [(LEG_WALL, 'drawn perturbation'),
               (Line2D([], [], color=TRAIL_CMAP(0.15), linewidth=1.4), 'silhouette (early)'),
               (Line2D([], [], color=TRAIL_CMAP(0.9), linewidth=1.4), 'silhouette (late)'),
               (LEG_REF, 'original path')],
              note='Silhouette outlines at eleven evenly spaced times, colored light → dark with time.')
    make_grid(v4_panel, 'perturbation_figure_v4_keyframe.png',
              [(LEG_WALL, 'drawn perturbation'),
               (LEG_PATH, 'motion path (light = early, dark = late)'),
               (LEG_REF, 'original path')],
              note='One late keyframe (dark) and the starting pose (faint); dots mark equal time steps.')
    make_grid(v5_panel, 'perturbation_figure_v5_envelope.png',
              [(LEG_WALL, 'drawn perturbation'),
               (Patch(facecolor='#f8d3cd', edgecolor='#e8362d', linewidth=1.1), 'region swept'),
               (Patch(facecolor='#e4e4e7', edgecolor=REF, linewidth=1.1, linestyle='--'), 'region swept (original)'),
               (LEG_PATH, 'motion path')],
              note='Shaded regions show every pixel the pattern occupied during the animation.')
