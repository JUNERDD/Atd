import { site } from '../site.ts';
import { code, link, strong, type PrivacyPolicyCopy } from './types.ts';

export const privacyPolicyEn: PrivacyPolicyCopy = {
  headTitle: 'Privacy Policy — Atd',
  headDescription:
    'How Atd handles data on macOS and atd.best: local-first storage, no Atd account or prompt proxy, strict opt-in desktop telemetry off by default, and first-party IP stripping.',
  eyebrow: 'Privacy Policy',
  title: 'Privacy policy',
  lede: 'Atd is local-first by architecture. Your prompts, files, memories, and credentials stay on your Mac, and desktop telemetry is strictly opt-in and off by default.',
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
      title: 'Opt-in desktop telemetry (off by default)',
      paragraphs: [
        [
          'By default, Atd sends ',
          strong('zero usage metrics and zero crash reports'),
          '. Desktop telemetry is governed by two independent toggles, both ',
          strong('off by default'),
          ' (',
          code('false'),
          ') on fresh installations and preserved as ',
          strong('off'),
          ' (',
          code('false'),
          ') whenever you upgrade from an earlier version.',
        ],
      ],
      subsections: [
        {
          id: 'usage-metrics',
          title: 'Anonymous Usage Metrics (telemetryUsageEnabled)',
          paragraphs: [
            [
              'Defaults to ',
              code('false'),
              '. Only when you explicitly enable it in Onboarding or Settings › General does Atd send coarse feature counts so we can understand which parts of Atd are used and where reliability needs attention:',
            ],
          ],
          points: [
            [
              strong('Allowed events only'),
              ' — ',
              code('app.session_started'),
              ', ',
              code('shell.started'),
              ', ',
              code('onboarding.completed'),
              ', ',
              code('panel.opened'),
              ', ',
              code('task.finished'),
              ' (carrying only trigger kind, completion status, coarse error category, and duration bucket), and ',
              code('plugin.installed'),
              ' (carrying only a two-value ',
              code('source'),
              ' classification — ',
              code('catalog'),
              ' vs. ',
              code('custom'),
              ' — never plugin IDs, names, or URLs).',
            ],
            [
              strong('Envelope metadata'),
              ' — ',
              code('appVersion'),
              ', ',
              code('buildVersion'),
              ', ',
              code('osVersion'),
              ', ',
              code('arch'),
              ' (',
              code('arm64'),
              ' or ',
              code('x64'),
              '), UI ',
              code('language'),
              ', and an ephemeral random ',
              code('dailyToken'),
              '.',
            ],
            [
              strong('Ephemeral daily token'),
              ' — stored locally in ',
              code('telemetry.json'),
              ', automatically rotated every 24 hours so activity cannot be linked across days, and deleted immediately when you turn ',
              strong('Anonymous Usage Metrics'),
              ' off.',
            ],
          ],
        },
        {
          id: 'crash-summaries',
          title: 'Anonymous Crash & Error Summaries (telemetryCrashEnabled)',
          paragraphs: [
            [
              'Defaults to ',
              code('false'),
              '. Only when you explicitly opt in does Atd send scrubbed stability reports to help fix native crashes and runtime failures:',
            ],
          ],
          points: [
            [
              strong('Scrubbed native crash summaries'),
              ' — extracted from macOS ',
              code('.ips'),
              ' crash logs solely for the ',
              code('Atd'),
              ' and ',
              code('atd-computer-driver'),
              ' processes: process name, exception and signal codes, ',
              code('appVersion'),
              ', ',
              code('buildVersion'),
              ', ',
              code('arch'),
              ', and allowlisted first-party Mach-O frame offsets and image UUIDs. While this toggle is off, ',
              code('~/Library/Logs/DiagnosticReports'),
              ' is never scanned.',
            ],
            [
              strong('Coarse error categories'),
              ' — fixed renderer, agent service, and native shell error category enums (',
              code('error.captured'),
              ' and ',
              code('shell.webcontent_recovered'),
              ') without stack strings, error messages, or user data.',
            ],
          ],
        },
        {
          id: 'telemetry-controls',
          title: 'Immediate opt-out and local inspection',
          paragraphs: [
            [
              'Turning either toggle off takes effect immediately: Atd aborts any in-flight telemetry requests and purges locally queued samples for that category, and turning ',
              strong('Anonymous Usage Metrics'),
              ' off also immediately deletes ',
              code('telemetry.json'),
              '.',
            ],
            [
              'You can inspect the allowlisted fields and recent local JSON payloads before or after opting in under ',
              strong('Settings › General › Privacy & telemetry'),
              ' via ',
              strong('Preview collected data'),
              ', or record local samples on disk in development builds with ',
              code('ATD_TELEMETRY_DEBUG=1'),
              ' (without network transmission).',
            ],
          ],
        },
      ],
    },
    {
      id: 'never-collected',
      title: 'What Atd never collects',
      paragraphs: [
        [
          'Even when both opt-in toggles are turned on, Atd’s closed telemetry schema and local scrubbers forbid collecting any personal, workspace, or session content. Atd never collects:',
        ],
      ],
      points: [
        ['Prompts, conversation history, attachments, memories, or agent outputs.'],
        ['File paths, macOS usernames, filenames, workspace directories, or repository names.'],
        ['Terminal commands, environment variables, or shell output.'],
        ['Custom plugin names, plugin settings or configs, or MCP server tool arguments.'],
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
      title: 'First-party edge IP stripping',
      paragraphs: [
        [
          'Opt-in telemetry batches are sent over HTTPS directly to Atd’s first-party Cloudflare Worker gateway at ',
          code('telemetry.atd.best'),
          ' — no third-party analytics SDKs or data brokers are bundled in the desktop app.',
        ],
        [
          'The edge Worker validates every batch against a strict closed schema and rejects unexpected fields. Raw client IP addresses are used transiently in Worker isolate memory solely for salted rate limiting, stripped before any record is stored (retaining only a 2-letter ISO country code), and never logged or written to persistent storage.',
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
              ' records local samples on disk for inspection only, without network transmission.',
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
          '. Anyone can inspect every telemetry schema, local scrubber, macOS crash parser, and Cloudflare edge Worker line by line, as well as the ',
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
