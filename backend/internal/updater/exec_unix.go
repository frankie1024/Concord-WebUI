//go:build !windows

package updater

import (
	"os"
	"syscall"
)

const selfExecSupported = true

func execProcess(binPath string, argv []string, env []string) error {
	nextArgv := []string{binPath}
	if len(argv) > 1 {
		nextArgv = append(nextArgv, argv[1:]...)
	}
	return syscall.Exec(binPath, nextArgv, env)
}

func makeExecutable(path string) error {
	return os.Chmod(path, 0o755)
}
