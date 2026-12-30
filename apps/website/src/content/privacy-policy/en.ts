import { site } from '../site.ts';
import { code, link, strong, type PrivacyPolicyCopy } from './types.ts';

export const privacyPolicyEn: PrivacyPolicyCopy = {
  headTitle: 'Privacy Policy — Atd',
  headDescription:
    'How Atd handles data on macOS and atd.best: local-first storage, no Atd account or prompt proxy, strict opt-in desktop telemetry off by default, and first-party IP stripping.',
  eyebrow: 'Privacy Policy',
  title: 'Privacy policy',
  lede: 'Atd stores your work on your Mac. Model requests go directly to the providers you choose. Desktop telemetry is off by default. If you opt in, Atd shares daily counts with a separate random code for each summary to prevent double counting. Summaries exclude prompts, files, memories and credentials.',
  updatedLabel: 'Last updated December 30, 2026',
  sections: [
    {
      id: 'local-first',
      title: 'Local-first architecture',
      paragraphs: [
        [
          'Atd runs its agent service directly on your Mac. Tasks, prompts, agent responses, files, memories, settings, and conversation history stay on disk in ',
          code('~/Library/Application Support/AgentService'),
          ', and personal skills and subagents live in ',
          code('~/.atd'),
          '. Model provider API keys, OAuth tokens, and MCP server credentials are stored in the macOS Keychain.',
        ],
        [
          'Atd operates no user account cloud and no prompt proxy. Model requests travel directly from your Mac to the AI providers or local runtimes you configure in Settings › Models. When you use features that need the network, Atd connects only to the destinations those features require:',
        ],
      ],
      points: [
        [
          strong('Your configured model providers'),
          ' — receives your prompts, conversation context, attachments, and tool results directly from your Mac.',
        ],
        [
          strong('Tools, websites, and MCP servers'),
          ' — only the destinations allowed by your configuration and the task’s approval level; built-in web searches go to DuckDuckGo.',
        ],
        [
          strong('Updates, add-ons, and marketplace plugins'),
          ' — Atd checks ',
          code('downloads.atd.best'),
          ' (with GitHub as a fallback) for app updates and optional add-ons, and downloads curated marketplace bundles from ',
          code('atd.best'),
          ' verified against their SHA-512 integrity hashes.',
        ],
      ],
    },
    {
      id: 'opt-in-telemetry',
      title: 'Optional desktop telemetry',
      paragraphs: [
        [
          'All four categories start off. Choose any of them on the last welcome screen or in ',
          strong('Settings › Privacy'),
          '. When you upgrade to telemetry format 3, Atd turns all categories off, even if you had already enabled them in format 2. It clears the old local queue and any earlier telemetry token. Choose again to start sharing. Atd counts only activity after you opt in and skips all earlier steps in the welcome guide.',
        ],
        [
          'Your Mac groups observations by metric and UTC day. It counts up to 64 observations per metric per day. Once the day ends, Atd sends one metric at a time in random order, at staggered intervals. Each request contains the format version, category, metric name, counts by predefined group and a random report code. The activity date, action times and consent times stay on your Mac.',
        ],
        [
          'Your Mac generates a separate random UUID v4 for each summary. This field, ',
          code('reportId'),
          ', lets the server recognize retries of the same summary. Atd never reuses the code for another summary or derives it from your content, identity or device.',
        ],
      ],
      subsections: [
        {
          id: 'usage-metrics',
          title: 'Basic usage',
          paragraphs: [
            [
              'Launch and shutdown counts, finishing the welcome guide, quick panel entry points, tasks accepted and their outcomes, settings navigation, update actions and download results help us improve everyday flows. Processor family and macOS version range are counted separately.',
            ],
            [
              'Your Mac flags the first panel open, task and successful task after you opt in. On days with a panel open or an accepted task, including unattended tasks, it counts one active day in a range since opt-in. These totals show trends without tracking individual users over time.',
            ],
          ],
        },
        {
          id: 'performance',
          title: 'Performance and resources',
          paragraphs: [
            [
              'Time ranges for task preparation, queues and model responses, connection checks, sign-in, retries, context compression and broad failure categories help us find delays. The first output can include a tool call or reasoning. Time to first text ends when the service receives nonblank answer text, before drawing it on screen. The service samples only its own CPU and memory ranges every 15 minutes.',
            ],
          ],
        },
        {
          id: 'advanced',
          title: 'Advanced feature usage',
          paragraphs: [
            [
              'Counts by feature or outcome cover task entry points, commands, automations, agents and tools, confirmations, computer and browser actions, screenshots, recordings, text recognition and selection, file search, memory, plugins, MCP, apps, generated views and actions on answers. These help us see which features work reliably.',
            ],
            [
              'Timing for tools, confirmations, input, capability calls, computer control, file search, screenshot freezing and text recognition requires both this category and Performance and resources. Turning either off clears these measurements.',
            ],
          ],
        },
        {
          id: 'crash-summaries',
          title: 'Crash and error summaries',
          paragraphs: [
            [
              'To diagnose stability, Atd counts app and computer driver crashes, interface recovery attempts and repeated crashes, and broad service and renderer errors. Only with this option active does telemetry check recent macOS ',
              code('.ips'),
              ' reports for crashes during your current consent period. Your Mac checks for duplicate crash reports locally. No crash report, stack frame, offset, diagnostic identifier or error text is sent.',
            ],
          ],
        },
        {
          id: 'telemetry-controls',
          title: 'Review and withdraw',
          paragraphs: [
            [
              'Open ',
              strong('Settings › Privacy › Preview collected data'),
              ' to check the metrics and fields before opting in, or inspect pending local summaries. The JSON preview hides the random report code. A sample does not imply delivery. Atd removes each summary and its code after acceptance. Pending summaries expire after seven days and are removed at the next cleanup, even when offline. The consent start and first-use flags are kept locally while needed for those choices.',
            ],
            [
              'Turning off a category stops collection, cancels its in-flight uploads and clears its local summaries, queue and tracking state. This cannot recall data already received by the gateway. If you opt in again, measurement starts fresh.',
            ],
          ],
        },
      ],
    },
    {
      id: 'never-collected',
      title: 'What telemetry excludes',
      paragraphs: [
        [
          'Even with all four options on, telemetry excludes screenshots and recordings, text selections, content hashes, persistent device IDs, application and model names, raw errors and tool arguments. It also excludes the following data.',
        ],
      ],
      points: [
        ['Prompts, conversation history, attachments, memories, or agent outputs.'],
        ['File paths, macOS usernames, filenames, workspace directories, or repository names.'],
        ['Terminal commands, environment variables, or shell output.'],
        ['Plugin or MCP server names, settings or configurations.'],
        [
          'Visited URLs, domains, page titles, or page content from ',
          strong('Atd for Chrome'),
          ' — the Chrome extension makes zero external network requests of its own and communicates only with the local Atd service.',
        ],
        ['API keys, OAuth tokens, Keychain items, or custom model provider base URLs.'],
      ],
    },
    {
      id: 'edge-ip-stripping',
      title: 'Where summaries go',
      paragraphs: [
        [
          'The default destination is Atd’s HTTPS gateway at ',
          code('telemetry.atd.best'),
          '. The Cloudflare Worker checks each request against the metric catalog and uses the connecting IP transiently for rate limiting. It does not save IP addresses or location in analytics or forward summaries to other analytics providers.',
        ],
        [
          'For format 3, Atd stores each report code and its expiry date in a separate table in Cloudflare Durable Objects. The code helps identify retries for up to eight days from first receipt. Retries do not extend this period. Scheduled cleanup removes expired codes.',
        ],
        [
          'Cloudflare D1 stores only daily totals by UTC day of receipt. These include counts by metric and group, plus totals for accepted, repeated and older submissions. D1 receives no report codes. Daily cleanup keeps 180 UTC days of totals. These periods cover active data and cleanup. Infrastructure backups have separate lifecycles.',
        ],
        [
          'Only older formats still use Cloudflare Analytics Engine. With earlier consent, format 1 clients may send event times, version, language, a rotating token and crash diagnostics. Format 2 clients send daily summaries without a report code. The gateway writes only coarse categories and counts to Analytics Engine, which records receipt time. It also counts format 2 submissions by day. Upgrading does not change previously delivered records.',
        ],
      ],
    },
    {
      id: 'environment-veto',
      title: 'Environment variable veto and development builds',
      paragraphs: [
        [
          'For air-gapped environments, managed machines, or personal preference, setting any of the following environment variables unconditionally disables all telemetry transmission regardless of UI toggle state:',
        ],
      ],
      points: [
        [code('DO_NOT_TRACK=1')],
        [code('ATD_TELEMETRY_DISABLED=1')],
        [code('PI_OFFLINE=1')],
      ],
      subsections: [
        {
          id: 'dev-builds',
          title: 'Development builds',
          paragraphs: [
            [
              'Development and unpackaged builds unconditionally disable network telemetry export so building or testing Atd from source never transmits telemetry over the network. Setting ',
              code('ATD_TELEMETRY_DEBUG=1'),
              ' allows local samples for categories you explicitly enable. It never enables transmission.',
            ],
          ],
        },
      ],
    },
    {
      id: 'website',
      title: 'Marketing website (atd.best)',
      paragraphs: [
        [
          'The marketing website at ',
          code('atd.best'),
          ' uses cookie-free Cloudflare Web Analytics to measure aggregate page views and performance. It sets no cookies, performs no cross-site tracking, and builds no personal visitor profiles.',
        ],
        [
          'The website stores ',
          code('atd-lang'),
          ' in your browser’s ',
          code('localStorage'),
          ' only when you explicitly switch the site language (and ',
          code('atd-theme'),
          ' if you explicitly override the color theme in the footer). No third-party ad networks or tracking pixels are loaded.',
        ],
      ],
    },
    {
      id: 'open-source-and-contact',
      title: 'Open-source verification and contact',
      paragraphs: [
        [
          'Atd is open source under the MIT License at ',
          link(site.repoUrl, 'github.com/JUNERDD/Atd'),
          '. Anyone can inspect every telemetry schema, local aggregation logic, macOS crash parser, and Cloudflare edge Worker line by line, as well as the ',
          link('/features/privacy', 'Privacy and control'),
          ' overview.',
        ],
        [
          'If you have questions about this policy, spot a privacy issue, or want to report a security concern, open an issue or reach the maintainer through ',
          link(site.issuesUrl, 'GitHub Issues'),
          '.',
        ],
      ],
    },
  ],
  keywords: [
    'Atd privacy policy',
    'local-first AI agent privacy',
    'opt-in desktop telemetry',
    'IP-stripped telemetry',
    'DO_NOT_TRACK macOS app',
    'open-source AI agent privacy',
  ],
};
