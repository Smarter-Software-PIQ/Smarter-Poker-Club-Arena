#!/usr/bin/env python3
"""One-shot UUID-based external storage discovery. Never mounts or repairs disks."""
import argparse
import json
import os
from pathlib import Path
import plistlib
import shutil
import subprocess
import sys

VOLUMES = {
    'ssd2_work': ('F1B28183-1CA3-4A74-B886-45019A5151C6', 'SSD2', ''),
    'ssd2_archives': ('4DF2FD9F-3D54-427D-85FC-DD6A9BDCD8AF', 'SSD2', ''),
    'ssd1_work': ('D02579CF-C04E-4501-BD4C-367C08D19E39', 'SSD1', 'agent-work'),
    'ssd1_shared': ('CAEC2666-9DBB-48DB-94B9-6B12786FB63B', 'SSD1', ''),
    'ssd1_archives': ('82CAC58B-F85C-4C82-BA0A-20758C26F4C9', 'SSD1', 'agent-evidence'),
}

def disk_info(target):
    if Path(str(target)).exists():
        target = subprocess.check_output(['/bin/df', '-P', str(target)], text=True, timeout=10).splitlines()[-1].split()[0]
    proc = subprocess.run(['/usr/sbin/diskutil', 'info', '-plist', str(target)],
                          capture_output=True, timeout=15, check=True)
    return plistlib.loads(proc.stdout)

def validate(info, uuid, identity, suffix='', info_reader=disk_info):
    if str(info.get('VolumeUUID', '')).upper() != uuid:
        raise ValueError('volume UUID mismatch')
    if info.get('Internal') is not False:
        raise ValueError('not verified external media')
    mount = info.get('MountPoint')
    if not mount:
        raise ValueError('volume not mounted')
    root = Path(mount).resolve(strict=True)
    if (root / 'SSD-IDENTITY.txt').read_text().splitlines()[0].strip() != identity:
        raise ValueError('drive identity mismatch')
    dest = (root / suffix).resolve(strict=True)
    # Check the destination too: a nested volume can belong to a different disk.
    actual = info_reader(dest)
    if actual.get('VolumeUUID', '').upper() != uuid or actual.get('Internal') is not False:
        raise ValueError('destination is on a different or internal volume')
    if not info.get('WritableVolume', info.get('Writable', False)) or not os.access(dest, os.W_OK | os.X_OK):
        raise ValueError('destination is not writable')
    free = shutil.disk_usage(dest).free
    if free <= 0:
        raise ValueError('no free space')
    return {'path': str(dest), 'mount': str(root), 'uuid': uuid, 'identity': identity,
            'device': info.get('DeviceNode'), 'freeBytes': free, 'usable': True}

def discover():
    result = {}
    for key, (uuid, identity, suffix) in VOLUMES.items():
        try:
            result[key] = validate(disk_info(uuid), uuid, identity, suffix)
        except (OSError, ValueError, IndexError, subprocess.SubprocessError, plistlib.InvalidFileException) as exc:
            result[key] = {'usable': False, 'error': str(exc), 'uuid': uuid}
    return result

def choose(volumes, kind):
    order = ('ssd2_work', 'ssd1_shared', 'ssd1_work') if kind == 'work' else ('ssd2_archives', 'ssd1_archives')
    for key in order:
        if volumes[key]['usable']:
            return volumes[key]['path']
    raise ValueError('No verified writable external ' + kind + ' volume; never use internal storage')

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['work', 'archives', 'json'], default='json', nargs='?')
    args = parser.parse_args()
    volumes = discover()
    if args.mode == 'json':
        output = {'volumes': volumes}
        for kind in ('work', 'archives'):
            try:
                output[kind] = choose(volumes, kind)
            except ValueError as exc:
                output[kind] = None
                output[kind + 'Error'] = str(exc)
        print(json.dumps(output, indent=2))
        return 0 if output['work'] and output['archives'] else 2
    try:
        print(choose(volumes, args.mode))
        return 0
    except ValueError as exc:
        print(str(exc), file=sys.stderr)
        return 2

if __name__ == '__main__':
    sys.exit(main())
