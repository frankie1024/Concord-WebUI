//go:build windows

package concord

import (
	"errors"
	"os"
)

var errReloadSignalUnsupported = errors.New("SIGHUP not supported on Windows")

func sendReloadSignal(_ *os.Process) error {
	return errReloadSignalUnsupported
}

func sendGracefulStop(p *os.Process) error {
	return p.Kill()
}
