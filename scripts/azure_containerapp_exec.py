"""Give Azure CLI exec a terminal on stdin without invoking a shell."""

import os
import pty
import subprocess
import sys


def main():
    master, slave = pty.openpty()
    try:
        # Azure CLI calls tty.setcbreak(stdin). Keep the master open so its
        # stdin reader remains alive until the remote command finishes.
        with subprocess.Popen(sys.argv[1:], stdin=slave) as process:
            os.close(slave)
            slave = None
            return process.wait()
    finally:
        if slave is not None:
            os.close(slave)
        os.close(master)


if __name__ == "__main__":
    sys.exit(main())
