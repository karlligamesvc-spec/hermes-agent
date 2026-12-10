"""hc-1382: background removal on APEX Desktop that never changes the photo's own pixels.

The weights (BiRefNet_lite general, MIT, about 224 MB) are pinned in desktop-lock by size and SHA-256 at an immutable
COS key, with their license text beside them; ``ensure_matting`` downloads both once into the shared tool cache.
``apex_overlay.matting`` refuses, in one line, where it cannot run (switched off, Intel Mac, macOS below 14, too little
memory, a build without onnxruntime) before it imports onnxruntime or numpy, ports rembg's BiRefNet pre- and
post-processing, and writes a cut-out whose colour channels are the photo's own and a version on pure white.

The pipeline tests run the real onnxruntime on ``fixtures/matting-tiny.onnx``: a 234-byte stand-in with BiRefNet's
input and output names and shapes whose logits are 4 x the mean of the normalised channels (bright = subject).
"""
from __future__ import annotations

import hashlib
import io
import json
import os
import shutil
import subprocess
import sys
from pathlib import Path

import pytest

from apex_overlay import matting, media_tools

ROOT = Path(__file__).resolve().parents[2]
LOCK = json.loads((ROOT / 'scripts/media-tools/desktop-lock.json').read_text(encoding='utf-8'))
TINY = Path(__file__).resolve().parent / 'fixtures' / 'matting-tiny.onnx'
GiB = 1024 ** 3


# ── the pin ─────────────────────────────────────────────────────────────────

def test_the_weights_are_mit_pinned_and_served_from_cos_with_their_license():
    spec = LOCK['matting']
    license_file = spec['licenseFile']
    folder = (f'https://{media_tools.COS_HOST}/media-tools/matting/birefnet-lite-general/{spec["version"]}/'
              f'{spec["sha256"]}')

    assert spec['license'].startswith('MIT') and 'DIS5K' in spec['trainingData']
    assert spec['bytes'] == 224_005_088
    assert spec['sha256'] == '5600024376f572a557870a5eb0afb1e5961636bef4e1e22132025467d0f03333'
    assert spec['url'] == f'{folder}/{spec["file"]}' and license_file['url'] == f'{folder}/LICENSE.txt'
    assert spec['upstream'] == f'https://github.com/ZhengPeng7/BiRefNet/releases/download/v1/{spec["file"]}'
    assert spec['input'] == {'name': 'input_image', 'size': 1024, 'mean': [0.485, 0.456, 0.406],
                             'std': [0.229, 0.224, 0.225]}
    text = (ROOT / license_file['source']).read_bytes()
    assert len(text) == license_file['bytes'] and hashlib.sha256(text).hexdigest() == license_file['sha256']
    assert text.startswith(b'MIT License\n\nCopyright (c) 2024 ZhengPeng')
    tracked = subprocess.run(['git', 'ls-files', '*.onnx'], cwd=ROOT, capture_output=True, text=True, check=True)
    assert [line for line in tracked.stdout.splitlines() if (ROOT / line).stat().st_size > 1_000_000] == [], \
        'the weights come from COS, never from git'


def _fixture_lock(tmp_path, monkeypatch, weights: bytes, license_text: bytes = b'MIT License\n', host=None):
    monkeypatch.setenv('HERMES_HOME', str(tmp_path / 'home'))
    base = f'https://{host or media_tools.COS_HOST}/media-tools/matting/fixture'
    entry = dict(LOCK['matting'], bytes=len(weights), sha256=hashlib.sha256(weights).hexdigest(),
                 url=f'{base}/{LOCK["matting"]["file"]}')
    entry['licenseFile'] = dict(entry['licenseFile'], bytes=len(license_text),
                                sha256=hashlib.sha256(license_text).hexdigest(), url=f'{base}/LICENSE.txt')
    lock = tmp_path / 'desktop-lock.json'
    lock.write_text(json.dumps({'matting': entry}))
    monkeypatch.setattr(media_tools, 'LOCK', lock)
    return {entry['url']: weights, entry['licenseFile']['url']: license_text}


def _serve(monkeypatch, served: dict[str, bytes]) -> list[str]:
    asked = []

    def urlopen(url, **_kwargs):
        asked.append(url.rsplit('/', 1)[-1])
        return io.BytesIO(served[url])

    monkeypatch.setattr(media_tools.urllib.request, 'urlopen', urlopen)
    return asked


def test_the_weights_download_once_license_first_and_a_corrupt_download_never_lands(tmp_path, monkeypatch):
    weights = TINY.read_bytes()
    served = _fixture_lock(tmp_path, monkeypatch, weights)
    folder = media_tools.tool_cache('matting') / hashlib.sha256(weights).hexdigest()

    truncated = {url: b'broken' for url in served}
    same_size = {url: data[:-1] + bytes([data[-1] ^ 1]) for url, data in served.items()}  # only the hash can tell
    for corrupt in (truncated, same_size):
        _serve(monkeypatch, corrupt)
        with pytest.raises(ValueError, match='checksum mismatch'):
            media_tools.ensure_matting()
        assert not folder.exists() or list(folder.iterdir()) == []
        assert media_tools.matting_weights_ready() is False

    asked = _serve(monkeypatch, served)
    path = media_tools.ensure_matting()
    assert asked == ['LICENSE.txt', LOCK['matting']['file']]
    assert path == folder / LOCK['matting']['file'] and path.read_bytes() == weights
    assert (folder / 'LICENSE.txt').read_bytes() == b'MIT License\n'
    assert media_tools.matting_weights_ready() is True

    asked.clear()
    assert media_tools.ensure_matting() == path
    assert asked == [], 'installed weights are reused, never downloaded again'


def test_the_weights_come_only_from_apex_cos(tmp_path, monkeypatch):
    _fixture_lock(tmp_path, monkeypatch, b'weights', host='example.com')
    asked = _serve(monkeypatch, {})
    with pytest.raises(ValueError, match='must use APEX COS'):
        media_tools.ensure_matting()
    assert asked == []


# ── where it runs ───────────────────────────────────────────────────────────

class _Memory:
    def __init__(self, total):
        self.total = total


def _host(monkeypatch, *, system='Darwin', machine='arm64', macos='14.5', windows='win-amd64', memory=16 * GiB,
          installed=True, switch='1'):
    import psutil

    if switch is None:
        monkeypatch.delenv(matting.SWITCH_ENV, raising=False)
    else:
        monkeypatch.setenv(matting.SWITCH_ENV, switch)
    monkeypatch.setattr(matting.platform, 'system', lambda: system)
    monkeypatch.setattr(matting.platform, 'machine', lambda: machine)
    monkeypatch.setattr(matting.platform, 'mac_ver', lambda: (macos if system == 'Darwin' else '', ('', '', ''), ''))
    monkeypatch.setattr(matting.sysconfig, 'get_platform', lambda: windows if system == 'Windows' else 'other')
    monkeypatch.setattr(psutil, 'virtual_memory', lambda: _Memory(memory))
    looked = []

    def find_spec(name):
        looked.append(name)
        return object() if installed else None

    monkeypatch.setattr(matting.importlib.util, 'find_spec', find_spec)
    return looked


@pytest.mark.parametrize(('host', 'reason', 'said'), [
    ({'switch': None}, 'off', '还没有开放抠图'),
    ({'switch': 'true'}, 'off', '还没有开放抠图'),
    ({'machine': 'x86_64'}, 'intel-mac', 'Intel 芯片'),
    ({'macos': '13.6.1'}, 'macos', 'macOS 13.6.1'),
    ({'macos': '13.5'}, 'macos', 'macOS 14 或更新'),
    ({'system': 'Linux', 'machine': 'x86_64'}, 'platform', 'APEX Desktop'),
    ({'system': 'Windows', 'machine': 'ARM64', 'windows': 'win-arm64'}, 'platform', 'Windows'),
    ({'memory': 8 * GiB}, 'memory', '内存是 8 GB'),
    ({'system': 'Windows', 'machine': 'AMD64', 'memory': 8 * GiB}, 'memory', '16 GB'),
    ({'installed': False}, 'runtime', '更新 APEX'),
])
def test_each_computer_it_cannot_run_on_gets_one_clear_sentence(monkeypatch, host, reason, said):
    _host(monkeypatch, **host)
    problem = matting.refusal()
    assert problem is not None and problem.reason == reason and said in str(problem)


@pytest.mark.parametrize('host', [
    {'macos': '14.0'}, {'macos': '15.4.1', 'memory': 12 * GiB},
    {'system': 'Windows', 'machine': 'AMD64', 'memory': 32 * GiB},
])
def test_apple_silicon_on_macos_14_and_windows_x64_with_enough_memory_run(monkeypatch, host):
    _host(monkeypatch, **host)
    assert matting.refusal() is None


@pytest.mark.parametrize('host', [{'switch': None}, {'machine': 'x86_64'}, {'macos': '13.6'}, {'memory': 8 * GiB},
                                  {'system': 'Linux'}])
def test_onnxruntime_and_numpy_are_not_even_looked_up_where_it_cannot_run(monkeypatch, host):
    """Their Mac binaries need macOS 14: on an older Mac nothing may load them, so the checks come first."""
    looked = _host(monkeypatch, **host)
    assert matting.refusal() is not None
    assert looked == []


def test_a_refused_cut_never_loads_the_model(tmp_path, monkeypatch):
    _host(monkeypatch, macos='13.6')
    photos = tmp_path / 'photos'
    photos.mkdir()
    photo = photos / 'p.png'
    _photo().save(photo)

    def never(*_args, **_kwargs):
        raise AssertionError('the model must not be loaded')

    monkeypatch.setattr(matting, 'Matting', never)
    monkeypatch.setattr(media_tools, 'ensure_matting', never)
    with pytest.raises(matting.Unavailable, match='macOS 14'):
        list(matting.cut([photo]))
    assert sorted(path.name for path in photos.iterdir()) == ['p.png']


def test_a_full_disk_is_said_before_the_download(tmp_path, monkeypatch):
    _fixture_lock(tmp_path, monkeypatch, TINY.read_bytes())

    class Usage:
        free = 10 * 1024 ** 2

    monkeypatch.setattr(matting.shutil, 'disk_usage', lambda _path: Usage)
    asked = _serve(monkeypatch, {})
    with pytest.raises(matting.Unavailable, match='磁盘空间不够') as refused:
        matting._ensure_weights()
    assert refused.value.reason == 'disk' and asked == []


# ── rembg's BiRefNet pre- and post-processing ───────────────────────────────

MEAN, STD = (0.485, 0.456, 0.406), (0.229, 0.224, 0.225)


def test_the_model_input_scales_by_the_brightest_value_then_by_imagenet_mean_and_std():
    from PIL import Image

    red = matting.model_input(Image.new('RGB', (7, 5), (255, 0, 0)), 4, MEAN, STD)
    assert red.shape == (1, 3, 4, 4) and str(red.dtype) == 'float32'
    assert red[0, 0, 0, 0] == pytest.approx((1 - 0.485) / 0.229, rel=1e-6)
    assert red[0, 1, 3, 3] == pytest.approx((0 - 0.456) / 0.224, rel=1e-6)
    assert red[0, 2, 2, 1] == pytest.approx((0 - 0.406) / 0.225, rel=1e-6)
    # rembg divides by the image's brightest value, not 255: a mid-grey photo is read as white.
    grey = matting.model_input(Image.new('RGB', (3, 3), (128, 128, 128)), 2, MEAN, STD)
    assert grey[0, 1, 1, 1] == pytest.approx((1 - 0.456) / 0.224, rel=1e-6)


def test_the_mask_is_the_stretched_sigmoid_resized_back_and_a_flat_output_is_background():
    import numpy as np

    logits = np.array([[[[-6.0, 0.0], [2.0, 6.0]]]], dtype=np.float32)
    mask = np.asarray(matting.mask_from_output(logits, (2, 2)))
    sig = 1 / (1 + np.exp(-np.array([-6.0, 0.0, 2.0, 6.0])))
    expected = ((sig - sig.min()) / (sig.max() - sig.min()) * 255).astype(np.uint8).reshape(2, 2)
    assert mask.tolist() == expected.tolist() and mask[0, 0] == 0 and mask[1, 1] == 255
    assert np.asarray(matting.mask_from_output(np.full((1, 1, 4, 4), 3.0, np.float32), (8, 6))).max() == 0
    assert matting.mask_from_output(logits, (40, 30)).size == (40, 30)


def test_near_certain_mask_values_settle_to_solid_or_clear():
    from PIL import Image

    values = [0, 4, 5, 6, 128, 249, 250, 253, 255]
    settled = list(matting.settle(Image.frombytes('L', (len(values), 1), bytes(values))).tobytes())
    assert settled == [0, 0, 0, 6, 128, 249, 255, 255, 255]


# ── the photo's own pixels ──────────────────────────────────────────────────

def _photo(size=(300, 200), box=(80, 50, 220, 150)):
    """Dark noisy background, a bright noisy product in ``box``: every pixel differs, so any change shows."""
    import numpy as np
    from PIL import Image

    rng = np.random.default_rng(1382)
    pixels = rng.integers(0, 40, (size[1], size[0], 3), dtype=np.uint8)
    left, top, right, bottom = box
    pixels[top:bottom, left:right] = rng.integers(200, 256, (bottom - top, right - left, 3), dtype=np.uint8)
    return Image.fromarray(pixels)


@pytest.fixture
def tiny():
    pytest.importorskip('onnxruntime')
    return matting.Matting(TINY)


def test_the_cutout_keeps_every_pixel_and_white_is_pure_white_around_the_untouched_product(tmp_path, tiny):
    import numpy as np
    from PIL import Image

    source = tmp_path / '杯子.png'
    _photo().save(source)
    out = tmp_path / 'out'
    [report] = matting.cut([source], out, model=tiny)

    original = np.asarray(Image.open(source).convert('RGB'))
    cutout = Image.open(report['cutout'])
    white = np.asarray(Image.open(report['white']))
    assert report['cutout'] == str(out / '杯子-cutout.png') and report['white'] == str(out / '杯子-white.png')
    assert cutout.mode == 'RGBA' and cutout.size == (300, 200) and white.shape == (200, 300, 3)
    assert (np.asarray(cutout)[..., :3] == original).all(), 'not one colour value of the photo changes'
    alpha = np.asarray(cutout.getchannel('A'))
    inside, outside = (slice(55, 145), slice(85, 215)), (slice(0, 40), slice(0, 300))
    assert (alpha[inside] == 255).all() and (alpha[outside] == 0).all()
    assert (white[inside] == original[inside]).all(), 'the product on white is the photo itself'
    assert (white[outside] == 255).all(), 'the background is RGB(255,255,255)'
    assert report['subject'] == pytest.approx(140 * 100 / (300 * 200), abs=0.02)
    assert report['width'] == 300 and report['height'] == 200


def test_results_follow_the_photos_orientation_keep_its_colour_profile_and_its_own_transparency(tmp_path, tiny):
    import numpy as np
    from PIL import Image

    rotated = tmp_path / 'phone.jpg'
    exif = Image.Exif()
    exif[0x0112] = 6  # stored sideways, shown rotated 90°
    _photo().save(rotated, exif=exif, icc_profile=b'fixture-icc-profile', quality=95)
    [report] = matting.cut([rotated], model=tiny)
    cutout = Image.open(report['cutout'])
    assert cutout.size == (200, 300) and Path(report['cutout']).parent == tmp_path
    assert cutout.info.get('icc_profile') == b'fixture-icc-profile'
    assert Image.open(report['white']).info.get('icc_profile') == b'fixture-icc-profile'

    holed = _photo().convert('RGBA')
    holed.putalpha(Image.new('L', holed.size, 255))
    holed.paste((255, 255, 255, 0), (100, 60, 120, 80))  # a hole inside the bright product
    source = tmp_path / 'holed.png'
    holed.save(source)
    [report] = matting.cut([source], model=tiny)
    alpha = np.asarray(Image.open(report['cutout']).getchannel('A'))
    assert (alpha[60:80, 100:120] == 0).all() and (alpha[90:140, 130:210] == 255).all()


def test_one_model_serves_every_photo_and_a_missing_photo_stops_before_any_work(tmp_path, tiny, monkeypatch):
    first, second = tmp_path / 'a.png', tmp_path / 'b.jpg'
    _photo().save(first)
    _photo().save(second, quality=95)
    reports = list(matting.cut([first, second], model=tiny))
    assert [Path(report['cutout']).name for report in reports] == ['a-cutout.png', 'b-cutout.png']
    with pytest.raises(FileNotFoundError, match='nowhere.png'):
        list(matting.cut([first, tmp_path / 'nowhere.png'], model=tiny))


def test_an_allocation_failure_is_said_as_too_little_memory(tmp_path, tiny, monkeypatch):
    source = tmp_path / 'p.png'
    _photo().save(source)

    def fail(*_args, **_kwargs):
        raise tiny.failures[0]('bad allocation: Failed to allocate memory for requested buffer')

    monkeypatch.setattr(tiny.session, 'run', fail)
    with pytest.raises(matting.Unavailable, match='内存不够') as refused:
        list(matting.cut([source], model=tiny))
    assert refused.value.reason == 'out-of-memory'


# ── the command line ────────────────────────────────────────────────────────

def _run(*args, env=None):
    environment = {key: value for key, value in os.environ.items() if key != matting.SWITCH_ENV}
    return subprocess.run([sys.executable, '-m', 'apex_overlay.matting', *args], cwd=ROOT, capture_output=True,
                          text=True, env={**environment, **(env or {})}, timeout=120, check=False)


def test_switched_off_the_command_line_says_so_in_one_line_and_check_reads_only(tmp_path):
    home = tmp_path / 'home'
    photos = tmp_path / 'photos'
    photos.mkdir()
    photo = photos / 'p.png'
    _photo().save(photo)
    cut = _run('cut', str(photo), env={'HERMES_HOME': str(home)})
    assert cut.returncode == 3 and cut.stderr == ''
    assert cut.stdout == f'{matting.UNAVAILABLE} (off): {matting.SAY["off"]}\n'
    check = _run('check', env={'HERMES_HOME': str(home)})
    report = json.loads(check.stdout)
    assert check.returncode == 0 and report['ok'] is False and report['reason'] == 'off'
    assert report['weights'] == {'ready': False, 'bytes': LOCK['matting']['bytes']}
    assert not home.exists(), 'check downloads nothing'
    assert sorted(path.name for path in photos.iterdir()) == ['p.png']


def test_the_command_line_cuts_with_installed_weights(tmp_path, monkeypatch):
    pytest.importorskip('onnxruntime')
    weights = TINY.read_bytes()
    _fixture_lock(tmp_path, monkeypatch, weights)
    folder = media_tools.tool_cache('matting') / hashlib.sha256(weights).hexdigest()
    folder.mkdir(parents=True)
    shutil.copyfile(TINY, folder / LOCK['matting']['file'])
    (folder / 'LICENSE.txt').write_bytes(b'MIT License\n')
    monkeypatch.setattr(matting, 'refusal', lambda: None)
    asked = _serve(monkeypatch, {})
    photo = tmp_path / 'p.png'
    _photo().save(photo)

    assert matting.main(['cut', str(photo), '--out-dir', str(tmp_path / 'out')]) == 0
    assert asked == []
    assert sorted(path.name for path in (tmp_path / 'out').iterdir()) == ['p-cutout.png', 'p-white.png']


def test_the_ported_code_keeps_rembgs_license():
    assert matting.REMBG_LICENSE.startswith('MIT License\n\nCopyright (c) 2020 Daniel Gatis\n')
    assert 'The above copyright notice and this permission notice shall be included' in matting.REMBG_LICENSE


# ── publishing the weights to COS ───────────────────────────────────────────

def _publisher():
    import importlib.util

    spec = importlib.util.spec_from_file_location('matting_publisher', ROOT / 'scripts/media-tools/publish_matting.py')
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


class _Bucket:
    def __init__(self):
        self.objects, self.order = {}, []

    def upload_file(self, *, Bucket, Key, LocalFilePath, **_options):
        self.order.append(Key.rsplit('/', 1)[-1])
        self.objects[f'https://{Bucket}.cos.ap-guangzhou.myqcloud.com/{Key}'] = Path(LocalFilePath).read_bytes()


def _publish_root(tmp_path, weights=b'weights', license_text=b'MIT License\n'):
    root = tmp_path / 'publish'
    root.mkdir()
    entry = dict(LOCK['matting'], bytes=len(weights), sha256=hashlib.sha256(weights).hexdigest())
    entry['licenseFile'] = dict(entry['licenseFile'], bytes=len(license_text),
                                sha256=hashlib.sha256(license_text).hexdigest())
    (root / 'desktop-lock.json').write_text(json.dumps({'matting': entry}))
    (root / entry['file']).write_bytes(weights)
    (root / 'LICENSE.txt').write_bytes(license_text)
    return root


def test_the_publisher_uploads_the_license_first_and_reads_both_back(tmp_path, monkeypatch, capsys):
    publisher = _publisher()
    bucket = _Bucket()
    monkeypatch.setattr(publisher.urllib.request, 'urlopen', lambda url, **_: io.BytesIO(bucket.objects[url]))
    publisher.publish(_publish_root(tmp_path), bucket)
    assert bucket.order == ['LICENSE.txt', LOCK['matting']['file']]
    assert set(bucket.objects) == {LOCK['matting']['licenseFile']['url'], LOCK['matting']['url']}
    assert capsys.readouterr().out.count('Verified matting') == 2


def test_the_publisher_uploads_nothing_when_a_local_file_differs_from_the_lock(tmp_path):
    publisher = _publisher()
    root = _publish_root(tmp_path)
    (root / LOCK['matting']['file']).write_bytes(b'other weights')
    bucket = _Bucket()
    with pytest.raises(ValueError, match='differs from lock'):
        publisher.publish(root, bucket)
    assert bucket.order == []


def test_the_publisher_fails_when_cos_serves_other_bytes(tmp_path, monkeypatch):
    publisher = _publisher()
    monkeypatch.setattr(publisher.urllib.request, 'urlopen', lambda url, **_: io.BytesIO(b'tampered'))
    with pytest.raises(ValueError, match='readback failed: LICENSE.txt'):
        publisher.publish(_publish_root(tmp_path), _Bucket())
