import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Run with Python 3 and Pillow. PYTHON can point to a virtual environment.
const root = fileURLToPath(new URL('../../', import.meta.url));
const generator = String.raw`
from io import BytesIO
from pathlib import Path
from shutil import copyfile
from struct import pack

from PIL import Image, ImageDraw

source = Path("docs/design/v2.1/logo-drafts/logo_03_arch_a_baton.png")
resources = Path("app/resources")
master = resources / "brand/aistro-logo-1024.png"
background = "#0F1012"
resample = Image.Resampling.LANCZOS

with Image.open(source) as draft:
    if draft.size != (1024, 1024):
        raise ValueError("Expected a 1024x1024 brand source")
    original = draft.convert("RGBA")

master.parent.mkdir(parents=True, exist_ok=True)
copyfile(source, master)
original.resize((512, 512), resample).save(resources / "icon.png")

sizes = (16, 24, 32, 48, 64, 128, 256)
directory = bytearray(pack("<HHH", 0, 1, len(sizes)))
payload = bytearray()
for size in sizes:
    frame = BytesIO()
    original.resize((size, size), resample).save(frame, format="PNG")
    data = frame.getvalue()
    directory.extend(pack("<BBBBHHII", size % 256, size % 256, 0, 0, 1, 32,
                          len(data), 6 + 16 * len(sizes) + len(payload)))
    payload.extend(data)
(resources / "icon.ico").write_bytes(directory + payload)

# Recover the bright mark with soft edges from the dark, flattened source.
alpha = original.getchannel("R").point(
    [max(0, min(255, round((value - 35) * 255 / 55))) for value in range(256)]
)
mark = original.copy()
mark.putalpha(alpha)
mark = mark.crop(alpha.getbbox())

def centered_mark(size, fraction):
    canvas = Image.new("RGBA", size, background)
    logo = mark.copy()
    limit = round(min(size) * fraction)
    logo.thumbnail((limit, limit), resample)
    canvas.alpha_composite(logo, ((size[0] - logo.width) // 2, (size[1] - logo.height) // 2))
    return canvas

adaptive_xml = """<?xml version="1.0" encoding="utf-8"?>
<adaptive-icon xmlns:android="http://schemas.android.com/apk/res/android">
    <background android:drawable="@color/ic_launcher_background"/>
    <foreground android:drawable="@mipmap/ic_launcher_foreground"/>
</adaptive-icon>
"""
color_xml = f"""<?xml version="1.0" encoding="utf-8"?>
<resources>
    <color name="ic_launcher_background">{background}</color>
</resources>
"""
densities = {"mdpi": 48, "hdpi": 72, "xhdpi": 96, "xxhdpi": 144, "xxxhdpi": 192}
for platform in ("mobile", "tablet"):
    res = Path(f"app/{platform}/android/app/src/main/res")
    (res / "values/ic_launcher_background.xml").write_text(color_xml, encoding="utf-8", newline="\n")
    for name in ("ic_launcher", "ic_launcher_round"):
        (res / "mipmap-anydpi-v26" / f"{name}.xml").write_text(adaptive_xml, encoding="utf-8", newline="\n")
    for density, size in densities.items():
        mipmap = res / f"mipmap-{density}"
        icon = centered_mark((size, size), 0.64)
        icon.save(mipmap / "ic_launcher.png")
        mask = Image.new("L", (size * 4, size * 4))
        ImageDraw.Draw(mask).ellipse((0, 0, mask.width - 1, mask.height - 1), fill=255)
        icon.putalpha(mask.resize(icon.size, resample))
        icon.save(mipmap / "ic_launcher_round.png")

        adaptive_size = size * 108 // 48
        # 44% of the 108dp layer is 72% of the 66dp safe zone.
        centered_mark((adaptive_size, adaptive_size), 0.44).save(mipmap / "ic_launcher_foreground.png")

    splash_paths = [res / "drawable/splash.png", *res.glob("drawable-port-*/splash.png"),
                    *res.glob("drawable-land-*/splash.png")]
    for splash in splash_paths:
        with Image.open(splash) as existing:
            size = existing.size
        centered_mark(size, 0.30).convert("RGB").save(splash, optimize=True)
    print(f"{platform}: 15 launcher PNGs, {len(splash_paths)} splash PNGs")
`;

const commands = process.env.PYTHON
  ? [[process.env.PYTHON]]
  : process.platform === 'win32' ? [['python'], ['py', '-3']] : [['python3'], ['python']];

for (const [command, ...args] of commands) {
  const probe = spawnSync(command, [...args, '-c', 'from PIL import Image; Image.Resampling.LANCZOS'], { stdio: 'ignore' });
  if (probe.error && probe.error.code !== 'ENOENT') throw probe.error;
  if (probe.status !== 0) continue;
  const result = spawnSync(command, [...args, '-c', generator], { cwd: root, stdio: 'inherit' });
  if (result.error) throw result.error;
  process.exit(result.status ?? 1);
}

console.error('Python 3 with Pillow is required. Set PYTHON to the Python executable.');
process.exitCode = 1;
