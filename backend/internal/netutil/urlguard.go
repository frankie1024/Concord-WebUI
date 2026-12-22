package netutil

import (
	"errors"
	"fmt"
	"net"
	"net/http"
	"net/url"
	"strings"
)

var (
	// Cloud metadata & link-local ranges that should NEVER be reachable from user-supplied URLs.
	awsIPv6Metadata = net.ParseIP("fd00:ec2::254")
)

func isBlockedMetadataHost(host string) bool {
	h := strings.TrimSuffix(strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]")), ".")
	switch h {
	case "metadata.google.internal", "metadata.goog", "metadata.azure.com", "metadata.tencentyun.com":
		return true
	}
	return false
}

func isLinkLocalOrMetadataIP(ip net.IP) bool {
	if ip == nil {
		return false
	}
	if ip.IsUnspecified() || ip.IsLinkLocalUnicast() || ip.IsLinkLocalMulticast() || ip.IsMulticast() {
		return true
	}
	if ip4 := ip.To4(); ip4 != nil {
		// 169.254.0.0/16 (AWS/GCP/Azure/Alibaba metadata + link-local) and 0.0.0.0/8
		if (ip4[0] == 169 && ip4[1] == 254) || ip4[0] == 0 {
			return true
		}
		// 100.100.100.200 (Alibaba Cloud metadata)
		if ip4[0] == 100 && ip4[1] == 100 && ip4[2] == 100 && ip4[3] == 200 {
			return true
		}
	}
	if awsIPv6Metadata != nil && ip.Equal(awsIPv6Metadata) {
		return true
	}
	return false
}

func isPrivateOrLoopbackHost(host string, ip net.IP) bool {
	h := strings.TrimSuffix(strings.ToLower(strings.Trim(strings.TrimSpace(host), "[]")), ".")
	if h == "localhost" || strings.HasSuffix(h, ".localhost") {
		return true
	}
	if ip != nil {
		return ip.IsLoopback() || ip.IsPrivate()
	}
	return false
}

// ValidateExternalURL validates a user-supplied HTTP(S) URL.
// It ALWAYS blocks non-http(s) schemes and cloud metadata / link-local endpoints.
// When blockPrivate is true, it also blocks loopback and RFC1918/ULA private addresses.
// When blockPrivate is false (the default), local LAN services such as Sub-Store or
// subconverter continue to work out of the box with zero extra configuration.
func ValidateExternalURL(rawURL string, blockPrivate bool) (*url.URL, error) {
	trimmed := strings.TrimSpace(rawURL)
	u, err := url.Parse(trimmed)
	if err != nil {
		return nil, fmt.Errorf("invalid URL: %w", err)
	}
	scheme := strings.ToLower(u.Scheme)
	if scheme != "http" && scheme != "https" {
		return nil, errors.New("URL must start with http:// or https://")
	}
	host := u.Hostname()
	if host == "" {
		return nil, errors.New("URL host is required")
	}
	if isBlockedMetadataHost(host) {
		return nil, errors.New("URL points to a restricted metadata host")
	}
	if ip := net.ParseIP(host); ip != nil {
		if isLinkLocalOrMetadataIP(ip) {
			return nil, errors.New("URL points to a restricted link-local or metadata address")
		}
		if blockPrivate && isPrivateOrLoopbackHost(host, ip) {
			return nil, errors.New("URL points to a private or loopback address (blocked by BLOCK_PRIVATE_SUBSCRIPTIONS)")
		}
	} else if blockPrivate && isPrivateOrLoopbackHost(host, nil) {
		return nil, errors.New("URL points to a loopback host (blocked by BLOCK_PRIVATE_SUBSCRIPTIONS)")
	}
	return u, nil
}

// SafeCheckRedirect enforces ValidateExternalURL on every HTTP redirect hop so an
// attacker cannot bypass URL checks via a 302 redirect to a metadata endpoint.
func SafeCheckRedirect(blockPrivate bool) func(req *http.Request, via []*http.Request) error {
	return func(req *http.Request, via []*http.Request) error {
		if len(via) >= 10 {
			return errors.New("stopped after 10 redirects")
		}
		if _, err := ValidateExternalURL(req.URL.String(), blockPrivate); err != nil {
			return fmt.Errorf("blocked redirect target: %w", err)
		}
		return nil
	}
}
