package main

import (
	"crypto/sha256"
	"encoding/hex"
	"net/http"
	"net/http/httptest"
	"os"
	"path/filepath"
	"testing"
)

func TestCheckUpdateAvailable(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"tag_name":"v9.9.9","html_url":"https://example.test/release","body":"notes"}`))
	}))
	defer srv.Close()
	t.Setenv("BAB_UPDATE_URL", srv.URL)
	info, err := (&AppService{}).CheckUpdate()
	if err != nil {
		t.Fatal(err)
	}
	if !info.Available || info.Latest != "9.9.9" || info.URL == "" {
		t.Fatalf("bad update: %+v", info)
	}
}

func TestCheckUpdateCurrentAndPrerelease(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte(`{"tag_name":"v0.1.0","html_url":"https://example.test/old"}`))
	}))
	defer srv.Close()
	t.Setenv("BAB_UPDATE_URL", srv.URL)
	info, err := (&AppService{}).CheckUpdate()
	if err != nil || info.Available {
		t.Fatalf("old release should not update: %+v %v", info, err)
	}
	if compareVersion("v0.7.0", "0.7.0-next") <= 0 {
		t.Fatal("release should be newer than prerelease")
	}
	if compareVersion("v0.7.1", appVersion) <= 0 {
		t.Fatal("0.7.1 should be newer than 0.7.0-next")
	}
}

func TestDownloadUpdateVerifiesSHA(t *testing.T) {
	payload := []byte("fake installer")
	sum := sha256.Sum256(payload)
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		if r.URL.Path == "/setup.exe" {
			w.Write(payload)
			return
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write([]byte(`{"tag_name":"v9.9.9","html_url":"https://example.test","assets":[{"name":"BetterAIBridge-Setup-9.9.9.exe","browser_download_url":"` + srv.URL + `/setup.exe","digest":"sha256:` + hex.EncodeToString(sum[:]) + `"}]}`))
	}))
	defer srv.Close()
	t.Setenv("BAB_UPDATE_URL", srv.URL)
	info, err := CheckUpdate()
	if err != nil || !info.Available || info.AssetSHA256 == "" {
		t.Fatalf("bad info: %+v %v", info, err)
	}
	root := t.TempDir()
	out, err := DownloadUpdate(root, info)
	if err != nil {
		t.Fatal(err)
	}
	got, err := os.ReadFile(out)
	if err != nil || string(got) != string(payload) {
		t.Fatalf("downloaded bytes: %q %v", got, err)
	}
	if filepath.Base(out) != "setup.exe" {
		t.Fatalf("unexpected name: %s", out)
	}
}

func TestDownloadUpdateUsesChecksumAsset(t *testing.T) {
	payload := []byte("checksum installer")
	sum := sha256.Sum256(payload)
	var srv *httptest.Server
	srv = httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch r.URL.Path {
		case "/setup.exe":
			w.Write(payload)
		case "/sha256sums.txt":
			w.Write([]byte(hex.EncodeToString(sum[:]) + "  setup.exe\n"))
		default:
			w.Write([]byte(`{"tag_name":"v9.9.9","assets":[{"name":"setup.exe","browser_download_url":"` + srv.URL + `/setup.exe"},{"name":"sha256sums.txt","browser_download_url":"` + srv.URL + `/sha256sums.txt"}]}`))
		}
	}))
	defer srv.Close()
	t.Setenv("BAB_UPDATE_URL", srv.URL)
	info, err := CheckUpdate()
	if err != nil || info.AssetSHAURL == "" {
		t.Fatalf("missing checksum asset: %+v %v", info, err)
	}
	if _, err := DownloadUpdate(t.TempDir(), info); err != nil {
		t.Fatal(err)
	}
}

func TestDownloadUpdateRejectsMissingChecksum(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write([]byte("installer"))
	}))
	defer srv.Close()
	info := UpdateInfo{Available: true, AssetURL: srv.URL + "/setup.exe"}
	if _, err := DownloadUpdate(t.TempDir(), info); err == nil {
		t.Fatal("missing checksum should fail")
	}
}

func TestDownloadUpdateRejectsBadSHA(t *testing.T) {
	payload := []byte("fake installer")
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		w.Write(payload)
	}))
	defer srv.Close()
	info := UpdateInfo{Available: true, AssetURL: srv.URL + "/setup.exe", AssetSHA256: "deadbeef"}
	if _, err := DownloadUpdate(t.TempDir(), info); err == nil {
		t.Fatal("bad sha should fail")
	}
}

func TestCheckUpdateHTTPError(t *testing.T) {
	srv := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		http.Error(w, "no", http.StatusInternalServerError)
	}))
	defer srv.Close()
	t.Setenv("BAB_UPDATE_URL", srv.URL)
	if _, err := (&AppService{}).CheckUpdate(); err == nil {
		t.Fatal("expected HTTP error")
	}
}
