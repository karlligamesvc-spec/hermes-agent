"""hc-1382 background removal on APEX Desktop that keeps the photo's own pixels.

A product photo for a marketplace main image must show the real product: a generative "change the background"
redraws it. This tool only decides, per pixel, how much of it is the subject (BiRefNet, run on this computer's CPU
by onnxruntime) and never touches a pixel's colour. ``cut`` writes two PNGs per photo, both the photo's own size:

    <name>-cutout.png   the photo's RGB unchanged, with the mask as alpha (transparent background)
    <name>-white.png    the subject on pure white RGB(255,255,255); fully opaque pixels are the photo's own

**Off means nothing.** Desktop's main process settles ``desktop_features.matting`` (or the install switch
``APEXNODES_MATTING``) into ``APEX_MATTING_ACTIVE=1`` before the engine starts (electron/apex-matting.ts); only then
does the platform send the skill that uses this tool. Without it, as in every cloud container, the tool refuses.

**Where it runs.** onnxruntime publishes no Intel-Mac wheel, and its Mac wheel (with numpy's) needs macOS 14, while
APEX Desktop runs from macOS 13.5. The checks therefore run before either package is imported, and each refusal is
one line the platform skill relays: switched off, not Apple silicon, macOS below 14, too little memory, or a build
without the packages. The weights (about 224 MB, MIT) come from APEX COS on first use (``media_tools.ensure_matting``).

    $APEX_PYTHON -m apex_overlay.matting check                         can it run here; reads only, prints JSON
    $APEX_PYTHON -m apex_overlay.matting prepare                       download the weights once
    $APEX_PYTHON -m apex_overlay.matting cut <图片>... [--out-dir 文件夹]  one JSON line per photo

The model input and the mask are ported from rembg (github.com/danielgatis/rembg at 2d7be395:
``sessions/base.py`` ``BaseSession.normalize``, ``sessions/birefnet_general.py`` ``predict``), not imported: rembg
itself pulls in scipy, scikit-image and pymatting. Its license is kept in ``REMBG_LICENSE`` below.
"""

from __future__ import annotations

import argparse
import importlib.util
import json
import os
import platform
import shutil
import sys
import sysconfig
import time
from pathlib import Path

from apex_overlay import media_tools

SWITCH_ENV = 'APEX_MATTING_ACTIVE'
#: onnxruntime's and numpy's macOS wheels for this Python are built for macOS 14 (cp314 macosx_14_0_arm64).
MIN_MACOS = (14, 0)
#: Below this much installed memory the model does not run. Public reports put BiRefNet's peak at 1024² around 6 GB
#: (an 8 GB computer, with APEX itself running, swaps or is killed); 16 GB computers run it. To be re-measured on real
#: 8 GB and 16 GB machines (hc-1382 PR), then tightened or relaxed here.
MIN_MEMORY = 12 * 1024 ** 3
#: Room kept free on the cache's disk beyond the download itself.
DISK_MARGIN = 256 * 1024 ** 2
#: Mask values at or above SOLID count as fully subject, at or below CLEAR as fully background (on 0-255). Without it a
#: confidently-subject pixel at 253 would be lightened on white, and a background pixel at 2 would not be pure white.
SOLID = 250
CLEAR = 5
CUTOUT_SUFFIX = '-cutout.png'
WHITE_SUFFIX = '-white.png'

UNAVAILABLE = 'APEX matting unavailable'
SAY = {
    'off': '这台电脑上的 APEX 还没有开放抠图。',
    'platform': '抠图只能在 APEX Desktop（Apple 芯片的 Mac 或 Windows 电脑）上用。',
    'intel-mac': '抠图要 Apple 芯片的 Mac，这台是 Intel 芯片的 Mac，用不了。',
    'macos': '抠图要 macOS 14 或更新的系统，这台 Mac 是 macOS {version}，升级系统后才能用。',
    'memory': '这台电脑内存是 {gb} GB，抠图模型要 16 GB 内存的电脑才跑得动，这台用不了。',
    'runtime': '这个版本的 APEX 没带抠图组件，更新 APEX 后再试。',
    'disk': '磁盘空间不够：第一次抠图要下载约 {mb} MB 的模型，先腾出空间再试。',
    'out-of-memory': '抠图时内存不够，没做完。关掉一些应用后再试，或换一张小一点的图。',
}


class Unavailable(Exception):
    """The tool cannot run here. ``reason`` is a key of ``SAY``; ``str()`` is the sentence for the user."""

    def __init__(self, reason: str, **values):
        self.reason = reason
        super().__init__(SAY[reason].format(**values))


def switch_on() -> bool:
    """Desktop settled the matting switch on for this engine."""
    return os.environ.get(SWITCH_ENV, '').strip() == '1'


def _macos_version() -> tuple[int, ...]:
    release = platform.mac_ver()[0]
    try:
        return tuple(int(part) for part in release.split('.'))
    except ValueError:
        return (0,)


def refusal() -> Unavailable | None:
    """Why the tool cannot run on this computer, or None. Imports neither onnxruntime nor numpy: on macOS 13 their
    binaries must never be loaded."""
    if not switch_on():
        return Unavailable('off')
    system = platform.system()
    if system == 'Darwin':
        if platform.machine() != 'arm64':
            return Unavailable('intel-mac')
        if _macos_version() < MIN_MACOS:
            return Unavailable('macos', version=platform.mac_ver()[0] or '?')
    elif system != 'Windows' or sysconfig.get_platform() != 'win-amd64':
        return Unavailable('platform')
    import psutil
    total = psutil.virtual_memory().total
    if total < MIN_MEMORY:
        return Unavailable('memory', gb=round(total / 1024 ** 3))
    if importlib.util.find_spec('onnxruntime') is None or importlib.util.find_spec('numpy') is None:
        return Unavailable('runtime')
    return None


def _ensure_weights() -> Path:
    """The pinned weights, downloaded first when missing (with room on the disk checked before)."""
    if not media_tools.matting_weights_ready():
        spec = media_tools.matting_pin()
        cache = media_tools.tool_cache('matting')
        existing = cache
        while not existing.exists() and existing != existing.parent:
            existing = existing.parent
        if shutil.disk_usage(existing).free < spec['bytes'] + DISK_MARGIN:
            raise Unavailable('disk', mb=round(spec['bytes'] / 1024 ** 2))
        print(f'第一次抠图：正在下载模型（约 {round(spec["bytes"] / 1024 ** 2)} MB，只下载这一次）……', file=sys.stderr, flush=True)
    return media_tools.ensure_matting()


# ── the model: rembg's BiRefNet pre- and post-processing ────────────────────

def model_input(image, size: int, mean, std):
    """The (1, 3, size, size) float32 tensor BiRefNet takes: rembg ``BaseSession.normalize``.

    Resized with LANCZOS, scaled by the image's brightest value (as rembg does, not by 255), then each channel
    centred and scaled by ImageNet's mean and std through a 256-entry lookup.
    """
    import numpy as np
    from PIL import Image

    resized = image.convert('RGB').resize((size, size), Image.Resampling.LANCZOS)
    pixels = np.asarray(resized)
    levels = np.arange(256, dtype=np.float64) / max(int(pixels.max()), 1e-6)
    tensor = np.empty((1, 3, size, size), dtype=np.float32)
    for channel in range(3):
        lookup = ((levels - mean[channel]) / std[channel]).astype(np.float32)
        tensor[0, channel] = lookup[pixels[:, :, channel]]
    return tensor


def mask_from_output(output, image_size: tuple[int, int]):
    """The model's logits as an 'L' mask of ``image_size``: rembg ``BiRefNetSessionGeneral.predict``.

    Sigmoid, stretched to the full 0-1 range, to 8 bits, resized back with LANCZOS. A flat output (no subject told
    apart) is all background rather than rembg's division by zero.
    """
    import numpy as np
    from PIL import Image

    with np.errstate(over='ignore'):
        pred = 1 / (1 + np.exp(-output[:, 0, :, :].astype(np.float64)))
    high, low = float(pred.max()), float(pred.min())
    pred = np.zeros_like(pred) if high - low < 1e-6 else (pred - low) / (high - low)
    mask = Image.fromarray((np.squeeze(pred) * 255).astype(np.uint8))
    return mask.resize(image_size, Image.Resampling.LANCZOS)


def settle(mask):
    """``SOLID`` and above become 255, ``CLEAR`` and below 0; edges in between stay soft."""
    return mask.point([0 if value <= CLEAR else 255 if value >= SOLID else value for value in range(256)])


# ── photos in and out ───────────────────────────────────────────────────────

def load(path: Path):
    """The photo as the user sees it (EXIF orientation applied): its RGB, its own alpha if it has one, its colour
    profile. HEIC opens too when pillow-heif is there."""
    from PIL import Image, ImageOps
    try:
        from pillow_heif import register_heif_opener
        register_heif_opener()
    except ImportError:
        pass
    with Image.open(path) as opened:
        image = ImageOps.exif_transpose(opened)
        icc = opened.info.get('icc_profile')
        has_alpha = 'A' in image.getbands() or (image.mode == 'P' and 'transparency' in image.info)
        alpha = image.convert('RGBA').getchannel('A') if has_alpha else None
        rgb = image.convert('RGB')
    return rgb, alpha, icc


def compose(rgb, mask, own_alpha=None):
    """The two results for one photo: (RGBA cut-out, RGB on white). The cut-out's colour channels are ``rgb`` byte
    for byte; a pixel already transparent in the photo stays so."""
    from PIL import Image, ImageChops

    alpha = mask if own_alpha is None else ImageChops.darker(mask, own_alpha)
    cutout = rgb.copy()
    cutout.putalpha(alpha)
    white = Image.composite(rgb, Image.new('RGB', rgb.size, (255, 255, 255)), alpha)
    return cutout, white


def outputs_for(source: Path, out_dir: Path | None) -> tuple[Path, Path]:
    folder = out_dir or source.parent
    return folder / f'{source.stem}{CUTOUT_SUFFIX}', folder / f'{source.stem}{WHITE_SUFFIX}'


class Matting:
    """One loaded model, reused for every photo of a call."""

    def __init__(self, weights: Path):
        import onnxruntime as ort

        spec = media_tools.matting_pin()
        options = ort.SessionOptions()
        # The arena keeps the peak allocation for the session's life; without it memory goes back after each photo.
        options.enable_cpu_mem_arena = False
        options.log_severity_level = 3
        self.session = ort.InferenceSession(str(weights), sess_options=options, providers=['CPUExecutionProvider'])
        #: onnxruntime reports a failed allocation as one of its own exception types, not MemoryError.
        from onnxruntime.capi import onnxruntime_pybind11_state as state
        self.failures = (state.RuntimeException, state.Fail)
        self.input_name = self.session.get_inputs()[0].name
        self.size = spec['input']['size']
        self.mean, self.std = spec['input']['mean'], spec['input']['std']

    def mask(self, rgb):
        output = self.session.run(None, {self.input_name: model_input(rgb, self.size, self.mean, self.std)})[0]
        return settle(mask_from_output(output, rgb.size))


def cut(sources: list[Path], out_dir: Path | None = None, model: Matting | None = None):
    """Cut out every photo; yields one report per photo. Raises ``Unavailable`` before any work when it cannot run."""
    import numpy as np

    missing = [str(source) for source in sources if not source.is_file()]
    if missing:
        raise FileNotFoundError(f'找不到这些图片：{", ".join(missing)}')
    if out_dir is not None:
        out_dir.mkdir(parents=True, exist_ok=True)
    if model is None:
        problem = refusal()
        if problem is not None:
            raise problem
        model = Matting(_ensure_weights())
    for source in sources:
        started = time.monotonic()
        rgb, own_alpha, icc = load(source)
        try:
            mask = model.mask(rgb)
        except MemoryError:
            raise Unavailable('out-of-memory') from None
        except model.failures as exc:
            if 'alloc' in str(exc).lower():
                raise Unavailable('out-of-memory') from None
            raise
        cutout, white = compose(rgb, mask, own_alpha)
        cutout_path, white_path = outputs_for(source, out_dir)
        extra = {'icc_profile': icc} if icc else {}
        cutout.save(cutout_path, format='PNG', **extra)
        white.save(white_path, format='PNG', **extra)
        alpha = np.asarray(cutout.getchannel('A'))
        yield {
            'input': str(source), 'cutout': str(cutout_path), 'white': str(white_path),
            'width': rgb.width, 'height': rgb.height,
            # share of the picture the model kept as subject: near 0 found nothing, near 1 kept everything
            'subject': round(float((alpha >= 128).mean()), 4),
            'seconds': round(time.monotonic() - started, 1),
        }


def check() -> dict:
    """What ``cut`` would meet here, for the skill and for Desktop. Reads only: downloads and imports nothing."""
    problem = refusal()
    spec = media_tools.matting_pin()
    return {
        'ok': problem is None,
        'reason': problem.reason if problem else None,
        'say': str(problem) if problem else None,
        'weights': {'ready': media_tools.matting_weights_ready(), 'bytes': spec['bytes']},
        'system': f'{platform.system()} {platform.mac_ver()[0] or platform.release()} {platform.machine()}',
    }


def main(argv: list[str]) -> int:
    parser = argparse.ArgumentParser(prog='apex_overlay.matting', description=__doc__.split('\n\n', 1)[0])
    commands = parser.add_subparsers(dest='command', required=True)
    commands.add_parser('check', help='can it run here (JSON); reads only')
    commands.add_parser('prepare', help='download the weights once')
    cutting = commands.add_parser('cut', help='cut out photos: <name>-cutout.png and <name>-white.png')
    cutting.add_argument('images', nargs='+', type=Path)
    cutting.add_argument('--out-dir', type=Path, help='where the results go (default: beside each photo)')
    args = parser.parse_args(argv)
    if args.command == 'check':
        print(json.dumps(check(), ensure_ascii=False))
        return 0
    try:
        if args.command == 'prepare':
            problem = refusal()
            if problem is not None:
                raise problem
            print(_ensure_weights())
            return 0
        for report in cut(args.images, args.out_dir):
            print(json.dumps(report, ensure_ascii=False), flush=True)
        return 0
    except Unavailable as exc:  # the Agent relays this line
        print(f'{UNAVAILABLE} ({exc.reason}): {exc}', flush=True)
        return 3
    except Exception as exc:  # health: allow BLE001 -- CLI boundary: the Agent relays one line, never a traceback
        print(f'APEX matting failed: {type(exc).__name__}: {exc}', flush=True)
        return 1


REMBG_LICENSE = """\
MIT License

Copyright (c) 2020 Daniel Gatis

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
"""


if __name__ == '__main__':
    raise SystemExit(main(sys.argv[1:]))
