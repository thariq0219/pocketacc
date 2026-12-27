//go:build windows

package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strings"
	"syscall"
	"unsafe"
)

const isWindows = true

const runKey = `HKCU\Software\Microsoft\Windows\CurrentVersion\Run`
const runValue = "PocketAcc Print"

// installSelf copies the program to %LOCALAPPDATA%\PocketAcc, makes it start at sign-in and starts it now.
func installSelf() error {
	self, err := os.Executable()
	if err != nil {
		return err
	}
	target := installedPath()
	if !strings.EqualFold(filepath.Clean(self), filepath.Clean(target)) {
		if err := copyFile(self, target); err != nil {
			return err
		}
	}
	cmd := `"` + target + `" -serve`
	if out, err := hidden(exec.Command("reg", "add", runKey, "/v", runValue, "/t", "REG_SZ", "/d", cmd, "/f")).CombinedOutput(); err != nil {
		logf("reg add: %s", out)
		return err
	}
	start := hidden(exec.Command(target, "-serve"))
	start.SysProcAttr = &syscall.SysProcAttr{HideWindow: true, CreationFlags: 0x00000008 | 0x00000200} // DETACHED_PROCESS | NEW_PROCESS_GROUP
	return start.Start()
}

func uninstallSelf() error {
	_ = hidden(exec.Command("reg", "delete", runKey, "/v", runValue, "/f")).Run()
	// Stop the running helper, but not this copy (it shows the message below).
	_ = hidden(exec.Command("taskkill", "/F", "/IM", "pocketacc-print.exe", "/FI", fmt.Sprintf("PID ne %d", os.Getpid()))).Run()
	self, _ := os.Executable()
	if !strings.EqualFold(filepath.Clean(self), filepath.Clean(installedPath())) {
		_ = os.Remove(installedPath())
	}
	return nil
}

func hidden(c *exec.Cmd) *exec.Cmd {
	c.SysProcAttr = &syscall.SysProcAttr{HideWindow: true}
	return c
}

// notify shows a Windows message box (the program has no console window).
func notify(title, text string) {
	user32 := syscall.NewLazyDLL("user32.dll")
	box := user32.NewProc("MessageBoxW")
	t, _ := syscall.UTF16PtrFromString(title)
	m, _ := syscall.UTF16PtrFromString(text)
	_, _, _ = box.Call(0, uintptr(unsafe.Pointer(m)), uintptr(unsafe.Pointer(t)), 0x40) // MB_ICONINFORMATION
}
