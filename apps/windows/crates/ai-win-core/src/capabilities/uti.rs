/// Maps lowercase Uniform Type Identifiers to `COMDLG_FILTERSPEC` extension patterns.
///
/// Covers all 40 canonical Atd trigger UTIs (`apps/agent-service/src/plugins/triggers/file-types.ts`),
/// abstract base UTIs (`public.data`, `public.item`, `public.content`), and common cross-platform
/// document, archive, media, and source-code UTIs resolved by macOS `UTType`.
pub(super) fn extensions(uti: &str) -> Option<&'static str> {
    let spec = match uti {
        // Abstract base UTIs covering arbitrary regular files.
        "public.data" | "public.item" | "public.content" | "public.composite-content" => "*.*",

        // Media and content families.
        "public.image" => {
            "*.png;*.jpg;*.jpeg;*.gif;*.webp;*.heic;*.heif;*.tif;*.tiff;*.bmp;*.avif;*.svg;*.ico"
        }
        "public.audio" => {
            "*.mp3;*.wav;*.m4a;*.aac;*.flac;*.ogg;*.oga;*.opus;*.aif;*.aiff;*.caf;*.mid;*.midi"
        }
        "public.movie" | "public.video" => {
            "*.mp4;*.m4v;*.mov;*.avi;*.mkv;*.webm;*.mpg;*.mpeg;*.3gp"
        }
        "public.audiovisual-content" => {
            "*.mp3;*.wav;*.m4a;*.aac;*.flac;*.ogg;*.oga;*.opus;*.aif;*.aiff;*.caf;*.mid;*.midi;*.mp4;*.m4v;*.mov;*.avi;*.mkv;*.webm;*.mpg;*.mpeg;*.3gp"
        }
        "public.plain-text"
        | "public.utf8-plain-text"
        | "public.utf16-plain-text"
        | "public.utf16-external-plain-text" => {
            "*.txt;*.text;*.log;*.md;*.markdown;*.csv;*.tsv;*.rst;*.adoc;*.tex;*.org;*.nfo;*.cfg;*.conf;*.ini;*.toml;*.env"
        }
        "public.text" => {
            "*.txt;*.text;*.log;*.md;*.markdown;*.csv;*.tsv;*.json;*.jsonl;*.xml;*.yaml;*.yml;*.html;*.htm;*.xhtml;*.css;*.js;*.ts;*.tsx;*.jsx;*.rtf;*.toml;*.ini;*.cfg;*.conf"
        }
        "public.spreadsheet" => "*.xlsx;*.xls;*.xlsm;*.ods;*.csv;*.tsv;*.numbers",
        "public.presentation" => "*.pptx;*.ppt;*.odp;*.key",
        "public.archive" => "*.zip;*.tar;*.gz;*.tgz;*.bz2;*.xz;*.zst;*.7z;*.rar",
        "public.source-code" => {
            "*.rs;*.ts;*.tsx;*.js;*.jsx;*.mjs;*.cjs;*.py;*.go;*.java;*.kt;*.swift;*.c;*.h;*.cpp;*.hpp;*.cs;*.rb;*.php;*.lua;*.dart;*.zig;*.sql;*.sh;*.ps1;*.html;*.css"
        }
        "public.script" => {
            "*.py;*.rb;*.pl;*.lua;*.js;*.mjs;*.ts;*.sh;*.bash;*.zsh;*.ps1;*.bat;*.cmd"
        }
        "public.shell-script" => "*.sh;*.bash;*.zsh;*.fish;*.ps1;*.bat;*.cmd",

        // Structured text, web, and data formats.
        "public.html" => "*.html;*.htm;*.xhtml",
        "public.xhtml" => "*.xhtml;*.xht",
        "public.xml" => "*.xml;*.xsd;*.xsl;*.xslt;*.rss;*.atom",
        "public.json" => "*.json;*.jsonc;*.json5;*.jsonl;*.ndjson;*.geojson",
        "public.jsonl" | "org.ndjson" => "*.jsonl;*.ndjson",
        "public.yaml" => "*.yaml;*.yml",
        "public.toml" => "*.toml",
        "public.log" => "*.log;*.txt",
        "public.delimited-values-text" => "*.csv;*.tsv",
        "public.comma-separated-values-text" => "*.csv",
        "public.tab-separated-values-text" | "public.utf8-tab-separated-values-text" => {
            "*.tsv;*.tab"
        }
        "net.daringfireball.markdown" | "public.markdown" => "*.md;*.markdown;*.mdx;*.mdc",
        "public.rtf" => "*.rtf",
        "com.apple.property-list"
        | "com.apple.xml-property-list"
        | "com.apple.binary-property-list" => "*.plist;*.entitlements",
        "public.calendar-event" | "com.apple.ical.ics" => "*.ics",
        "public.vcard" => "*.vcf",
        "public.vtt" => "*.vtt",
        "public.srt" => "*.srt",
        "public.m3u-playlist" => "*.m3u;*.m3u8",
        "public.font" => "*.ttf;*.otf;*.woff;*.woff2",
        "public.database" | "com.almworks.sqlite3" | "org.sqlite.sqlite3" => {
            "*.sqlite;*.sqlite3;*.db"
        }

        // PDF, Microsoft Office, Office OpenXML, OpenDocument (ODF), iWork, and EPUB.
        "com.adobe.pdf" | "public.pdf" => "*.pdf",
        "com.microsoft.word.doc" => "*.doc",
        "org.openxmlformats.wordprocessingml.document" => "*.docx",
        "org.openxmlformats.wordprocessingml.document.macroenabled" => "*.docm",
        "com.microsoft.excel.xls" => "*.xls",
        "org.openxmlformats.spreadsheetml.sheet" => "*.xlsx",
        "org.openxmlformats.spreadsheetml.sheet.macroenabled"
        | "com.microsoft.excel.openxmlformats.spreadsheetml.sheet.macroenabled" => "*.xlsm",
        "com.microsoft.powerpoint.ppt" => "*.ppt",
        "org.openxmlformats.presentationml.presentation" => "*.pptx",
        "org.openxmlformats.presentationml.presentation.macroenabled" => "*.pptm",
        "org.openxmlformats.openxml" => "*.docx;*.xlsx;*.pptx;*.docm;*.xlsm;*.pptm",
        "org.oasis-open.opendocument.text" => "*.odt",
        "org.oasis-open.opendocument.spreadsheet" => "*.ods",
        "org.oasis-open.opendocument.presentation" => "*.odp",
        "com.apple.iwork.pages.sffpages" | "com.apple.iwork.pages.pages" => "*.pages",
        "com.apple.iwork.numbers.sffnumbers" | "com.apple.iwork.numbers.numbers" => "*.numbers",
        "com.apple.iwork.keynote.sffkey" | "com.apple.iwork.keynote.key" => "*.key",
        "org.idpf.epub-container" | "public.epub" => "*.epub",

        // Archives and disk images.
        "public.zip-archive" | "com.pkware.zip-archive" => "*.zip",
        "public.tar-archive" => "*.tar",
        "org.gnu.gnu-zip-archive" | "org.gnu.gnu-zip-tar-archive" => "*.gz;*.tgz",
        "public.bzip2-archive" => "*.bz2",
        "org.tukaani.xz-archive" => "*.xz",
        "public.zstandard-archive" | "com.facebook.zst" => "*.zst",
        "org.7-zip.7-zip-archive" => "*.7z",
        "com.rarlab.rar-archive" => "*.rar",
        "public.disk-image" | "com.apple.disk-image" => "*.dmg;*.iso",

        // Images.
        "public.png" => "*.png",
        "public.jpeg" => "*.jpg;*.jpeg",
        "com.compuserve.gif" => "*.gif",
        "public.heic" => "*.heic",
        "public.heif" => "*.heif",
        "public.tiff" => "*.tif;*.tiff",
        "org.webmproject.webp" | "public.webp" => "*.webp",
        "public.svg-image" => "*.svg",
        "com.microsoft.bmp" => "*.bmp",
        "com.microsoft.ico" => "*.ico",
        "public.avif" => "*.avif",
        "public.camera-raw-image" => "*.raw;*.dng;*.cr2;*.cr3;*.nef;*.arw",

        // Audio and video.
        "public.mp3" => "*.mp3",
        "public.mpeg-4-audio" => "*.m4a;*.mp4",
        "public.aac-audio" => "*.aac",
        "com.microsoft.waveform-audio" | "public.wav" => "*.wav",
        "public.aiff-audio" | "public.aifc-audio" => "*.aif;*.aiff",
        "org.xiph.flac" | "public.flac" => "*.flac",
        "org.xiph.ogg-audio" | "org.xiph.vorbis" => "*.ogg;*.oga",
        "org.xiph.opus" => "*.opus",
        "com.apple.coreaudio-format" => "*.caf",
        "public.midi-audio" => "*.mid;*.midi",
        "public.mpeg-4" => "*.mp4;*.m4v",
        "com.apple.quicktime-movie" => "*.mov;*.qt",
        "com.apple.m4v-video" => "*.m4v",
        "public.avi" | "com.microsoft.advanced-systems-format" => "*.avi",
        "org.matroska.mkv" => "*.mkv",
        "org.webmproject.webm" => "*.webm",
        "public.mpeg" | "public.mpeg-2-video" => "*.mpg;*.mpeg",
        "public.3gpp" => "*.3gp",

        // Code and stylesheets.
        "public.css" => "*.css",
        "com.netscape.javascript-source" | "public.javascript-source" => "*.js;*.mjs;*.cjs;*.jsx",
        "public.typescript-source" | "com.microsoft.typescript" => "*.ts;*.tsx;*.mts;*.cts",
        "public.python-script" => "*.py;*.pyi",
        "public.ruby-script" => "*.rb",
        "public.php-script" => "*.php",
        "public.perl-script" => "*.pl;*.pm",
        "public.swift-source" => "*.swift",
        "public.rust-source" | "org.rust-lang.rust-source" => "*.rs",
        "public.go-source" => "*.go",
        "com.sun.java-source" => "*.java",
        "public.c-source" => "*.c",
        "public.c-header" => "*.h",
        "public.c-plus-plus-source" => "*.cpp;*.cc;*.cxx",
        "public.c-plus-plus-header" => "*.hpp;*.hh;*.hxx",
        "public.objective-c-source" => "*.m",
        "public.objective-c-plus-plus-source" => "*.mm",
        "com.microsoft.c-sharp" => "*.cs",
        "public.sql" => "*.sql",
        "public.patch-file" => "*.patch;*.diff",

        _ => return None,
    };
    Some(spec)
}
