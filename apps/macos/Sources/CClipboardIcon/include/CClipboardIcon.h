#ifndef ATD_CCLIPBOARDICON_H
#define ATD_CCLIPBOARDICON_H

#include <stddef.h>

// Synchronous, one host per call. The caller owns the buffer and validates the
// image. A zero length means that no bytes may be used, even after a partial read.
size_t atd_fetch_favicon(const char *host, unsigned char *output, size_t capacity,
                         int (*cancelled)(void *), void *token);

#endif
