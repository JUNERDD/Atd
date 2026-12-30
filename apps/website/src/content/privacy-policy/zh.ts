import { site } from '../site.ts';
import { code, link, strong, type PrivacyPolicyCopy } from './types.ts';

export const privacyPolicyZh: PrivacyPolicyCopy = {
  headTitle: '隐私政策 — Atd',
  headDescription:
    '了解 Atd 在 macOS 与 atd.best 上如何处理数据：本地优先架构、无 Atd 账号或提示词代理、严格默认关闭的可选遥测，以及边缘节点剥离 IP。',
  eyebrow: '隐私政策',
  title: '隐私政策',
  lede: 'Atd 采用本地优先架构。你的提示词、文件、记忆与凭据始终留在你的 Mac 上；桌面端遥测严格采用主动选择加入机制，且默认完全关闭。',
  updatedLabel: '最后更新：2026 年 12 月 30 日',
  sections: [
    {
      id: 'local-first',
      title: '本地优先架构',
      paragraphs: [
        [
          'Atd 在你的 Mac 本机直接运行智能体服务。任务记录、提示词、智能体回复、文件、记忆、设置与对话历史保存在本机的 ',
          code('~/Library/Application Support/AgentService'),
          ' 目录，个人技能和子代理保存在 ',
          code('~/.atd'),
          '。模型提供商的 API 密钥、OAuth 令牌和 MCP 服务器凭据存储在 macOS 钥匙串中。',
        ],
        [
          'Atd 不运营用户账号云端服务，也不中转任何提示词。模型请求会从你的 Mac 直接发往你在“设置 › 模型”中配置的 AI 提供商或本地运行时。当你使用需要联网的功能时，Atd 只会连接对应功能所需的目标：',
        ],
      ],
      points: [
        [
          strong('你配置的模型提供商'),
          ' — 由你的 Mac 直接发送提示词、对话上下文、附件与工具结果。',
        ],
        [
          strong('工具、网站与 MCP 服务器'),
          ' — 仅访问你的配置和任务权限级别所允许的目标；内置网页搜索查询发往 DuckDuckGo。',
        ],
        [
          strong('更新、扩展组件与插件市场'),
          ' — Atd 通过 ',
          code('downloads.atd.best'),
          '（不可达时回退至 GitHub）检查应用更新并下载可选扩展组件；从插件市场安装插件时会从 ',
          code('atd.best'),
          ' 下载并校验 SHA-512 完整性哈希。',
        ],
      ],
    },
    {
      id: 'opt-in-telemetry',
      title: '严格可选的桌面端遥测（默认关闭）',
      paragraphs: [
        [
          '默认情况下，Atd 发送',
          strong('零使用数据、零崩溃报告'),
          '。桌面端遥测由两个相互独立的开关控制：无论全新安装还是从旧版本升级，两项开关均',
          strong('默认关闭'),
          '（',
          code('false'),
          '）。',
        ],
      ],
      subsections: [
        {
          id: 'usage-metrics',
          title: '匿名使用指标（telemetryUsageEnabled）',
          paragraphs: [
            [
              '默认为 ',
              code('false'),
              '。仅当你在欢迎引导或“设置 › 通用”中明确开启后，Atd 才会发送粗粒度的功能计数，用于了解各核心功能的使用情况与稳定性：',
            ],
          ],
          points: [
            [
              strong('仅限白名单事件'),
              ' — ',
              code('app.session_started'),
              '、',
              code('shell.started'),
              '、',
              code('onboarding.completed'),
              '、',
              code('panel.opened'),
              '、',
              code('task.finished'),
              '（仅含触发来源、结束状态、粗粒度错误类别与耗时分桶），以及 ',
              code('plugin.installed'),
              '（仅携带两值 ',
              code('source'),
              ' 来源分类：',
              code('catalog'),
              ' 或 ',
              code('custom'),
              '，绝不包含插件 ID、名称或 URL）。',
            ],
            [
              strong('基础信封字段'),
              ' — ',
              code('appVersion'),
              '、',
              code('buildVersion'),
              '、',
              code('osVersion'),
              '、',
              code('arch'),
              '（',
              code('arm64'),
              ' / ',
              code('x64'),
              '）、界面 ',
              code('language'),
              '，以及一枚临时随机生成的 ',
              code('dailyToken'),
              '。',
            ],
            [
              strong('24 小时轮换的临时令牌'),
              ' — ',
              code('dailyToken'),
              ' 存储在本地 ',
              code('telemetry.json'),
              ' 中，每 24 小时自动轮换以防止跨天关联，关闭',
              strong('匿名使用指标'),
              '开关后立即删除。',
            ],
          ],
        },
        {
          id: 'crash-summaries',
          title: '匿名崩溃与错误摘要（telemetryCrashEnabled）',
          paragraphs: [
            [
              '默认为 ',
              code('false'),
              '。仅当你明确开启后，Atd 才会发送经脱敏处理的稳定性摘要，用于排查原生崩溃与运行时异常：',
            ],
          ],
          points: [
            [
              strong('脱敏原生崩溃摘要'),
              ' — 仅针对 ',
              code('Atd'),
              ' 与 ',
              code('atd-computer-driver'),
              ' 进程的 macOS ',
              code('.ips'),
              ' 崩溃日志提取：进程名、异常与信号码、',
              code('appVersion'),
              '、',
              code('buildVersion'),
              '、',
              code('arch'),
              '，以及白名单内第一方 Mach-O 镜像的栈帧偏移与镜像 UUID。开关关闭时，Atd 甚至不会扫描 ',
              code('~/Library/Logs/DiagnosticReports'),
              '。',
            ],
            [
              strong('粗粒度错误类别枚举'),
              ' — 仅发送渲染层、本地服务与原生壳层的固定错误类别枚举（',
              code('error.captured'),
              '、',
              code('shell.webcontent_recovered'),
              '），不含堆栈文本、报错详情或任何用户数据。',
            ],
          ],
        },
        {
          id: 'telemetry-controls',
          title: '立即退出与本地透明预览',
          paragraphs: [
            [
              '随时关闭任一开关都会立即生效：Atd 会立即中止该类别进行中的遥测请求并清空该类别的本地待发送样本；关闭',
              strong('匿名使用指标'),
              '开关时，还会立即删除 ',
              code('telemetry.json'),
              '。',
            ],
            [
              '你可以随时在',
              strong('设置 › 通用 › 隐私与遥测'),
              '中点击',
              strong('查看采集数据样本'),
              '查看允许采集的字段清单及近期本地 JSON 样本，或在开发构建中设置 ',
              code('ATD_TELEMETRY_DEBUG=1'),
              ' 仅在本地磁盘记录样本以供审计（不发起网络传输）。',
            ],
          ],
        },
      ],
    },
    {
      id: 'never-collected',
      title: 'Atd 绝不收集的内容',
      paragraphs: [
        [
          '即便同时开启两项可选开关，Atd 的封闭 Schema 校验与本地脱敏机制也会严格拦截任何个人、工作区或会话内容。Atd 绝不收集：',
        ],
      ],
      points: [
        ['提示词、对话历史、附件、记忆或智能体输出内容。'],
        ['文件路径、macOS 用户名、文件名、工作区目录或代码仓库名称。'],
        ['终端命令、环境变量或命令输出。'],
        ['自定义插件名称、插件配置，或 MCP 服务器工具参数。'],
        [
          strong('Atd for Chrome'),
          ' 中的访问 URL、域名、网页标题或页面内容——该 Chrome 扩展本身不发起任何外部网络请求，仅与本机 Atd 服务通信。',
        ],
        ['API 密钥、OAuth 令牌、钥匙串条目或自定义模型服务商 Base URL。'],
      ],
    },
    {
      id: 'edge-ip-stripping',
      title: '第一方边缘网关与 IP 剥离',
      paragraphs: [
        [
          '你主动开启后发送的遥测批次会通过 HTTPS 直连 Atd 的第一方 Cloudflare Worker 边缘网关 ',
          code('telemetry.atd.best'),
          '，桌面端不集成任何第三方统计 SDK 或数据代理。',
        ],
        [
          '边缘网关会按严格封闭的 Schema 校验每个批次并拒绝未知字段。原始客户端 IP 地址仅在 Worker 隔离实例内存中短暂用于加盐限流，在写入存储前会被彻底剥离（仅保留两位 ISO 国家/地区代码），绝不记录到日志或持久化存储。',
        ],
      ],
    },
    {
      id: 'environment-veto',
      title: '环境变量硬开关与开发构建',
      paragraphs: [
        [
          '无论界面开关处于何种状态，只要在运行环境中设置了以下任意环境变量，Atd 都会无条件禁止一切遥测发送：',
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
          title: '开发构建与未打包构建',
          paragraphs: [
            [
              '开发构建与未打包构建会无条件禁用遥测网络上报，从源码构建或测试 Atd 时绝不会向外发送任何遥测数据。设置 ',
              code('ATD_TELEMETRY_DEBUG=1'),
              ' 仅会在本地磁盘记录样本供查看审计，同样不会发起任何网络传输。',
            ],
          ],
        },
      ],
    },
    {
      id: 'website',
      title: '官方网站（atd.best）',
      paragraphs: [
        [
          '官方网站 ',
          code('atd.best'),
          ' 仅使用无 Cookie 的 Cloudflare Web Analytics 统计聚合页面访问与性能指标——不写入 Cookie，不进行跨站追踪，也不建立个人访客画像。',
        ],
        [
          '网站仅在你主动切换站点语言时在浏览器 ',
          code('localStorage'),
          ' 中写入 ',
          code('atd-lang'),
          '（以及在你于页脚主动切换外观主题时写入 ',
          code('atd-theme'),
          '）。网站不加载任何第三方广告或追踪像素。',
        ],
      ],
    },
    {
      id: 'open-source-and-contact',
      title: '开源可验证与联系方式',
      paragraphs: [
        [
          'Atd 以 MIT 许可证在 ',
          link(site.repoUrl, 'github.com/JUNERDD/Atd'),
          ' 完全开源。任何人都可以逐行审计遥测 Schema、本地脱敏器、macOS 崩溃日志解析器与 Cloudflare 边缘 Worker 源码，也可以阅读',
          link('/zh/features/privacy', '隐私与控制'),
          '功能介绍。',
        ],
        [
          '如果你对本隐私政策有任何疑问，或希望反馈隐私与安全问题，请通过 ',
          link(site.issuesUrl, 'GitHub Issues'),
          ' 联系维护者。',
        ],
      ],
    },
  ],
  keywords: [
    'Atd 隐私政策',
    '本地优先 AI 智能体隐私',
    '默认关闭可选遥测',
    '边缘剥离 IP 遥测',
    'DO_NOT_TRACK macOS 应用',
    '开源 AI 智能体隐私',
  ],
};
