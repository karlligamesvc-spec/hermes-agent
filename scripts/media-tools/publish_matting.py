"""Publish the pinned background-removal weights (hc-1382) to APEX COS without changing any live feed.

``root`` holds ``desktop-lock.json``, the weights downloaded from their upstream release or one of the lock's pinned
mirrors (named as the lock's ``matting.file``) and the license text (``matting/LICENSE.txt`` from this folder, named
``LICENSE.txt``). Both must match the lock's size and SHA-256 before anything is uploaded; the license goes up first,
so the weights are never on COS without it, and each immutable object is then read back over public HTTPS and
hashed again.

    COS_SECRET_ID=… COS_SECRET_KEY=… python publish_matting.py <root>
"""
from __future__ import annotations
import argparse
import hashlib
import json
import logging
import os
from pathlib import Path
import urllib.request

BUCKET = 'apexnodes-runtime-202606250443-1300912302'
HOST = f'{BUCKET}.cos.ap-guangzhou.myqcloud.com'


def _digest(path: Path) -> tuple[int, str]:
    with path.open('rb') as stream:
        return path.stat().st_size, hashlib.file_digest(stream, 'sha256').hexdigest()


def publish(root: Path, client) -> None:
    spec = json.loads((root / 'desktop-lock.json').read_text(encoding='utf-8-sig'))['matting']
    records = [spec['licenseFile'], spec]
    for record in records:
        if not record['url'].startswith(f'https://{HOST}/media-tools/matting/'):
            raise ValueError(f'Matting URL must be on APEX COS: {record["file"]}')
        if _digest(root / record['file']) != (record['bytes'], record['sha256']):
            raise ValueError(f'Local file differs from lock: {record["file"]}')
    for record in records:
        key = record['url'].split('.myqcloud.com/', 1)[1]
        client.upload_file(Bucket=BUCKET, Key=key, LocalFilePath=str(root / record['file']),
                           PartSize=8, MAXThread=4, EnableMD5=True)
        with urllib.request.urlopen(record['url'], timeout=180) as response:
            digest, size = hashlib.sha256(), 0
            while chunk := response.read(1024 * 1024):
                digest.update(chunk)
                size += len(chunk)
        if size != record['bytes'] or digest.hexdigest() != record['sha256']:
            raise ValueError(f'Matting COS readback failed: {record["file"]}')
        print(f'Verified matting {spec["version"]} {record["file"]}: {size} bytes', flush=True)


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__.split('\n\n', 1)[0])
    parser.add_argument('root', type=Path, help='folder holding desktop-lock.json, the weights and LICENSE.txt')
    args = parser.parse_args()
    logging.getLogger('qcloud_cos').setLevel(logging.CRITICAL)
    from qcloud_cos import CosConfig, CosS3Client
    client = CosS3Client(CosConfig(Region='ap-guangzhou', SecretId=os.environ['COS_SECRET_ID'],
                                  SecretKey=os.environ['COS_SECRET_KEY'], Scheme='https', Timeout=180))
    try:
        publish(args.root, client)
    except Exception as exc:  # health: allow BLE001 -- publisher boundary prints the type only, never a COS message that could carry credentials
        raise SystemExit(f'Matting weights publication failed: {type(exc).__name__}') from None
