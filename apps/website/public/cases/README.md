# Interface scenes

The “Interfaces” section (`#cases`) is a ten-case timeline of static images. Its labels, captions,
image descriptions and paths live in [`src/content/cases.ts`](../../src/content/cases.ts).

## Current static images

`showcase/<lang>/<id>.webp` contains transparent product foregrounds, in English (`en`) and Chinese (`zh`).
They are 1440 × 900 exports of editable product compositions on the canonical Website page,
section `project/4227:9667` (“W · Website · Static showcase · 2026-11-15”). Export PNG at 1×,
then encode WebP at quality 88, retaining alpha. Export each foreground in isolation, without its
surrounding `Preview` frame. Keep the complete 16:10 frame; the website does not crop it.

`showcase/background.webp` is the shared stationary backdrop (`project/4238:13417`). It sits
outside the animated slides, so switching cases fades only their product foregrounds. Each Figma
preview and website review places that same backdrop beneath the foreground. Glass surfaces keep
aligned, clipped backdrop instances beneath their material so isolated exports preserve the blur.
Center the complete product composition inside a 1200 × 700 safe area on the 1440 × 900 canvas;
include floating menus and toolbars in that composition, and leave room for their shadows.
Mini Panel is the exception: place the visible glass rail 32 px from the right edge (16 px on a
720 px stage), with task activity opening to the left. Preserve its vertical safe margins and realign the clipped glass backdrops
to the stationary wallpaper whenever the composition moves.

| Case                  | English source | Chinese source |
| --------------------- | -------------- | -------------- |
| Selection toolbar     | `4232:13537`   | `4232:13538`   |
| Review and write-back | `4232:13539`   | `4232:13540`   |
| Screenshot            | `4232:13541`   | `4232:13542`   |
| Main panel            | `4232:13543`   | `4232:13544`   |
| Conversation          | `4232:13545`   | `4232:13546`   |
| Mini Panel            | `4232:13547`   | `4232:13548`   |
| Computer use          | `4232:13549`   | `4232:13550`   |
| Apps                  | `4232:13551`   | `4232:13552`   |
| Automations           | `4232:13553`   | `4232:13554`   |
| Settings              | `4232:13555`   | `4232:13556`   |

The compositions reuse current connected product controls, enlarge the useful interface, remove
unrelated desktop windows and retain editable text. The screenshot scene includes the screenshot
command row with Ask Atd, Explain, Translate, Extract table, Copy text and Select Text. The review
card shows the original and revised answer with copy, insert and replace actions. Example data is
synthetic. These are designed illustrations, not recordings of a live service session.

The shared dusk mountain backdrop is Nathan Anderson’s _Red sunset on a mountain_, reused from
the release-blog artwork ([Wikimedia Commons](<https://commons.wikimedia.org/wiki/File:Red_sunset_on_a_mountain_(Unsplash).jpg>),
CC0 1.0 Public Domain). Desktop and compact website reviews reference these compositions through
connected instances. Update each illustration, both local exports and its alt text together.

## Capability scenes

`features/<lang>/<slug>.webp` holds the scenes of capability pages that no showcase case depicts
(`illustration.scene` in `src/content/features/`). They are made and exported exactly like the
showcase's foregrounds, in the same section, and appear only on the capability hub and pages, never
in the homepage timeline. Each foreground's own export setting (PNG, 1×, contents only) keeps it
transparent; overriding the format or scale when exporting bakes in the backdrop.

| Scene          | English source | Chinese source | Product source                                  |
| -------------- | -------------- | -------------- | ----------------------------------------------- |
| MCP and skills | `4382:19640`   | `4383:21355`   | Settings › Extensions › Personal (`1599:72203`) |
| Privacy        | `4383:20458`   | `4383:21374`   | Settings › Permissions (`1420:50521`)           |

## Archived case clips

`clips/<lang>/<id>.mp4` and `clips/<lang>/<id>.jpg` are the former showcase’s clips and posters, in `en`
and `zh`. They are a reviewed snapshot of renders from the films repository
([atd-films](https://github.com/JUNERDD/atd-films), source commit `ccd1f85` from
[PR #7](https://github.com/JUNERDD/atd-films/pull/7)), made with the same Remotion stack and
product kit as the tour films; ordinary website work does not render them. Each clip is rendered
in a single browser tab: frames shared among parallel tabs drew glass and scaled layers half a
pixel apart, which the loop showed as flicker (the selection toolbar's label, the Mini Panel).
`src/films/website-cases-plan.ts` there lists each case's span of a film (or the settings film,
`src/films/case-settings/`), the hold on its last frame, a camera of its own where the film's shot
does not suit the website's frame, and the poster's moment; the tour films take their language
from the render's `lang` input.

Each clip holds one framing for the whole case: it starts once the film's camera has landed, ends
before the film moves on, and keeps every window it shows whole, so no frame cuts through an
interface or whips between shots. The panel clips frame the notes window and the panel together;
the main panel's opens wider, so the ⌘⇧Space keys stand over the wallpaper. The Mini Panel clip
stays on the screen's edge. The result rests on screen before the clip fades out.

| Clip                | Source                                                                  |
| ------------------- | ----------------------------------------------------------------------- |
| `selection-toolbar` | Selection tour, Messages: Translate's options, Japanese                 |
| `write-back`        | Selection tour, Compose: nothing selected, the compose card, the caret  |
| `screenshot`        | Mini Panel tour: the selected region and its four annotations           |
| `main-panel`        | Main panel tour: ⌘⇧Space, files dropped in, an @ mention, the request   |
| `chat`              | Main panel tour: the run, its todos and subagents, an approval          |
| `mini-panel`        | Mini Panel tour: the lit pill, Active tasks, Allow once, both completed |
| `computer-use`      | Main panel tour: Atd's live pointer works the notes app and checks it   |
| `apps`              | Main panel tour: Create app, the build and its card, My apps            |
| `automations`       | Main panel tour: a next step becomes an automation                      |
| `settings`          | Settings case film: consent, Sign in to ChatGPT, the plan-in-use dialog |

Each clip is silent H.264 at 1280 × 720, 60 fps, `faststart`, fading up from black and back down so
it loops through black; each poster is a JPEG still of the result. The fade covers the finished
picture, leaving glass backdrops and each window’s motion stable. Both loop endpoints are ink.
Glass dialogs and islands fade on their own surfaces; the settings close button uses a translucent wash. To update them, render in the
films repository and copy its `out/website-cases/<lang>/` into `clips/<lang>/`, then review every
clip in both languages on the page:

```sh
node scripts/render-website-cases.ts            # both languages, every case
node scripts/render-website-cases.ts en --only=settings
```

## Earlier Figma scenes

The showcase no longer loads these: the flat exports below and the scene layers that animated them
are kept as source material.

All ten PNGs are **1440 × 900**, use the same canonical Desktop instance and preserve the entire
scene. Frames are in “W · Website · Interface scenes · shared desktop” (`2462:142863`).

| File                       | Export frame  | Application design source                                                              |
| -------------------------- | ------------- | -------------------------------------------------------------------------------------- |
| `ui/selection-toolbar.png` | `2462:142864` | Selection and toolbar `1798:97448`, options menu `2711:186043`                         |
| `ui/write-back.png`        | `2823:164824` | Command island `Phase=Writing` in `2714:186710`                                        |
| `ui/mini-panel.png`        | `2462:142972` | Mini Panel Activity `3285:241539`, task popover `3288:66740` and pointer `2294:134080` |
| `ui/screenshot.png`        | `2462:143105` | Annotated capture `1699:74894`                                                         |
| `ui/main-panel.png`        | `2462:143430` | New-task panel `1:400`                                                                 |
| `ui/chat.png`              | `2462:143565` | Conversation `1637:159329`                                                             |
| `ui/settings.png`          | `2462:143808` | OpenAI connection editor in Settings `3385:199906`                                     |
| `ui/apps.png`              | `2462:144114` | My apps `1866:88787` and Notes `2237:132814`                                           |
| `ui/automations.png`       | `2476:144190` | Automations overview with memory consolidation `2419:156499`                           |
| `ui/computer-use.png`      | `3536:208758` | Live pointer `2927:181650` filling a form, Mini Panel rail `3285:241539`               |

The repository README shows crops of these scenes, exported at 2× from the same frames, as JPEGs in
[`.github/readme/`](../../../../.github/readme/); they leave the scene files here untouched. Images
the README pairs in a table share one crop size (selection toolbar and write-back 1392 × 1044,
conversation and Mini Panel 1072 × 1428, the Mini Panel's taking the conversation's box at the
screen's right edge). The README uses explicit 50% columns and full-width images so differing
caption lengths cannot give the paired images different display heights. The full-width crops
share a 1.6:1 ratio. On
2026-11-04 the main panel and conversation scenes took the current panel: the 52 pt unified title
bar with the native traffic lights, and the new task's quick commands with All commands, Create app
and My apps (from `AP1.01`, `1866:106317`). Their flat exports here were refreshed; their layer
sheets below predate it.

On 2026-11-06 the README main-panel preview adopted the translucent keycap styling from
`App / Kbd · Rhea` (`3739:74611`). The write-back preview now shows the connected review card
(`3578:71891`, scene instance `3796:215483`): the original draft remains selected in its source
app while the polished answer waits for review, adjustment, insertion or replacement. Its labels
match the native English UI. The archived PNG and animation layers retain their earlier Writing
state; they are not the current README preview.

On 2026-12-05, for 0.13, the main panel scene and the showcase's Main panel case took the new
task's home screen from the 0.13 release-blog artwork (`5032:446507`): three active tasks, one
waiting for an answer with Review, command pills above the composer, and My apps as an icon
button in the panel header. The Apps scene and the showcase's Apps case moved Create app into the
top bar of My apps beside the app count, dropped the search field and the footer, and gained the
native traffic lights, with My apps as the selected header button. Only the README crops and the
showcase exports were refreshed; `ui/main-panel.png` and `ui/apps.png` here predate it.

For these README exports, export the complete scene at 2× before cropping, preserving the desktop
wallpaper and glass backdrop, then encode JPEG at quality 90 with 4:4:4 chroma, progressive. Crop
coordinates below are in the 1440 × 900 scene; double them for the exported pixels. The matching
Figma slices record the same bounds.

| README image     | Scene         | Slice         | Crop x, y, width, height | Output pixels |
| ---------------- | ------------- | ------------- | ------------------------ | ------------- |
| `main-panel.jpg` | `2462:143430` | `3796:215560` | 298, 108, 1142, 714      | 2284 × 1428   |
| `write-back.jpg` | `2823:164824` | `3796:215561` | 372, 300, 696, 522       | 1392 × 1044   |
| `apps.jpg`       | `2462:144114` | `5049:393545` | 88, 32, 1264, 790        | 2528 × 1580   |

The 0.10.0 refresh uses the current connected task-activity and provider editor components. The
Mini Panel shows two running tasks and a synthetic approval request to write `release-notes.md`;
the pointer reaches the activity entry before its popover opens. Settings shows the ChatGPT plan
connection path, with API as the alternate tab and consent still off. Its English labels match
the product translations, and sign-in stays disabled until consent is given.

The selection scene's toolbar is the `Content=With options` variant: Fix grammar is a split button
whose chevron has opened its answer destinations (`App / Toolbar options menu`, cloned from the
review frame, 4 pt below the capsule), with Replace the selected text as the saved choice. The
archived write-back PNG and animation layers reuse the same source page with a context line and a rough draft line that is
selected; the answer (`Written answer`, a frame in the page color over the draft) has replaced it,
and the island at the bottom center, its bottom edge at y = 804 like the island review frames,
is writing: its ambient glow, spinner and Writing… label. Its sheet cuts those three into layers
of their own for the archived choreography. The composer in the main panel and conversation shows
Auto approval, the default for new installations.
The common desktop comes from `2294:133952`, with its wallpaper, menu bar and Dock. The exported
scenes reuse connected application components. The screenshot scene preserves the capture selection,
annotations, controls and dimming while its duplicate desktop layers are hidden to reveal the shared
background. Earlier My apps exports show a search field with one icon inside the input; the 0.13
My apps view has none.
User-message bubbles and Notes rows use the existing `glass/control-wash`
variable so their fills retain the window's backdrop. The Notes settings icon binds to the local
dark-theme `foreground` variable rather than the imported library's appearance.
The computer-use scene shows Atd filling in a synthetic expense form in its own browser profile:
the amount is typed, and the live pointer (`Filling in`, with the field's outline and no step
badge) types the description while the Mini Panel rail stays at the right edge.
The automation scene keeps the overview's connected components and routine task examples; failure
examples remain in the original review frame. Its selected navigation and unread badge reuse the
glass fills already shown in the other website scenes.
The shared glass switch pill binds its fill and edge to translucent color variables, preserving
72% fill and 10% edge opacity in nested instances, including “Pause all automations”.

## Scene layers

Before the clips, the showcase stacked each scene's layers over one shared desktop
(`layers/desktop.webp`) and animated them. The layers come from
“W · Website · Interface scene layers (matte exports)” (`2552:144525`), on the same page as the
scenes. [`scripts/case-layers.json`](../../scripts/case-layers.json) lists, per scene, its layers
bottom to top, their source nodes and their sheets. Each sheet row is a clone of the scene twice:
composited through that layer (later layers at zero opacity, so auto layout never reflows), and
the layer alone on a transparent canvas (ancestors keep their geometry and clipping but not their
paint; strokes keep their weight). The sheets export as PNG at 2x. A sheet of up to four rows sits
on a 1640 × 1100 grid (composite at x 0, alone at x 1640), which is what `matte-layers.py` reads.

Most surfaces are glass and blur the wallpaper behind them, which an export on a transparent
canvas loses. [`scripts/matte-layers.py`](../../scripts/matte-layers.py) recovers each layer from
the composite below it and the composite through it, as the most transparent straight-alpha image
that reproduces the scene and is never more transparent than the layer's own coverage. Layers
without glass are their exact alone export. It writes `layers/<scene>/<n>-<layer>.webp` cropped to
each layer's box, `src/content/case-layers.ts` and `src/sections/cases/case-layers.css`, then
recomposites the decoded files and prints each scene's error against Figma (a mean below 1/255;
the remaining maximum is lossy WebP on the Dock icons).

## Updating the Figma scenes

1. Update the corresponding Figma scene, retaining the common canvas and desktop component. Keep
   small floating tools at their intended screen position and preserve full window bounds.
2. Configure the complete frame for PNG export at 1x with contents only and save it to the matching `ui/` path.
   Keep exact exports in this directory rather than relying on expiring Figma URLs or CSS crops.
3. Rebuild the scene's sheet in the layer section from the updated scene, keeping one row per layer
   as above, and update `scripts/case-layers.json` when layers or sheets change. Export every sheet
   listed there at 2x into one directory, each file named after its node (`2553-145107.png`), then
   run `python3 apps/website/scripts/matte-layers.py <directory>` from the repository root (numpy
   and Pillow with WebP). Configure each sheet for PNG export at 2x with contents only, and let
   the Figma exporter use those settings to preserve transparency and full resolution. Check
   dimensions and alpha before processing. For a legacy export path that flattens onto gray, a
   second export on white and [`scripts/unflatten-sheets.py`](../../scripts/unflatten-sheets.py)
   can recover transparency. A new or renamed layer also needs its entrance in
   `src/sections/cases/scenes.css`.
4. Recompose all ten layer stacks over the shared desktop and compare their resting appearance
   with the corresponding flat exports. Check image dimensions, alpha coverage, layer order and
   positions. The archived choreography in `src/sections/cases/scenes.css` uses `data-play` to
   start a scene and leaves its layers at rest under reduced motion; the current homepage does
   not import it.
5. Run the website lint, type check and production build. Verify and upload changed media using
   the asset workflow in the [website README](../../README.md), including archived assets listed
   by the build manifest.

These exports and layers are reference material. Updating them does not change the current
showcase's video clips; update those through the films repository as described above.

## Archived recordings and Summon assets

The previous case films, posters and Summon captures are retained as archived assets. The homepage
no longer loads them. Their provenance and capture guidance are preserved here.

### Archived set

| File stem               | Length     | What the real app shows                                                                     |
| ----------------------- | ---------- | ------------------------------------------------------------------------------------------- |
| `files-and-permissions` | 15 seconds | Reads three project files, requests write approval, and creates `release-readiness.md`.     |
| `reusable-commands`     | 15 seconds | A saved command accepts audience and format parameters and produces a customer email.       |
| `memory-in-action`      | 16 seconds | Saves a writing preference, inspects the memory, and reads it in a new task.                |
| `automation-to-result`  | 15 seconds | Sets a weekday check, carries over the previous result, and reports changed project status. |

These are **continuous recordings of the real native application**, edited into short workflows,
using **Muse Spark 1.3 Contributor** (`muse-spark-1.3-contributor`) with **xhigh** reasoning. Menus,
parameter changes, scrolling, tool execution and AI responses come from recorded application frames.
Idle time is cut or accelerated, so the films are not a model-speed benchmark. They are not assembled
from screenshots. All input is from the fictional Aster project. The automation was tested with
**Run now**; the film does not claim the scheduled timer fired. Its history includes an unchanged
check that stayed quiet and a subsequent check that detected an updated release status.

### Capture and composition

- Use an isolated app data directory and synthetic, publishable inputs. Keep credentials, personal
  history, notifications and private paths out of the frame.
- Default panel: 560 × 720 pt. Feature captures: 1040 × 760 pt. Settings: 1000 × 720 pt.
- Capture the entire native window, including its header and composer, without its external shadow.
  Keep recording indicators intact. Record the app together with its background so the native glass
  includes the real desktop composition; never flatten the window against black or reconstruct UI.
- Keep each story to 15–16 seconds: context, key operation, then the useful result. Hold the result
  for 4–5 seconds. Shorten idle waiting and typing.
- Use the approved background behind the actual app during capture. Add a gentle 2.5% camera
  move and direct cuts between recorded operations. Every
  frame keeps the whole window visible; no heavy extra shadow.
- Source captures are 1×. A 1920 × 1200 export does not create Retina detail. Verify the actual page
  size and full-screen view; use 2× sources for future recaptures when available.

The captures, generation evidence and deterministic `live/render-live.mjs` compositor are in the gitignored
`tmp/uiux-features-20261007/`. Only the final MP4s and posters belong in this public directory.

The former Summon section used matching native 560 × 720 captures in English and Chinese, including
a real unsent draft, from `public/summon/`. The full header and footer remain visible in these archived
assets. Its show/hide demonstration did not run an agent in the browser.

### Background credit and license

All four archived films and the former Summon stage use **“a black and white photo of wavy lines” by Pawel Czerwinski**:

- [Original photograph on Unsplash](https://unsplash.com/photos/a-black-and-white-photo-of-wavy-lines-oIT3X1oPtFA)
- [Unsplash License](https://unsplash.com/license), checked 2026-10-07. Free commercial use and
  modification are permitted; this is not CC0. Attribution is appreciated but not required.

The photo was cropped to frame the native window. The composed films and resized Summon background
remain in the archive; the homepage does not load them.

### Recording export

| Property    | Value                                               |
| ----------- | --------------------------------------------------- |
| Canvas      | 1920 × 1200 (16:10)                                 |
| Video       | H.264 High, yuv420p, 30 fps, no audio               |
| Encoding    | `libx264 -preset fast -crf 19 -movflags +faststart` |
| Size target | Under 15 MB per video; under 200 KB per poster      |

Export the poster from the final movie so it matches the first frame:

```sh
ffmpeg -i public/cases/<id>.mp4 -frames:v 1 -q:v 3 public/cases/<id>.jpg
ffprobe -v error -show_entries format=duration -of csv=p=0 public/cases/<id>.mp4
```

These recordings are retained as source material and are not referenced by the current showcase.
Before using a recording again, verify playback, its poster, mobile layout and reduced motion.
Never publish raw recordings, provider configuration, credentials or the isolated app data directory.
