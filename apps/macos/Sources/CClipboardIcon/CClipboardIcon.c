#include "CClipboardIcon.h"

#include <arpa/inet.h>
#include <curl/curl.h>
#include <ifaddrs.h>
#include <pthread.h>
#include <stdbool.h>
#include <stdint.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>

struct transfer {
  unsigned char *output;
  size_t capacity;
  size_t used;
  int (*cancelled)(void *);
  void *token;
};

static pthread_once_t startup = PTHREAD_ONCE_INIT;
static bool initialized;

static void initialize(void) {
  initialized = curl_global_init(CURL_GLOBAL_DEFAULT) == CURLE_OK;
}

// Swift owns the domain policy. Also enforce the syntax at URL construction
// so a caller cannot supply a scheme, credentials, port, path or query.
static bool valid_host(const char *host) {
  const char *label = host;
  for (const char *p = host; p - host <= 253; p++) {
    if (*p == '.' || *p == '\0') {
      if (p == label || p - label > 63 || *label == '-' || p[-1] == '-') return false;
      if (*p == '\0') return label != host && *label >= 'a' && *label <= 'z';
      label = p + 1;
    } else if (!((*p >= 'a' && *p <= 'z') || (*p >= '0' && *p <= '9') || *p == '-')) {
      return false;
    }
  }
  return false;
}

// IANA IPv4 Special-Purpose Address Registry, including the special anycast
// assignments, plus multicast. The two high /4 blocks also cover broadcast.
static bool public_address(struct in_addr address) {
  static const struct {
    const char *network;
    unsigned bits;
  } excluded[] = {
    {"0.0.0.0", 8},       {"10.0.0.0", 8},      {"100.64.0.0", 10},   {"127.0.0.0", 8},
    {"169.254.0.0", 16},  {"172.16.0.0", 12},   {"192.0.0.0", 24},    {"192.0.2.0", 24},
    {"192.31.196.0", 24}, {"192.52.193.0", 24}, {"192.88.99.0", 24},  {"192.168.0.0", 16},
    {"192.175.48.0", 24}, {"198.18.0.0", 15},   {"198.51.100.0", 24}, {"203.0.113.0", 24},
    {"224.0.0.0", 4},     {"240.0.0.0", 4},
  };
  for (size_t i = 0; i < sizeof(excluded) / sizeof(excluded[0]); i++) {
    struct in_addr network;
    if (inet_pton(AF_INET, excluded[i].network, &network) != 1) return false;
    uint32_t mask = UINT32_MAX << (32 - excluded[i].bits);
    if ((ntohl(address.s_addr) & mask) == ntohl(network.s_addr)) return false;
  }

  // Public addresses assigned to this Mac are still local destinations.
  struct ifaddrs *interfaces = NULL;
  if (getifaddrs(&interfaces) != 0 || !interfaces) return false;
  bool allowed = true;
  for (struct ifaddrs *entry = interfaces; entry; entry = entry->ifa_next) {
    const struct sockaddr *local = entry->ifa_addr;
    if (!local || local->sa_family != AF_INET) continue;
    if (((const struct sockaddr_in *)local)->sin_addr.s_addr == address.s_addr) {
      allowed = false;
      break;
    }
  }
  freeifaddrs(interfaces);
  return allowed;
}

// Check the actual destination on every connect attempt, including alternate
// DNS answers. A separate preflight lookup would allow the answer to change.
static curl_socket_t open_socket(void *context, curlsocktype purpose, struct curl_sockaddr *peer) {
  struct transfer *request = context;
  struct sockaddr_in address;
  if (purpose != CURLSOCKTYPE_IPCXN || peer->family != AF_INET ||
      peer->socktype != SOCK_STREAM || peer->addrlen != sizeof(address)) return CURL_SOCKET_BAD;
  memcpy(&address, &peer->addr, sizeof(address));
  if (address.sin_family != AF_INET || ntohs(address.sin_port) != 443 ||
      !public_address(address.sin_addr) || request->cancelled(request->token)) return CURL_SOCKET_BAD;
  return socket(peer->family, peer->socktype, peer->protocol);
}

static int before_request(void *context, char *remote, char *local, int port, int local_port) {
  (void)local;
  (void)local_port;
  struct transfer *request = context;
  struct in_addr address;
  if (port != 443 || !remote || inet_pton(AF_INET, remote, &address) != 1 ||
      !public_address(address) || request->cancelled(request->token)) return CURL_PREREQFUNC_ABORT;
  return CURL_PREREQFUNC_OK;
}

static int progress(void *context, curl_off_t total, curl_off_t received,
                    curl_off_t upload, curl_off_t sent) {
  (void)total;
  (void)received;
  (void)upload;
  (void)sent;
  struct transfer *request = context;
  return request->cancelled(request->token) ? 1 : 0;
}

static size_t receive(char *bytes, size_t size, size_t count, void *context) {
  struct transfer *request = context;
  // libcurl delivers bytes (size == 1), including for chunked responses
  // without a trustworthy Content-Length.
  if (size != 1 || count > request->capacity - request->used || request->cancelled(request->token)) return 0;
  memcpy(request->output + request->used, bytes, count);
  request->used += count;
  return count;
}

size_t atd_fetch_favicon(const char *host, unsigned char *output, size_t capacity,
                         int (*cancelled)(void *), void *token) {
  if (!host || !output || !capacity || capacity > INT64_MAX || !cancelled ||
      cancelled(token) || !valid_host(host)) return 0;
  // Never let a TLS debug environment opt this process into writing a key log.
  if (getenv("SSLKEYLOGFILE")) return 0;
  char url[sizeof("https:///favicon.ico") + 253];
  int length = snprintf(url, sizeof(url), "https://%s/favicon.ico", host);
  if (length < 0 || (size_t)length >= sizeof(url)) return 0;
  if (pthread_once(&startup, initialize) != 0 || !initialized) return 0;

  // A fresh easy handle has no shared cookies, credentials or connection pool.
  CURL *curl = curl_easy_init();
  if (!curl) return 0;
  struct transfer request = {output, capacity, 0, cancelled, token};
  size_t result = 0;
  long status = 0;
#define SET(option, value) \
  do { \
    if (curl_easy_setopt(curl, option, value) != CURLE_OK) goto done; \
  } while (0)
  SET(CURLOPT_URL, url);
  SET(CURLOPT_PROTOCOLS_STR, "https");
  SET(CURLOPT_PROXY, "");
  SET(CURLOPT_FOLLOWLOCATION, 0L);
  SET(CURLOPT_HTTPAUTH, (long)CURLAUTH_NONE);
  SET(CURLOPT_NETRC, (long)CURL_NETRC_IGNORED);
  SET(CURLOPT_SSL_VERIFYPEER, 1L);
  SET(CURLOPT_SSL_VERIFYHOST, 2L);
  SET(CURLOPT_NOSIGNAL, 1L);
  SET(CURLOPT_TIMEOUT_MS, 4000L);
  SET(CURLOPT_IPRESOLVE, (long)CURL_IPRESOLVE_V4);
  SET(CURLOPT_OPENSOCKETFUNCTION, open_socket);
  SET(CURLOPT_OPENSOCKETDATA, &request);
  SET(CURLOPT_PREREQFUNCTION, before_request);
  SET(CURLOPT_PREREQDATA, &request);
  SET(CURLOPT_XFERINFOFUNCTION, progress);
  SET(CURLOPT_XFERINFODATA, &request);
  SET(CURLOPT_NOPROGRESS, 0L);
  SET(CURLOPT_MAXFILESIZE_LARGE, (curl_off_t)capacity);
  SET(CURLOPT_WRITEFUNCTION, receive);
  SET(CURLOPT_WRITEDATA, &request);
#undef SET
  if (!cancelled(token) && curl_easy_perform(curl) == CURLE_OK &&
      curl_easy_getinfo(curl, CURLINFO_RESPONSE_CODE, &status) == CURLE_OK &&
      status == 200 && !cancelled(token)) result = request.used;
done:
  curl_easy_cleanup(curl);
  return result;
}
