//go:build !windows

package main

import (
	"fmt"
	"os"
	"os/exec"
)

const isWindows = false

// Outside Windows (used for development and tests): copy the program and start it; no autostart.
func installSelf() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	if self != installedPath() {
		if err := copyFile(self, installedPath()); err != nil {
			return err
		}
	}
	return exec.Command(installedPath(), "-serve").Start()
}

func uninstallSelf() error {
	return os.Remove(installedPath())
}

func notify(title, text string) {
	fmt.Fprintf(os.Stderr, "%s: %s\n", title, text)
}
