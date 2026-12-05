import type { FeaturePage } from './types.ts';

export const computerUse = {
  slug: 'computer-use',
  illustration: { case: 'computer-use' },
  updated: '2026-12-05',
  related: ['automations', 'privacy', 'models'],
  posts: ['atd-0-13-0'],
  copy: {
    en: {
      name: 'Computer use',
      summary:
        'Atd works in Mac apps and websites for a task, only where you approve, and stops when you say so.',
      headTitle: 'AI computer use agent for Mac apps and websites — Atd',
      headDescription:
        'Atd is a free, open-source AI agent for macOS that works in your Mac apps and websites, only with access you approve, and stops on request.',
      title: 'AI computer use agent for Mac',
      lede: 'Ask Atd to get something done in a Mac app or on a website, and it works there in the background with a pointer of its own, or in your own Chrome with Atd for Chrome. It acts only in the apps and sites you approve, checks the results of its actions, and stops when you say so.',
      sections: [
        {
          id: 'what-it-does',
          title: 'What computer use does on your Mac',
          paragraphs: [
            'Computer use lets an Atd task operate the interfaces you would otherwise click through yourself: Mac apps and websites you sign in to. You describe the goal in a conversation. Atd reads the app’s controls and the screen, clicks, types, chooses menu items and scrolls, then reports what it did and anything it could not confirm.',
            'It takes the direct route when there is one: if a file tool, a terminal command or an API can do the job, the task prefers it over the interface.',
          ],
          points: [
            'Mac app control is included with Atd; there is nothing extra to install.',
            'Websites need the optional browser engine, which works in your own Chrome through Atd for Chrome or in a separate Chrome profile.',
            'Atd works in the background and never moves your pointer.',
            'Clicks, submissions and other actions with effects are checked against an expected result before the next step.',
            'Stop all ends computer actions in every task and automation at once.',
          ],
        },
        {
          id: 'how-it-works',
          title: 'How Atd operates apps and websites, step by step',
          paragraphs: [
            'You start from an ordinary conversation in the panel. A task requests access to an app or website when it reaches the step that needs it, so a known app needs no setup beforehand.',
          ],
          points: [
            'Ask: describe the task, such as filling in a web form from a document or updating an entry in a Mac app.',
            'Approve: Atd requests each app or website it needs, and the request follows the task’s permission level.',
            'Work: Atd reads the window’s controls, recognized text and a screenshot, then clicks, types, picks menu items or scrolls.',
            'Check: after an action with effects, Atd confirms the expected result appeared before it continues.',
            'Review: the conversation shows each step, and Atd tells you what it could not verify or needs you to do.',
          ],
        },
        {
          id: 'access-and-control',
          title: 'Access you approve, and how to take it back',
          paragraphs: [
            'Atd acts only in apps and websites approved for the task. Under Manual approval you approve each new app or site, and that access lasts for the run. Under Auto approval, a model checks each request against what you asked and still asks you when it looks risky; access approved under Auto approval or Always allow is saved for later tasks.',
            'Settings → Computer use lists saved access, lets you add an app or website yourself, and shows whether the macOS permissions are on. Disconnect revokes a target’s saved access; for a website, the sign-in data in its browser environment is kept. Stop all ends everything Atd is doing on websites and apps, in tasks and automations alike.',
          ],
          points: [
            'A browser environment opens only the sites you allowed for it.',
            'An action whose result Atd can’t confirm is never repeated automatically: further actions in that app or site wait until you look and choose Mark as checked.',
          ],
        },
        {
          id: 'atd-for-chrome',
          title: 'Atd for Chrome: ask about a page, work in your own browser',
          paragraphs: [
            'Atd for Chrome connects Atd to the Chrome you use every day, or another Chromium browser such as Arc. On any page, click Atd in the toolbar or press ⌘ ⇧ K to ask about it: choose whether the page goes with your question, and pick up to five elements on it to show exactly what you mean. A card on the page shows the steps and the answer as it is written; reply there to continue the task, or open the side panel to see every run in this browser.',
            'When a task needs a website, Atd can work there in your own signed-in Chrome. It uses only the tabs it puts in its Atd tab group, never your other tabs, bookmarks, history or cookies, and it asks you before every submission, whatever the permission level. You can take over a tab, hand it back or stop from the page, and Atd never types a password there: on a sign-in page it asks you to sign in yourself.',
          ],
          points: [
            'The extension isn’t in the Chrome Web Store: Atd keeps it in a folder on your Mac and updates it with each release, and the extension reloads itself.',
            'To set it up, turn on Developer mode in chrome://extensions, choose Load unpacked and pick that folder, then choose Connect… in the extension and confirm the same code in Atd. The task panel walks you through it once, and Settings → Computer use → Atd for Chrome keeps the steps and lists your paired profiles.',
            'Asking about a page works as soon as the extension is connected; for Atd to work in your tabs, also install the browser engine from Engines in Settings → Computer use.',
            'A site you allowed in Atd for Chrome opens there without you naming a browser; a new site always asks.',
            'Tasks started from Chrome are listed under Browser extension in Tasks.',
          ],
        },
        {
          id: 'websites-and-apps',
          title: 'Websites in a separate Chrome profile, Mac apps in the background',
          paragraphs: [
            'For websites you’d rather keep out of your everyday Chrome, and for automations, install the optional browser engine from Engines in Settings → Computer use, then choose Add browser environment. Atd opens a separate Chrome profile for it, never your everyday one, so Google Chrome must be installed. Sign in there and list the sites it may use, one per line; Atd won’t open pages outside them.',
            'For Mac apps, choose Add application, or let a task request the app. Atd works in the app’s windows in the background where the app supports it. In a task you start, a step the background can’t do may briefly bring the app forward, send that step’s clicks and keys straight to it without moving your pointer, then switch back to the app you were using. Websites always stay in the background.',
            'By default the task’s model reads the screen. Under Screen understanding you can pick a separate image-capable model for that, and Show live pointer marks where Atd is working in a target you can see.',
          ],
        },
        {
          id: 'limits',
          title: 'What stays with you',
          paragraphs: [
            'Atd can’t hover, drag between windows or apps, act on a locked screen or in secure input such as password fields, and it never opens context menus. When a task needs one of these steps, a sign-in or a permission, Atd asks you to do it and checks the state again afterwards.',
            'Automations can’t request new access. Computer actions in an automation need separate authorization in Settings → Automations and work only on websites in a browser environment; Mac apps and your own Chrome can’t be operated in automations.',
          ],
        },
      ],
      questions: [
        {
          question: 'Does Atd take over my mouse and keyboard?',
          answer:
            'No. Atd works in the background where the app or website supports it, and it never moves your pointer. In a task you start, a step that only works in the foreground can briefly bring a Mac app forward, send that step’s clicks and keys straight to it, and then return you to the app you were using. Websites and automations always stay in the background.',
        },
        {
          question: 'Can Atd use websites I’m signed in to?',
          answer:
            'Yes. With Atd for Chrome, Atd works in your own Chrome, where you are already signed in, but only in the tabs it puts in its Atd tab group, and it asks before every submission. For automations, or sites you’d rather keep apart, a browser environment is a separate Chrome profile that Atd opens: you sign in there once, choose the sites it may use, and the sign-in data stays in that profile on your Mac.',
        },
        {
          question: 'How do I install Atd for Chrome?',
          answer:
            'Atd keeps the extension in a folder on your Mac rather than in the Chrome Web Store. In chrome://extensions, turn on Developer mode, choose Load unpacked and pick that folder, then choose Connect… in the extension and confirm the same code in Atd. Settings → Computer use → Atd for Chrome shows the folder and the steps, and Atd updates the folder with each release. For Atd to work in your tabs, also install the browser engine from Engines in Settings → Computer use.',
        },
        {
          question: 'Which macOS permissions does computer use need?',
          answer:
            'App control, which macOS lists under Accessibility (Device Control and Data Access on newer versions), lets Atd read and operate app controls, and Screen & System Audio Recording lets it take pictures of a target as evidence. Settings → Computer use shows whether each is on and opens System Settings for you; Prepare screen access there lets macOS ask about screen capture before a task instead of during one.',
        },
        {
          question: 'How do I stop Atd while it’s working?',
          answer:
            'Stop the run from its conversation, or choose Stop all in Settings → Computer use to end every computer action across tasks and automations. To take access away for good, disconnect the app or website in the same place.',
        },
        {
          question: 'Can Atd watch my screen while I do something?',
          answer:
            'Yes, in a task you start, when you ask it to follow your screen. You choose up to four windows or displays in the macOS picker. Sharing is read-only, needs an image-capable model, and ends when the task finishes or you stop it from macOS.',
        },
      ],
      keywords: [
        'AI computer use agent for Mac',
        'AI agent that controls Mac apps',
        'AI browser agent',
        'AI Chrome extension for Mac',
        'automate Mac apps with AI',
        'macOS desktop AI agent',
        'open-source computer use',
      ],
    },
    zh: {
      name: '电脑操作',
      summary: 'Atd 在你批准的 Mac 应用和网站里替你完成任务，随时可以叫停。',
      headTitle: 'Mac 电脑操作 AI 智能体 — Atd',
      headDescription:
        '免费开源的 Mac AI 智能体 Atd，经你授权在后台操作 Mac 应用和网站，核实每步结果，随时可全部停止。',
      title: 'Mac 电脑操作 AI 智能体',
      lede: '在对话里告诉 Atd 要在哪个 Mac 应用或网站里做什么，它会在后台用自己的指针替你操作，也可以通过 Atd for Chrome 在你自己的 Chrome 里工作。它只在你批准的应用和网站里工作，会核实操作结果，你说停就停。',
      sections: [
        {
          id: 'what-it-does',
          title: '电脑操作能在 Mac 上做什么',
          paragraphs: [
            '电脑操作让 Atd 的任务替你使用那些原本要亲手点来点去的界面：Mac 应用，以及你需要登录的网站。你在对话里说明目标，Atd 读取应用的控件和屏幕画面，完成点击、输入、选择菜单和滚动，最后告诉你做了什么、哪些结果还没能确认。',
            '能走捷径时它会优先走捷径：如果文件工具、终端命令或 API 能直接完成，任务会优先用它们，而不是绕道界面。',
          ],
          points: [
            '操作 Mac 应用的能力随 Atd 内置，无需另外安装。',
            '操作网站需要安装可选的浏览器引擎，它可以通过 Atd for Chrome 在你自己的 Chrome 中工作，也可以使用独立的 Chrome 配置文件。',
            'Atd 在后台工作，不会移动你的指针。',
            '点击、提交等会产生改动的操作，都会先核对预期结果，再进行下一步。',
            '「全部停止」可一次结束所有任务和自动化中的电脑操作。',
          ],
        },
        {
          id: 'how-it-works',
          title: 'Atd 如何一步步操作应用和网站',
          paragraphs: [
            '一切从主面板里的普通对话开始。任务走到需要某个应用或网站的那一步时才会请求访问权限，所以常用应用无需提前设置。',
          ],
          points: [
            '提出需求：说明要做的事，比如按文档填写网页表单，或在某个 Mac 应用里更新一条记录。',
            '批准访问：Atd 逐个请求所需的应用或网站，请求遵循任务当前的权限级别。',
            '执行操作：Atd 读取窗口的控件、识别出的文字和截图，再点击、输入、选择菜单或滚动。',
            '核实结果：每次会产生改动的操作之后，Atd 先确认预期结果已经出现，再继续。',
            '查看过程：对话里会显示每一步，Atd 也会说明哪些无法核实、哪些需要你来完成。',
          ],
        },
        {
          id: 'access-and-control',
          title: '访问由你批准，也能随时收回',
          paragraphs: [
            'Atd 只能在本次任务获批的应用和网站里操作。「手动批准」模式下，每个新应用或网站都要你批准，授权仅在本次运行有效。「自动批准」模式下，由模型对照你的请求检查每次访问请求，有风险时仍会询问你；在「自动批准」或「始终允许」下批准的访问会保存下来，供后续任务使用。',
            '「设置 → 电脑操作」会列出已保存的访问权限，你也可以在这里自行添加应用或网站，并查看所需的 macOS 权限是否已开启。「断开」会撤销某个目标已保存的访问权限；如果是网站，其浏览器环境里的登录数据会保留。「全部停止」会结束 Atd 在网站和应用上的所有操作，任务和自动化都包括在内。',
          ],
          points: [
            '浏览器环境只会打开你为它允许的网站。',
            'Atd 无法确认结果的操作绝不会被自动重做：在你亲自查看并选择「标记为已核对」之前，该应用或网站里的后续操作会先暂缓。',
          ],
        },
        {
          id: 'atd-for-chrome',
          title: 'Atd for Chrome：就网页提问，在你自己的浏览器里工作',
          paragraphs: [
            'Atd for Chrome 把 Atd 接入你每天使用的 Chrome，或 Arc 等其他 Chromium 浏览器。在任意网页上点按工具栏中的 Atd，或按 ⌘ ⇧ K，就能就这个页面提问：你可以决定是否附上此页面，还能选择页面上最多五个元素，准确指出你说的是哪里。页面上的卡片会显示每一步，回答边生成边显示；在卡片上回复即可继续这个任务，也可以打开侧边栏，查看在这个浏览器中运行的所有任务。',
            '任务需要用到网站时，Atd 可以直接在你已登录的 Chrome 里操作。它只使用自己放进 Atd 标签页组的标签页，从不读取你的其他标签页、书签、历史记录或 Cookie；无论权限级别如何，每次提交前都会先问你。你可以在页面上接管标签页、交还给 Atd 或停止任务。Atd 不会在这里输入任何密码，遇到登录页时会请你自己登录。',
          ],
          points: [
            '这个扩展不在 Chrome 应用商店中：Atd 把它保存在 Mac 上的一个文件夹里，随每次更新一起更新，扩展也会自行重新加载。',
            '设置方法：在 chrome://extensions 中开启「开发者模式」，点击「加载已解压的扩展程序」并选择这个文件夹，然后在扩展中选择「连接…」，再在 Atd 中确认相同的配对码。任务面板会在第一次使用时一步步带你完成，「设置 → 电脑操作 → Atd for Chrome」中也保留着这些步骤，并列出已连接的配置文件。',
            '扩展连接后即可就页面提问；如果要让 Atd 在你的标签页里操作，还需在「设置 → 电脑操作」的「引擎」中安装浏览器引擎。',
            '你在 Atd for Chrome 中允许过的网站会直接在那里打开，无需指定浏览器；新网站始终会先询问。',
            '从 Chrome 发起的任务会列在任务列表的「浏览器扩展」标签下。',
          ],
        },
        {
          id: 'websites-and-apps',
          title: '网站用独立的 Chrome 配置文件，Mac 应用在后台操作',
          paragraphs: [
            '不想放进日常 Chrome 的网站，以及自动化要用的网站，可以先在「设置 → 电脑操作」的「引擎」中安装可选的浏览器引擎，再选择「添加浏览器环境」。Atd 会为此单独打开一个 Chrome 配置文件，绝不使用你日常的配置文件，因此需要已安装 Google Chrome。在其中登录，并逐行填写允许使用的网站；这些网站之外的页面，Atd 不会打开。',
            '操作 Mac 应用时，可以选择「添加应用」，也可以让任务自行请求。只要应用支持，Atd 就在后台操作它的窗口。在你发起的任务中，遇到后台无法完成的步骤，Atd 可能会短暂把应用调到前面，把这一步的点击和按键直接发给它，不移动你的指针，然后切回你原来的应用。网站始终在后台操作。',
            '默认由任务所用的模型读取画面。你可以在「画面理解」中另选一个支持图像的模型；开启「显示实时指针」后，Atd 操作你能看到的目标时，会标出它正在操作的位置。',
          ],
        },
        {
          id: 'limits',
          title: '哪些步骤仍由你来做',
          paragraphs: [
            'Atd 无法悬停、在窗口或应用之间拖动、在锁屏或密码框等安全输入中操作，也从不打开右键菜单。任务遇到这类步骤、需要登录或授权时，Atd 会请你来完成，之后重新查看状态再继续。',
            '自动化不能请求新的访问权限。自动化中的电脑操作需要在「设置 → 自动化」中单独授权，而且只能操作浏览器环境中的网站，不能操作 Mac 应用，也不能使用你自己的 Chrome。',
          ],
        },
      ],
      questions: [
        {
          question: 'Atd 会接管我的鼠标和键盘吗？',
          answer:
            '不会。只要应用或网站支持，Atd 就在后台操作，从不移动你的指针。在你发起的任务中，只能在前台完成的步骤可能会让 Mac 应用短暂来到前面，Atd 把这一步的点击和按键直接发给它，随后切回你原来的应用。网站和自动化始终在后台进行。',
        },
        {
          question: 'Atd 能使用我已登录的网站吗？',
          answer:
            '可以。借助 Atd for Chrome，Atd 会在你自己已登录的 Chrome 里工作，但只使用它放进 Atd 标签页组的标签页，每次提交前都会先问你。对于自动化，或你想单独隔开的网站，可以使用浏览器环境：它是 Atd 单独打开的 Chrome 配置文件，你在其中登录一次、选好允许使用的网站，登录数据只保存在本机的这个配置文件里。',
        },
        {
          question: '如何安装 Atd for Chrome？',
          answer:
            'Atd 把这个扩展保存在 Mac 上的一个文件夹里，而不是放在 Chrome 应用商店。在 chrome://extensions 中开启「开发者模式」，点击「加载已解压的扩展程序」并选择这个文件夹，然后在扩展中选择「连接…」，再在 Atd 中确认相同的配对码。「设置 → 电脑操作 → Atd for Chrome」会显示这个文件夹和设置步骤，Atd 也会随每次更新同步更新它。如果要让 Atd 在你的标签页里操作，还需在「设置 → 电脑操作」的「引擎」中安装浏览器引擎。',
        },
        {
          question: '电脑操作需要哪些 macOS 权限？',
          answer:
            '一是控制应用的权限，即“辅助功能”（新版 macOS 中为“设备控制和数据访问”），让 Atd 能读取和操作应用控件；二是“录屏与系统录音”，让 Atd 能拍下目标画面作为证据。「设置 → 电脑操作」会显示两项权限是否已开启，并能直接打开系统设置；在那里点「准备屏幕访问」，macOS 就会提前询问，而不是在任务进行中弹窗。',
        },
        {
          question: 'Atd 正在操作时，怎么让它停下？',
          answer:
            '在对话中停止本次运行，或在「设置 → 电脑操作」中点「全部停止」，结束所有任务和自动化中的电脑操作。如果想彻底收回访问权限，在同一页面断开对应的应用或网站即可。',
        },
        {
          question: 'Atd 能看着我的屏幕操作吗？',
          answer:
            '可以，前提是在你发起的任务里，你明确请它跟着看你的屏幕。你可以在 macOS 的选择器中最多选四个窗口或显示器。共享只读、不会获得操作权限，需要支持图像的模型，任务结束或你在 macOS 中停止共享时就会结束。',
        },
      ],
      keywords: [
        'Mac 电脑操作 AI',
        'AI 操作 Mac 应用',
        'AI 浏览器智能体',
        'Chrome AI 扩展',
        'Mac 自动化 AI 智能体',
        'macOS 桌面智能体',
        '开源电脑操作智能体',
      ],
    },
  },
} as const satisfies FeaturePage;
