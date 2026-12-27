// PocketAcc Print: a small helper that lets the PocketAcc till (a web page) print kitchen tickets
// and receipts on network ESC/POS printers. Browsers cannot open a connection to a printer's IP
// address; this program listens on 127.0.0.1 and forwards print jobs to printers on the local
// network. It needs no internet connection.
//
// Run it once: it copies itself to %LOCALAPPDATA%\PocketAcc, starts with Windows from then on,
// and runs in the background. "pocketacc-print -uninstall" removes it.
package main

import (
	"encoding/json"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"time"
)

var version = "dev" // set at build time: -ldflags "-X main.version=1.0.0"

const listenAddr = "127.0.0.1:17777"

var logger *log.Logger

func logf(format string, args ...any) {
	if logger != nil {
		logger.Printf(format, args...)
	}
}

func main() {
	serve := flag.Bool("serve", false, "run the helper (used when starting with Windows)")
	uninstall := flag.Bool("uninstall", false, "stop starting with Windows and remove the installed copy")
	dev := flag.String("dev-origin", "", "also accept this origin (local development only)")
	flag.Parse()

	dir := dataDir()
	_ = os.MkdirAll(dir, 0o755)
	if f, err := os.OpenFile(filepath.Join(dir, "print.log"), os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644); err == nil {
		logger = log.New(f, "", log.LstdFlags)
	}

	switch {
	case *uninstall:
		if err := uninstallSelf(); err != nil {
			notify("PocketAcc Print", "Could not remove PocketAcc Print: "+err.Error())
			os.Exit(1)
		}
		notify("PocketAcc Print", "PocketAcc Print was removed. It will no longer start with Windows.")
	case *serve:
		if err := run(*dev); err != nil {
			logf("stopped: %v", err)
			os.Exit(1)
		}
	default:
		// Double-clicked: install (or update) and start in the background.
		if running() {
			notify("PocketAcc Print", "PocketAcc Print is already running. You can print from PocketAcc.")
			return
		}
		if err := installSelf(); err != nil {
			logf("install failed: %v", err)
			notify("PocketAcc Print", "PocketAcc Print could not be installed: "+err.Error())
			os.Exit(1)
		}
		notify("PocketAcc Print", "PocketAcc Print is installed and running. It starts with Windows from now on.\n\nOpen PocketAcc and print a test ticket from Settings › Kitchen stations.")
	}
}

func run(devOrigin string) error {
	ln, err := net.Listen("tcp", listenAddr)
	if err != nil {
		if running() {
			return errAlreadyRunning
		}
		return err
	}
	logf("PocketAcc Print %s listening on %s", version, listenAddr)
	srv := &http.Server{
		Handler:           NewServer(version, devOrigin),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       20 * time.Second,
		WriteTimeout:      30 * time.Second,
	}
	return srv.Serve(ln)
}

// running: another copy already answers on our port.
func running() bool {
	req, _ := http.NewRequest(http.MethodGet, "http://"+listenAddr+"/status", nil)
	req.Header.Set("Origin", "https://pocketacc.app")
	c := http.Client{Timeout: time.Second}
	res, err := c.Do(req)
	if err != nil {
		return false
	}
	defer res.Body.Close()
	var r reply
	return json.NewDecoder(res.Body).Decode(&r) == nil && r.OK
}

func dataDir() string {
	if base := os.Getenv("LOCALAPPDATA"); base != "" {
		return filepath.Join(base, "PocketAcc")
	}
	home, _ := os.UserHomeDir()
	return filepath.Join(home, ".pocketacc")
}

func installedPath() string {
	return filepath.Join(dataDir(), exeName())
}

func exeName() string {
	if isWindows {
		return "pocketacc-print.exe"
	}
	return "pocketacc-print"
}

// copyFile copies the running program to the install folder (replacing an older version).
func copyFile(from, to string) error {
	data, err := os.ReadFile(from)
	if err != nil {
		return err
	}
	tmp := to + ".new"
	if err := os.WriteFile(tmp, data, 0o755); err != nil {
		return err
	}
	return os.Rename(tmp, to)
}

func describe(err error) string { return fmt.Sprint(err) }
