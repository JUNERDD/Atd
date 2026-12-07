use super::scrubber;
use serde_json::{Value, json};
use std::io::{self, Cursor, Write};
use zip::{CompressionMethod, ZipWriter, write::SimpleFileOptions};

pub const MAX_ARCHIVE: usize = 8 * 1024 * 1024;
pub const MAX_LOG: usize = 512 * 1024;
pub const MAX_SNAPSHOT: usize = 600 * 1024;
const MAX_PREVIEW: usize = 128 * 1024;
const MAX_EXCERPT: usize = 16 * 1024;

// A closed inventory prevents aliases, traversal or nested paths from admitting auth/token,
// ledger.json, audit streams, sessions or memories even when a caller supplies a bad label.
#[derive(Debug, Clone, Copy)]
pub enum Source {
    Environment,
    Breadcrumbs,
    ServiceLog,
}
impl Source {
    fn path(self) -> &'static str {
        match self {
            Self::Environment => "environment.json",
            Self::Breadcrumbs => "renderer-breadcrumbs.json",
            Self::ServiceLog => "logs/service.tail.log",
        }
    }
}

#[derive(Debug)]
struct Entry {
    source: Source,
    bytes: Option<String>,
    hits: usize,
    status: &'static str,
}

#[derive(Debug, Default)]
pub struct Bundle {
    entries: Vec<Entry>,
    total: usize,
}

impl Bundle {
    pub fn add(&mut self, source: Source, raw: Option<&[u8]>) {
        let max = if matches!(source, Source::ServiceLog) {
            MAX_LOG
        } else {
            MAX_SNAPSHOT
        };
        let item = match raw {
            None => Err("omitted_unavailable"),
            Some(bytes) if bytes.len() > max => Err("omitted_size_cap"),
            Some(bytes) => match source {
                Source::ServiceLog => std::str::from_utf8(bytes)
                    .map(scrubber::text)
                    .map_err(|_| "omitted_redaction_error"),
                _ => serde_json::from_slice::<Value>(bytes)
                    .map(|mut v| {
                        let n = scrubber::json(&mut v);
                        (v.to_string(), n)
                    })
                    .map_err(|_| "omitted_redaction_error"),
            },
        };
        let (bytes, hits, status) = match item {
            Ok((s, n)) if self.total + s.len() <= MAX_ARCHIVE - 16384 => {
                self.total += s.len();
                (Some(s), n, "included")
            }
            Ok(_) => (None, 0, "omitted_size_cap"),
            Err(s) => (None, 0, s),
        };
        self.entries.push(Entry {
            source,
            bytes,
            hits,
            status,
        });
    }
    pub fn omitted(&self) -> usize {
        self.entries.iter().filter(|v| v.bytes.is_none()).count()
    }
    pub fn preview(&self, at: &str, name: &str) -> Value {
        let mut remaining = MAX_PREVIEW;
        let files: Vec<_> = self.entries.iter().map(|entry| {
            let full = entry.bytes.as_deref();
            let excerpt = full.map(|text|scrubber::prefix(text,remaining.min(MAX_EXCERPT)));
            remaining -= excerpt.map_or(0,str::len);
            let truncated = excerpt.zip(full).is_some_and(|(part,original)|part.len() < original.len());
            json!({
                "path":entry.source.path(), "status":entry.status, "byteSize":full.map_or(0,str::len),
                "redactionHits":entry.hits, "previewExcerpt":excerpt, "excerptTruncated":truncated
            })
        }).collect();
        json!({"generatedAt":at,"suggestedFileName":name,"totalUncompressedBytes":self.total,
            "totalRedactionHits":self.entries.iter().map(|e|e.hits).sum::<usize>(),"omittedFileCount":self.omitted(),"files":files})
    }
    pub fn archive(&self) -> io::Result<Vec<u8>> {
        let mut zip = ZipWriter::new(Cursor::new(Vec::new()));
        for e in &self.entries {
            if let Some(data) = &e.bytes {
                zip.start_file(
                    e.source.path(),
                    SimpleFileOptions::default().compression_method(CompressionMethod::Deflated),
                )?;
                for chunk in data.as_bytes().chunks(64 * 1024) {
                    zip.write_all(chunk)?;
                }
            }
        }
        let bytes = zip.finish()?.into_inner();
        if bytes.len() > MAX_ARCHIVE {
            return Err(io::Error::other("Support archive exceeds its size limit"));
        }
        Ok(bytes)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    #[test]
    fn exact_archive_budget_is_admitted_and_overflow_is_omitted() {
        // Model the last two available bytes without allocating the preceding contents.
        let mut b = Bundle {
            total: MAX_ARCHIVE - 16384 - 2,
            ..Bundle::default()
        };
        b.add(Source::Environment, Some(b"{}"));
        b.add(Source::Breadcrumbs, Some(b"[]"));
        let preview = b.preview("now", "support.zip");
        assert_eq!(preview["files"][0]["status"], "included");
        assert_eq!(preview["files"][1]["status"], "omitted_size_cap");
        let bytes = b.archive().unwrap();
        assert!(bytes.len() < MAX_ARCHIVE);
        let zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert_eq!(zip.file_names().collect::<Vec<_>>(), ["environment.json"]);
    }

    #[test]
    fn rejects_oversized_and_invalid_sources_but_archives_safe_entries() {
        let mut b = Bundle::default();
        b.add(Source::Environment, Some(b"{}"));
        b.add(Source::ServiceLog, Some(&vec![b'x'; MAX_LOG + 1]));
        b.add(Source::Breadcrumbs, Some(&[0xff]));
        assert_eq!(b.omitted(), 2);
        let bytes = b.archive().unwrap();
        let zip = zip::ZipArchive::new(Cursor::new(bytes)).unwrap();
        assert_eq!(zip.file_names().collect::<Vec<_>>(), ["environment.json"]);
        assert_eq!(
            b.preview("now", "support.zip")["files"][2]["status"],
            "omitted_redaction_error"
        );
    }
}
