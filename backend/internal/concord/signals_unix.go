//go:build !windows

package concord

import (
	"os"
	"syscall"
)

func sendReloadSignal(p *os.Process) error {
	return p.Signal(syscall.SIGHUP)
}

func sendGracefulStop(p *os.Process) error {
	return p.Signal(syscall.SIGTERM)
}
