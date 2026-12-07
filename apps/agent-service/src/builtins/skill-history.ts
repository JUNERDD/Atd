/**
 * Released version fingerprints and historical version notes for built-in product skills,
 * imported by `builtins/skill-entries.ts`. Each array lists released fingerprints oldest first,
 * tagged with the first release that shipped each (see `builtins/manifest.ts`).
 */
export const BUILTIN_SKILL_HISTORY = {
  // Saves into the active product home. Built-in, plugin, and shared skills are read-only;
  // a user can duplicate one to Personal.
  'create-skill': [
    '52ab561a0217ae8a36d38f325cac6ad50fef2e9a08ebe2b909cf583a49c1f4ae', // v0.1.0
    'd1a926174cf39e889bb828f533cd6e5025753dd5f5b58a907d1298207240a261', // v0.2.0
    '507a3dd5b0aaf1bad22e95b69a725d70f57c4be00dbd1c0517d1705a360a177b', // v0.3.0
    '2140d55c1734d3af7e809a67179880c6d4b202c5ec6911ceebb4219746940945', // v0.4.0
    '291d1d6f98f5267e6363b205e6e4cf27929929830374e1b1420135383b6dbb2f', // v0.7.0
    'bf8c5d94445d00bc0ea07712ca6be924617c57fad151c7a76960a6865e242bcf', // v0.8.0
    '8dc7e9c3d4e079f00ab24b2e8f59011e90c223273c90aea4b61908c56636280c', // v0.9.0
    'f59c50f0f9694e1e4827316df2457c47bcf24d77d953176543c57a489f47a192', // v0.13.0-rc.2
  ],
  // v5: drops unused subagent model, asks tools/delegation via ask_user, saves without draft.
  // v6: resolves Personal agents directory from active product home.
  // v7: plugin subagents are read-only in Settings › Extensions or duplicated to Personal.
  'create-subagent': [
    'afcd5e17fcd95c7a24175b9ad23b1d34fa5d7ec91a2ba2535b3708d2f8a18716', // v0.1.0
    '8d375554aef2b10a951ae07c8fa1b08e8ca14a4099fbb160c61e74ccd43217f9', // v0.2.0
    '037b52d1b12f3eb384c20b4613592d4b166fd6cd6ab88ceb656cbfea5e472e5a', // v0.3.0
    'd9b472312c181712db6891c44c99eac33ba131b5f8fa9e65ed333321a510126a', // v0.7.0
    '8b302d312310a13a717679bf6dec11e4a4a447123ed2b238e5cca9a35b4699a9', // v0.8.0
    'ade092eaa3e33f10e8449a15ef87540ff3228a7aba05893ec394f49fb71ce89b', // v0.9.0
    'd3f97077e40e10c5a7d40d7d7195b94ce4818637ea07e438b46bf54845b846da', // v0.13.0-rc.2
  ],
  // v4: asks via ask_user only server choice and remote sign-in mode, never commands/URLs/secrets;
  // relies on configure_mcp save confirmation and documents bearer token env setup.
  // v5: plugin MCP servers are unlisted and read-only, toggled with their plugin or duplicated.
  'create-mcp': [
    'a6b2db9e4c7a64c07d796c9a185485c3066891e5347cabca2c60e9493fe53a9a', // v0.1.0
    '0218f3a2554a829f7a8b88804ff7ed3b5735256d72b82cd9b1f79afe0d0f6917', // v0.2.0
    '077f36db740d59e1db3a53a8fd6a5e6edfd21a6d19b54c7d10bf136cc0c08588', // v0.3.0
    '7bf953b4737e2aa7b499dbeaba5dc8421696b0abe909512c48137b8ebb3d6738', // v0.8.0
    'ffe8c12c717ddbc77e53c7851e03c6184dcbc149dff65cf3da3cca0ed616569e', // v0.13.0-rc.2
  ],
  'plan-mode': [
    '5f1235318d9257d80386978821d81716ba17e4f7f246f88ef4ecb6e7db791d7b', // v0.1.0
    '732475e07f6357b331dd900d716353f6d30545aa7e418fe7841a693e9ad7ec5b', // v0.7.0
  ],
  'grill-me': [
    '67b57791c003d7a625a77ffa09057ddfbfe303a8c38bc2d5e5b310346e5c848f', // v0.1.0
  ],
  // v4: saves the user's own wording directly; otherwise asks once via ask_user to save, reword, or skip.
  'create-memory': [
    'f313bd78fc680783f18d1eacc387bb04acac33890c5d9e51121ab3f9a2ebdf2e', // v0.1.0
    '27713671066dcb1661f796a5bca20b420c6aff4890966a865ed188cac3d8cbc9', // v0.3.0
    '3dbd0e3190798314786266117667c12532b6ba366fb7746fc0e5ce702e6a0453', // v0.7.0
  ],
  // v2: sets command output, leaves placement/model to Settings, lightweight path without tools/refs,
  // asks only open input/output/parameter decisions via ask_user, takes text via {{input}} alone.
  // v3: up to eight entry-point shortcuts with fixed params, output/reasoning overrides, id-based updates.
  // v4: computer use is user-picked per run; editing a command voids computer automation authorization.
  // v5: discovers deferred management tools before calling. v7: background-only routes, drops computer.flow.
  // v8: attended foreground fallback for native left click/key/type/drag when no background route exists.
  // v9: distinguishes spreadsheet regions from text write-back. v10: names macOS app-control permission.
  // v11: island review card with version stepping and up to eight 40-char `adjustments` chips.
  // v12-v14: screenshot toolbar, `card` and `annotate` outputs (highlights, steps, mosaics, shapes),
  // selection-reading screenshot commands (`{{selection}}`) and lightweight screenshot-text answers.
  // v15: plugin-suggested shortcuts register on opt-in in Settings › Commands; code/view commands go to create-plugin.
  'create-command': [
    '5ca2e75cb515fcae3111580bb88925f2213f731916d8b671a787b178f8020b00', // v0.4.0
    '10d86caf2cef8420067ecb3258e5a462fd09c2785723ba03789e6b42a9c22122', // v0.8.0
    '810ed01dbd7273ddaf6d2b0f9a3fa1f63d8b72daa01106f366759592cceb4503', // v0.9.1
    '42c6c0fbf5744db29f638249ecdde4e939dedb3612a098b83cd01989e00d89c8', // v0.10.0
    '63edff2ac25f051a01be354bd2e65b2fbe026e0db1ea61ebfd839366578c7c39', // v0.10.5
    '5e3c24b1fc57ef2751b65ef8af704673a997cd854f06d6a38c2e96d2583684b5', // v0.11.0
    'cd13190cd6b9410de4d21cd5bdaaf9ee43069dea07e4061589f95ee27dc94147', // v0.13.0-rc.2
  ],
  // v2: command reasoning defaults, ChatGPT background consent, saves without draft.
  // v3: proposes `policy.computer` switched off; user runs trial and authorizes in Settings.
  // v4: discovers deferred automation/command management tools.
  // v5-v6: unattended computer scopes require managed browser targets (with browser engine add-on).
  // v7: plugin automations have read-only name/trigger/action, configured via update, copied to customize.
  'create-automation': [
    'f390806f5e7adad1ce065e0c01c93ce4aaab1422bd7b776ffe6e05e1213f2fc1', // v0.7.0
    'fedcfc22a10b6877f5deef0aa01cc31d31e6b12ae2b230463aead37f8264a0ea', // v0.8.0
    'a00c31ca75d36fdce649564ceff17e711803c02b96c57bec2d401d10705d4c96', // v0.10.0
    'c7a06b9ada81e204543aed15508b188b9572ff2d67c675d52f45d6facf65b97a', // v0.13.0-rc.2
  ],
  // v2: ChatGPT background consent and at most three single-question ask_user calls.
  // v3: WebKit 18.0 / macOS 15.0 baseline, advisory typecheck, feature detection.
  // v4: pinned widget previews from Settings. v5: shared DuckDuckGo budget on `ctx.web.search`.
  // v6: `ctx.net.fetch` host declarations (`app_capability_denied`), Settings › Extensions placement,
  // `plugin` `capabilities` lookup, `migrated` on `app list`, and `create-plugin` routing for in-Atd UI.
  'create-app': [
    'b06fa40069a44df38a73d234f70d1eb7a6fb8167c78f2d16dae3e3f07183a17b', // v0.7.0
    'e83225d07c69498f669a4e203b521d9915382a7c79cf2aa520205baf191f7c9b', // v0.8.0
    '320c51d014765e1071682461c9bfb465a34aa9051547f2812907d3739f7522d9', // v0.9.0
    'cf67645980ffdd7d7d8449f379d1b08ba6bb4de0670c7e58107aed18ad8544cc', // v0.10.2
    '2f27c7b042f0d2bffd495396164d88dd7facbae710187b9010f8a8ee562dcfb4', // v0.12.1
    '2478a960fd5105d0750aa370ca4fc58eca5a1c63f5277c9d7aa7725d9c5f8522', // v0.13.0-rc.2
  ],
  // v1-v12: approved targets, observe before/after, postcondition proof, on-demand `requestAccess`,
  // native menu verification, bundle-id mentions, `nextObservation`, and attended screen sharing.
  // v14-v21: background-first execution, Return/`submit` field confirm, `text` locators, scoped `newText`,
  // disturbance route backoff, `inputInUse` retry, and interactive native foreground fallback.
  // v22-v36: routine decision order, service-minted action ids, observed OCR refs, nullable completion
  // decisions, on-demand delivery/refusal reference, fresh observations on locator/wait refusals.
  // v37-v41: Atd for Chrome (`target.browser`, submit confirmations, no password typing, unpacked
  // extension setup in Settings → Computer use), measured browser scrolling (`measure: true`) + `release`,
  // automatic browser reuse, and reused Chrome navigation/write verification.
  'computer-use': [
    '95e7f156fded86138d9a94d342e6b7ffc76fd145636c79df9174965b957eba67', // v0.10.0
    '62662070cd256f582c2d98e579ae4b0a938732a5f35f91fe062313c3c601d034', // v0.13.0
  ],
  // v1-v2: inline `show_ui`/`update_ui` views within view-runtime/apple-design rules, `read` for
  // references, Markdown for static summaries/tables, and routing persistent UI to create-plugin/create-app.
  'generative-ui': [
    'a93063aabeb85a95786f010c4b0c70e9379951479bc4a7a50e04d533b06f5855', // v0.10.0
    'cb0c6f96c791293c554462d67b1a1b9c4c0c006f04f2517607b9162d10ce92f5', // v0.13.0-rc.2
  ],
  // v1-v3: loaded material + extraction notes, `read` paging, on-device OCR (`--- Page N (OCR) ---`)
  // and page rendering, searchable entries, whole-sheet CSV, formula gaps, charts, and pictures.
  'file-loader': [
    '68490aeb9be2f2304e392ac338495e88599a241dcf91656e16a4d700fb7cfe4d', // v0.10.4
  ],
  // v1-v2: `plugin` tool and shared `external-skills/atd-plugin` references (`references/layers.md`,
  // build-time review, manifest, runtime, hooks, slots, views, themes, surfaces, and `atd plugin` CLI).
  'create-plugin': [
    '823446fce3bbfadedede93309953ad4c7909c41f68c20b0efc302a67a21c066c', // v0.13.0
  ],
} as const satisfies Record<string, readonly string[]>;

export type BuiltinSkillName = keyof typeof BUILTIN_SKILL_HISTORY;
