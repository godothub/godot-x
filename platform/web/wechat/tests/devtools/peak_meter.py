"""Sample the DevTools Windows audio-session peak. No recording or volume changes."""

import argparse
import time
from pathlib import Path

from pycaw.pycaw import AudioUtilities, IAudioMeterInformation


def get_meters():
    meters = []
    for session in AudioUtilities.GetAllSessions():
        try:
            process = session.Process
            if process and process.name().lower() == "wechatdevtools.exe":
                meters.append(session._ctl.QueryInterface(IAudioMeterInformation))
        except Exception:
            # Sessions can end between enumeration and QueryInterface.
            continue
    return meters


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("csv", type=Path)
    parser.add_argument("--seconds", type=int, default=3600)
    args = parser.parse_args()
    stop = time.monotonic() + args.seconds
    with args.csv.open("x", encoding="ascii") as log:
        print("utc_ms,session_count,peak", file=log)
        refresh = 0.0
        meters = []
        try:
            while time.monotonic() < stop and not (args.csv.parent / "STOP").exists():
                if time.monotonic() >= refresh:
                    meters = get_meters()
                    refresh = time.monotonic() + 5
                    log.flush()
                peaks = []
                for meter in meters:
                    try:
                        peaks.append(meter.GetPeakValue())
                    except Exception:
                        refresh = 0.0
                # Missing sessions must never be reported as silence.
                print(f"{time.time_ns() // 1_000_000},{len(peaks)},{max(peaks, default=-1):.8f}", file=log)
                time.sleep(0.02)
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
