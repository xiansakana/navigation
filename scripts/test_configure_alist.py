import importlib.util
import os
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch


SCRIPT = Path(__file__).with_name("configure-alist.py")
SPEC = importlib.util.spec_from_file_location("configure_alist_security_test", SCRIPT)
CONFIGURE_ALIST = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(CONFIGURE_ALIST)


class ConfigureAlistPasswordFileTest(unittest.TestCase):
    def test_password_file_is_created_with_owner_only_permissions(self):
        with tempfile.TemporaryDirectory() as directory:
            password_file = Path(directory) / "private" / ".admin-password"
            CONFIGURE_ALIST.PASSWORD_FILE = password_file
            completed = type("Completed", (), {"returncode": 0, "stdout": "", "stderr": ""})()
            with patch.object(CONFIGURE_ALIST.subprocess, "run", return_value=completed), \
                    patch.object(CONFIGURE_ALIST.time, "sleep"):
                CONFIGURE_ALIST.set_admin_password("fixture-secret")

            self.assertEqual(password_file.read_text(encoding="utf-8"), "fixture-secret\n")
            if os.name != "nt":
                self.assertEqual(password_file.stat().st_mode & 0o777, 0o600)


if __name__ == "__main__":
    unittest.main()
