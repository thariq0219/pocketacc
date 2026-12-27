package main

import (
	"bytes"
	"encoding/base64"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"net/http/httptest"
	"strings"
	"testing"
	"time"
)

func TestAllowedOrigin(t *testing.T) {
	s := NewServer("test", "http://localhost:5173")
	allowed := []string{"https://pocketacc.app", "https://app.pocketacc.app", "https://alufuq.pocketacc.app", "http://localhost:5173"}
	refused := []string{
		"", "http://pocketacc.app", "https://pocketacc.app.evil.com", "https://evilpocketacc.app",
		"https://a.b.pocketacc.app", "https://app.pocketacc.app:8443", "http://localhost:3000", "null",
	}
	for _, o := range allowed {
		if !s.AllowedOrigin(o) {
			t.Errorf("%q should be allowed", o)
		}
	}
	for _, o := range refused {
		if s.AllowedOrigin(o) {
			t.Errorf("%q should be refused", o)
		}
	}
}

func TestPrivateIPv4(t *testing.T) {
	yes := []string{"10.0.0.5", "172.16.1.1", "172.31.255.1", "192.168.1.50"}
	no := []string{"127.0.0.1", "8.8.8.8", "172.32.0.1", "169.254.1.1", "::1", "fe80::1", "0.0.0.0"}
	for _, a := range yes {
		if !isPrivateIPv4(net.ParseIP(a)) {
			t.Errorf("%s should be local", a)
		}
	}
	for _, a := range no {
		if isPrivateIPv4(net.ParseIP(a)) {
			t.Errorf("%s should be refused", a)
		}
	}
}

func call(t *testing.T, s *Server, method, path, origin, body string) (*http.Response, reply) {
	t.Helper()
	req := httptest.NewRequest(method, path, strings.NewReader(body))
	if origin != "" {
		req.Header.Set("Origin", origin)
	}
	rec := httptest.NewRecorder()
	s.ServeHTTP(rec, req)
	var r reply
	_ = json.Unmarshal(rec.Body.Bytes(), &r)
	return rec.Result(), r
}

func TestStatusAndPreflight(t *testing.T) {
	s := NewServer("1.2.3", "")
	res, r := call(t, s, "GET", "/status", "https://app.pocketacc.app", "")
	if res.StatusCode != 200 || !r.OK || r.Version != "1.2.3" {
		t.Fatalf("status: %d %+v", res.StatusCode, r)
	}
	if res.Header.Get("Access-Control-Allow-Origin") != "https://app.pocketacc.app" {
		t.Fatal("missing CORS header")
	}
	res, _ = call(t, s, "OPTIONS", "/print", "https://app.pocketacc.app", "")
	if res.StatusCode != 204 || res.Header.Get("Access-Control-Allow-Private-Network") != "true" {
		t.Fatalf("preflight: %d %v", res.StatusCode, res.Header)
	}
	res, r = call(t, s, "GET", "/status", "https://evil.example", "")
	if res.StatusCode != 403 || r.Error != "origin_not_allowed" || res.Header.Get("Access-Control-Allow-Origin") != "" {
		t.Fatalf("foreign origin: %d %+v", res.StatusCode, r)
	}
}

// fakePrinter accepts one connection and returns what it received.
func fakePrinter(t *testing.T) (string, <-chan []byte) {
	t.Helper()
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		t.Fatal(err)
	}
	got := make(chan []byte, 1)
	go func() {
		defer ln.Close()
		c, err := ln.Accept()
		if err != nil {
			return
		}
		defer c.Close()
		_ = c.SetDeadline(time.Now().Add(3 * time.Second))
		b, _ := io.ReadAll(c)
		got <- b
	}()
	return ln.Addr().String(), got
}

func TestPrintForwardsBytes(t *testing.T) {
	addr, got := fakePrinter(t)
	s := NewServer("t", "")
	// The fake printer runs on loopback: route the allowed LAN address to it.
	s.dial = func(network, address string, timeout time.Duration) (net.Conn, error) {
		if address != "192.168.1.50:9100" {
			t.Errorf("dialled %s", address)
		}
		return net.DialTimeout(network, addr, timeout)
	}
	payload := []byte{0x1b, 0x40, 'H', 'i', 0x1d, 0x56, 0x42, 0x00}
	body, _ := json.Marshal(printRequest{Host: "192.168.1.50", Port: 9100, Data: base64.StdEncoding.EncodeToString(payload), Copies: 2})
	res, r := call(t, s, "POST", "/print", "https://pocketacc.app", string(body))
	if res.StatusCode != 200 || !r.OK {
		t.Fatalf("print: %d %+v", res.StatusCode, r)
	}
	if b := <-got; !bytes.Equal(b, append(append([]byte{}, payload...), payload...)) {
		t.Fatalf("printer received %v", b)
	}
}

func TestPrintRefusals(t *testing.T) {
	s := NewServer("t", "")
	s.dial = func(string, string, time.Duration) (net.Conn, error) { t.Fatal("must not dial"); return nil, nil }
	data := base64.StdEncoding.EncodeToString([]byte("x"))
	cases := map[string]string{
		`{"host":"8.8.8.8","port":9100,"data":"` + data + `"}`:          "printer_not_local",
		`{"host":"127.0.0.1","port":9100,"data":"` + data + `"}`:        "printer_not_local",
		`{"host":"printer.local","port":9100,"data":"` + data + `"}`:    "printer_not_local",
		`{"host":"192.168.1.50","port":22,"data":"` + data + `"}`:       "port_not_allowed",
		`{"host":"192.168.1.50","port":9100,"data":"%%%"}`:              "invalid_request",
		`{"host":"192.168.1.50","port":9100,"data":""}`:                 "invalid_request",
		`not json`: "invalid_request",
	}
	for body, want := range cases {
		res, r := call(t, s, "POST", "/print", "https://pocketacc.app", body)
		if res.StatusCode != 400 || r.Error != want {
			t.Errorf("%s: got %d %q, want %q", body, res.StatusCode, r.Error, want)
		}
	}
}

func TestPrinterUnreachable(t *testing.T) {
	s := NewServer("t", "")
	s.dial = func(string, string, time.Duration) (net.Conn, error) { return nil, &net.OpError{Op: "dial"} }
	body := `{"host":"192.168.1.99","data":"` + base64.StdEncoding.EncodeToString([]byte("x")) + `"}`
	res, r := call(t, s, "POST", "/print", "https://pocketacc.app", body)
	if res.StatusCode != 502 || r.Error != "printer_unreachable" {
		t.Fatalf("got %d %+v", res.StatusCode, r)
	}
}
