// Recognizes the text of a PDF's pages or of an image on this Mac, with the on-device Vision
// framework and nothing to install. Prints one `--- Page N (OCR) ---` section per PDF page, or the
// image's text. Languages are detected automatically.
//
//   osascript -l JavaScript ocr.js <file> [first page] [last page]
//
// Images are any format macOS reads (PNG, JPEG, HEIC, TIFF, GIF, BMP, WebP). Pages render at up
// to 2400 pixels on their long side, which keeps small print legible.
if (typeof ObjC !== 'undefined') {
  ObjC.import('Vision');
  ObjC.import('PDFKit');
  ObjC.import('AppKit');
  globalThis.run = recognizeFile;
}

function recognize(handler) {
  const request = $.VNRecognizeTextRequest.alloc.init;
  request.recognitionLevel = $.VNRequestTextRecognitionLevelAccurate;
  request.usesLanguageCorrection = true;
  request.automaticallyDetectsLanguage = true;
  if (!handler.performRequestsError($([request]), $())) return null;
  const lines = [];
  const results = request.results;
  for (let i = 0; i < results.count; i++) {
    const best = results.objectAtIndex(i).topCandidates(1).firstObject;
    if (best && !best.isNil()) lines.push(best.string.js);
  }
  return lines.join('\n');
}

function pageText(page) {
  const box = page.boundsForBox($.kPDFDisplayBoxMediaBox);
  const scale = Math.min(3, 2400 / Math.max(box.size.width, box.size.height, 1));
  const size = $.NSMakeSize(box.size.width * scale, box.size.height * scale);
  const image = page.thumbnailOfSizeForBox(size, $.kPDFDisplayBoxMediaBox);
  const bitmap = $.NSBitmapImageRep.imageRepWithData(image.TIFFRepresentation);
  return recognize($.VNImageRequestHandler.alloc.initWithCGImageOptions(bitmap.CGImage, $()));
}

/** Whether the file starts like a PDF; asking PDFKit about an image logs a CoreGraphics error. */
function isPdf(path) {
  const handle = $.NSFileHandle.fileHandleForReadingAtPath(path);
  if (handle.isNil()) throw new Error('The file cannot be opened.');
  const head = $.NSString.alloc.initWithDataEncoding(
    handle.readDataOfLength(5),
    $.NSASCIIStringEncoding,
  );
  // JXA sends zero-argument Objective-C selectors on property access.
  Reflect.get(handle, 'closeFile');
  return !head.isNil() && head.js === '%PDF-';
}

function recognizeFile(argv) {
  const [path, firstArg, lastArg] = argv;
  if (!path) throw new Error('Usage: ocr.js <file> [first page] [last page]');
  const url = $.NSURL.fileURLWithPath(path);
  if (!isPdf(path)) {
    const text = recognize($.VNImageRequestHandler.alloc.initWithURLOptions(url, $()));
    if (text === null) throw new Error('Not a PDF or an image macOS can read.');
    return text || '[No text recognized]';
  }
  const doc = $.PDFDocument.alloc.initWithURL(url);
  if (doc.isNil()) throw new Error('The PDF cannot be opened.');
  if (doc.isLocked) throw new Error('The PDF is locked with a password.');
  const count = doc.pageCount;
  const first = Math.max(1, Number(firstArg) || 1);
  const last = Math.min(count, Number(lastArg) || count);
  const sections = [];
  for (let n = first; n <= last; n++) {
    const text = pageText(doc.pageAtIndex(n - 1));
    const body = text === null ? '[Recognition failed]' : text || '[No text recognized]';
    sections.push(`--- Page ${n} (OCR) ---\n${body}`);
  }
  return sections.join('\n\n');
}

// The JXA entry above serves macOS. On Windows Atd's own Node locates its matching native helper.
if (typeof process !== 'undefined' && process.platform === 'win32') {
  const path = process.getBuiltinModule('node:path');
  const { spawnSync } = process.getBuiltinModule('node:child_process');
  const nodeDir = path.dirname(process.execPath);
  const resources = path.dirname(nodeDir);
  if (
    path.basename(nodeDir).toLowerCase() !== 'node' ||
    path.basename(resources).toLowerCase() !== 'resources'
  ) {
    throw new Error("Run this script with the Node executable in Atd's resources/node directory.");
  }
  const helper = path.join(path.dirname(resources), 'atd-sandbox-helper.exe');
  const fs = process.getBuiltinModule('node:fs');
  const [input, first, last, ...extra] = process.argv.slice(2);
  if (!input || extra.length) throw new Error('Expected a PDF or image, and optional page range.');
  const file = path.resolve(input);
  const fd = fs.openSync(file, 'r');
  const head = Buffer.alloc(5);
  try {
    fs.readSync(fd, head, 0, head.length, 0);
  } finally {
    fs.closeSync(fd);
  }
  function invoke(args) {
    const child = spawnSync(helper, args, {
      encoding: 'utf8',
      windowsHide: true,
      timeout: 30000,
      maxBuffer: 4 * 1024 * 1024,
    });
    if (child.error) throw child.error;
    if (child.status !== 0) throw new Error(child.stderr.trim() || 'Windows recognition failed.');
    return child.stdout.trimEnd();
  }
  if (head.toString('ascii') === '%PDF-') {
    const count = Number(invoke(['pdf-count', file]));
    const start = Number(first ?? 1),
      end = Math.min(Number(last ?? count), count);
    if (
      !Number.isSafeInteger(count) ||
      !Number.isSafeInteger(start) ||
      !Number.isSafeInteger(end) ||
      start < 1 ||
      end < start
    )
      throw new Error('Invalid PDF page range.');
    for (let page = start; page <= end; page++) {
      const body = invoke(['pdf-ocr', file, String(page)]);
      console.log(`--- Page ${page} (OCR) ---\n${body || '[No text recognized]'}`);
    }
  } else {
    if (first || last) throw new Error('A page range requires a PDF.');
    console.log(invoke(['image-ocr', file]) || '[No text recognized]');
  }
}
