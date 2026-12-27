package main

// The helper's HTTP API, used by PocketAcc pages in the browser on the same PC:
//
//	GET  /status  → {"ok":true,"version":"…"}
//	POST /print   {"host":"192.168.1.50","port":9100,"data":"<base64 ESC/POS>","copies":1} → {"ok":true}
//
// Safety rules (docs/RESTAURANT.md):
//   - listens on 127.0.0.1 only;
//   - answers only pages from https://pocketacc.app and https://<name>.pocketacc.app;
//   - forwards only to printers on the local network (private IPv4 addresses) on raw printing ports 9100–9109.

import (
	"encoding/base64"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"net/url"
	"strings"
	"time"
)

const (
	maxBody   = 4 << 20 // 4 MiB of JSON: a long ticket image is about 100 KiB
	maxCopies = 3
)

// Server holds the rules; tests replace dial and allowHost.
type Server struct {
	Version   string
	DevOrigin string // extra allowed origin for local development, e.g. http://localhost:5173
	dial      func(network, address string, timeout time.Duration) (net.Conn, error)
	allowHost func(net.IP) bool
}

func NewServer(version, devOrigin string) *Server {
	return &Server{Version: version, DevOrigin: devOrigin, dial: net.DialTimeout, allowHost: isPrivateIPv4}
}

// AllowedOrigin: PocketAcc's own pages only.
func (s *Server) AllowedOrigin(origin string) bool {
	if origin == "" {
		return false
	}
	if s.DevOrigin != "" && origin == s.DevOrigin {
		return true
	}
	u, err := url.Parse(origin)
	if err != nil || u.Scheme != "https" || u.Port() != "" || u.Path != "" {
		return false
	}
	host := strings.ToLower(u.Hostname())
	return host == "pocketacc.app" || (strings.HasSuffix(host, ".pocketacc.app") && !strings.Contains(strings.TrimSuffix(host, ".pocketacc.app"), "."))
}

// isPrivateIPv4: 10/8, 172.16/12, 192.168/16. Not loopback, not the internet.
func isPrivateIPv4(ip net.IP) bool {
	v4 := ip.To4()
	if v4 == nil {
		return false
	}
	switch {
	case v4[0] == 10:
		return true
	case v4[0] == 172 && v4[1] >= 16 && v4[1] <= 31:
		return true
	case v4[0] == 192 && v4[1] == 168:
		return true
	}
	return false
}

type printRequest struct {
	Host   string `json:"host"`
	Port   int    `json:"port"`
	Data   string `json:"data"`
	Copies int    `json:"copies"`
}

type reply struct {
	OK      bool   `json:"ok"`
	Version string `json:"version,omitempty"`
	Error   string `json:"error,omitempty"`
}

func (s *Server) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	origin := r.Header.Get("Origin")
	if !s.AllowedOrigin(origin) {
		write(w, http.StatusForbidden, reply{Error: "origin_not_allowed"})
		return
	}
	h := w.Header()
	h.Set("Access-Control-Allow-Origin", origin)
	h.Set("Vary", "Origin")
	if r.Method == http.MethodOptions {
		h.Set("Access-Control-Allow-Methods", "GET, POST")
		h.Set("Access-Control-Allow-Headers", "Content-Type")
		// Chrome asks before a public page may reach a local address (Private Network Access).
		h.Set("Access-Control-Allow-Private-Network", "true")
		h.Set("Access-Control-Max-Age", "600")
		w.WriteHeader(http.StatusNoContent)
		return
	}
	switch {
	case r.URL.Path == "/status" && r.Method == http.MethodGet:
		write(w, http.StatusOK, reply{OK: true, Version: s.Version})
	case r.URL.Path == "/print" && r.Method == http.MethodPost:
		s.print(w, r)
	default:
		write(w, http.StatusNotFound, reply{Error: "not_found"})
	}
}

func (s *Server) print(w http.ResponseWriter, r *http.Request) {
	var req printRequest
	dec := json.NewDecoder(io.LimitReader(r.Body, maxBody))
	if err := dec.Decode(&req); err != nil {
		write(w, http.StatusBadRequest, reply{Error: "invalid_request"})
		return
	}
	ip := net.ParseIP(strings.TrimSpace(req.Host))
	if ip == nil || !s.allowHost(ip) {
		write(w, http.StatusBadRequest, reply{Error: "printer_not_local"})
		return
	}
	if req.Port == 0 {
		req.Port = 9100
	}
	if req.Port < 9100 || req.Port > 9109 {
		write(w, http.StatusBadRequest, reply{Error: "port_not_allowed"})
		return
	}
	data, err := base64.StdEncoding.DecodeString(req.Data)
	if err != nil || len(data) == 0 {
		write(w, http.StatusBadRequest, reply{Error: "invalid_request"})
		return
	}
	copies := req.Copies
	if copies < 1 {
		copies = 1
	}
	if copies > maxCopies {
		copies = maxCopies
	}
	if err := s.send(net.JoinHostPort(ip.String(), fmt.Sprint(req.Port)), data, copies); err != nil {
		logf("print to %s:%d failed: %v", ip, req.Port, err)
		write(w, http.StatusBadGateway, reply{Error: "printer_unreachable"})
		return
	}
	write(w, http.StatusOK, reply{OK: true})
}

func (s *Server) send(address string, data []byte, copies int) error {
	conn, err := s.dial("tcp", address, 4*time.Second)
	if err != nil {
		return err
	}
	defer conn.Close()
	if err := conn.SetDeadline(time.Now().Add(15 * time.Second)); err != nil {
		return err
	}
	for i := 0; i < copies; i++ {
		if _, err := conn.Write(data); err != nil {
			return err
		}
	}
	return nil
}

func write(w http.ResponseWriter, status int, body reply) {
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Cache-Control", "no-store")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(body)
}

var errAlreadyRunning = errors.New("already running")
