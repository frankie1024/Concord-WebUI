//go:build !windows

package updater

import (
	"os"
	"syscall"
)

const selfExecSupported = true

func execProcess(binPath string, argv []string, env []string) error {
	if len(argv) == 0 {
		argv = []string{binPath}
	}
	return syscall.Exec(binPath, argv, env)
}

func makeExecutable(path string) error {
	return os.Chmod(path, 0o755)
}
