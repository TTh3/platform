import os
import sys
from pathlib import Path
import grpc

# The SDK writes a new PID-named record on every emulator start. Select only
# the dedicated review device and fail closed on missing or ambiguous records.
def review_metadata():
    records = []
    running = Path.home() / 'Library/Caches/TemporaryItems/avd/running'
    for record in running.glob('pid_*.ini'):
        metadata = {}
        try:
            os.kill(int(record.stem.removeprefix('pid_')), 0)
            for line in record.read_text().splitlines():
                if '=' in line:
                    key, value = line.split('=', 1)
                    metadata[key.strip()] = value.strip()
        except (OSError, ValueError):
            continue
        if (metadata.get('avd.name') == 'fas_play_review_34' and
                metadata.get('port.serial') == '5582' and
                metadata.get('grpc.port') == '8556'):
            records.append(metadata)
    if len(records) != 1:
        raise ValueError()
    return records[0]

def varint(n):
    result=bytearray()
    while n>127:
        result.append((n&127)|128); n >>= 7
    result.append(n)
    return bytes(result)
try:
    metadata=review_metadata()
    token=metadata['grpc.token']
    value=sys.stdin.buffer.read(100)
    if len(value)>80: raise ValueError()
    encoded=b'\x0a'+varint(len(value))+value if value else b''
    with grpc.insecure_channel('127.0.0.1:8556') as channel:
        authorization=(('authorization','Bearer '+token),)
        channel.unary_unary('/android.emulation.control.EmulatorController/setClipboard')(encoded,metadata=authorization,timeout=5)
        actual=channel.unary_unary('/android.emulation.control.EmulatorController/getClipboard')(b'',metadata=authorization,timeout=5)
        if actual != encoded: raise ValueError()
    print('Guest clipboard transport verified; no values logged.')
except Exception:
    print('Guest clipboard transport failed; no values logged.',file=sys.stderr)
    sys.exit(1)
