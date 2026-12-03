#!/usr/bin/env python3
"""Remove one retired proxy entry from a Portal config atomically."""
import json
import os
import stat
import sys
import tempfile
from pathlib import Path


def main():
    if len(sys.argv) != 3:
        raise SystemExit("usage: remove-portal-service.py <config.json> <service-id>")

    config_path = Path(sys.argv[1]).absolute()
    service_id = sys.argv[2]
    if config_path.is_symlink() or not config_path.is_file():
        raise SystemExit("Portal config must be a regular file")

    config = json.loads(config_path.read_text(encoding="utf-8"))
    services = config.get("services")
    if not isinstance(services, list):
        raise SystemExit("Portal config services must be a list")
    retained = [service for service in services if service.get("id") != service_id]
    removed = len(services) - len(retained)
    if not removed:
        print("portal service {} already absent".format(service_id))
        return 0

    config["services"] = retained
    original = config_path.stat()
    fd, temporary = tempfile.mkstemp(prefix=".portal-config-", suffix=".tmp", dir=str(config_path.parent))
    try:
        with os.fdopen(fd, "w", encoding="utf-8") as output:
            json.dump(config, output, indent=2, ensure_ascii=False)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        os.chmod(temporary, stat.S_IMODE(original.st_mode))
        if hasattr(os, "chown"):
            os.chown(temporary, original.st_uid, original.st_gid)
        os.replace(temporary, config_path)
        directory_fd = os.open(str(config_path.parent), os.O_RDONLY | getattr(os, "O_DIRECTORY", 0))
        try:
            os.fsync(directory_fd)
        finally:
            os.close(directory_fd)
    finally:
        try:
            os.unlink(temporary)
        except FileNotFoundError:
            pass
    print("removed {} Portal service entr{}: {}".format(removed, "y" if removed == 1 else "ies", service_id))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
