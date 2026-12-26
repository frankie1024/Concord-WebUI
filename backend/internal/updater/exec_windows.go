//go:build windows

package updater

import "errors"

const selfExecSupported = false

func execProcess(_ string, _ []string, _ []string) error {
	return errors.New("当前平台 (Windows) 暂不支持原地热重启，请手动替换程序或通过 Docker 镜像升级")
}

func makeExecutable(_ string) error {
	return nil
}
