from pathlib import Path

import matplotlib

matplotlib.use("Agg")

import matplotlib.pyplot as plt
from PIL import Image


PANEL_SPECS = [
    ("a", "activation-lab-output-1hno91tpi_a.gif", 27),
    ("b", "activation-lab-output-oc38ljsgg_b.gif", 27),
    ("c", "activation-lab-output-1kf9rs6w4_c.gif", 19),
    ("d", "activation-lab-output-xs6c095fq_d.gif", 29),
    ("e", "activation-lab-output-7v76jgji0_e.gif", 27),
    ("f", "activation-lab-output-g1w7nskuh_f.gif", 24),
    ("g", "activation-lab-output-6q6k54vrp_g.gif", 31),
    ("h", "activation-lab-output-enqnro76u_h.gif", 45),
    ("i", "activation-lab-output-u3cgt1jm4_I.gif", 45),
]


def load_frame(path: Path, frame_number: int) -> Image.Image:
    """Load a 1-based frame from an animated GIF and composite it over white."""
    with Image.open(path) as gif:
        frame_index = frame_number - 1
        if frame_index < 0 or frame_index >= getattr(gif, "n_frames", 1):
            raise ValueError(
                f"{path.name} only has {gif.n_frames} frames; requested frame {frame_number}."
            )
        gif.seek(frame_index)
        frame = gif.convert("RGBA")

    background = Image.new("RGBA", frame.size, (255, 255, 255, 255))
    return Image.alpha_composite(background, frame).convert("RGB")


def main() -> None:
    repo_root = Path(__file__).resolve().parent
    input_dir = repo_root / "gifs"
    output_path = repo_root / "complexifying_2.png"

    plt.rcParams.update(
        {
            "font.family": "DejaVu Sans",
            "font.size": 11,
            "figure.facecolor": "white",
            "axes.facecolor": "white",
        }
    )

    fig, axes = plt.subplots(3, 3, figsize=(9, 9), dpi=300)
    axes = axes.flatten()

    for ax, (panel_label, filename, frame_number) in zip(axes, PANEL_SPECS):
        frame = load_frame(input_dir / filename, frame_number)
        ax.imshow(frame)
        ax.set_axis_off()
        ax.add_patch(
            plt.Rectangle(
                (0, 0),
                1,
                1,
                transform=ax.transAxes,
                fill=False,
                edgecolor="black",
                linewidth=0.5,
                clip_on=False,
            )
        )
        ax.text(
            0.03,
            0.97,
            panel_label,
            transform=ax.transAxes,
            va="top",
            ha="left",
            fontsize=14,
            fontweight="bold",
            color="black",
            bbox=dict(boxstyle="round,pad=0.18", facecolor="white", edgecolor="none", alpha=0.9),
        )

    fig.subplots_adjust(left=0.01, right=0.99, bottom=0.01, top=0.99, wspace=0.03, hspace=0.03)
    output_path.parent.mkdir(parents=True, exist_ok=True)
    fig.savefig(output_path, dpi=300)
    plt.close(fig)


if __name__ == "__main__":
    main()
