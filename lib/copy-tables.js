// Generated verbatim from the approved copy tables (requirements 5.7 / 5.8). Do not edit strings by hand.
export const COPY = {
  "5.7.3": {
    "title": "认识插件和选择预设",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "已安装插件的本地化标题随宿主语言；仍只显示技术包名的位置保留 `dsh-async-tools`。版本取已安装包的完整版本",
            "异步工具",
            "Async tools"
          ],
          [
            "插件简介。已安装的管理页使用宿主支持的本地化元数据并按宿主语言显示；安装前只读一份包简介的入口用英文原文；独立市场目录以它实际收录的内容为准",
            "Agent 可以在后台运行命令和工作流，也可以把任务交给子代理。等待结果时，Agent 还能继续做其他工作。",
            "Run long commands and workflows in the background so the agent can keep working. It can retrieve results later and delegate tasks to background subagents."
          ],
          [
            "`dsh-async` 内置预设名称；宿主仅接受单个名称时用中文原文，ID 原样保留",
            "异步模式",
            "Async mode"
          ],
          [
            "`dsh-async` 说明；宿主仅接受一种语言时用中文原文",
            "适合日常编程。命令和子代理可在后台运行。",
            "For everyday coding, with background commands and subagents."
          ],
          [
            "`dsh-async-create` 内置预设名称；单语规则同上",
            "异步创造模式",
            "Async creator mode"
          ],
          [
            "`dsh-async-create` 说明；单语规则同上",
            "适合开发 DSH 插件和预设，支持在后台运行任务。",
            "For building DSH plugins and presets, with support for background tasks."
          ]
        ]
      }
    ]
  },
  "5.7.4": {
    "title": "打开、编辑和保存设置",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "设置区标题",
            "异步工具设置",
            "Async tool settings"
          ],
          [
            "分组标题：按 5.5 的顺序。折叠按钮可访问名称使用组标题，展开状态由控件表达",
            "适用预设；待答问题；命令与等待；发送给 Agent 的内容；轻量模型 Token 消耗优化；目标继续；高级设置；语言",
            "Presets; Pending questions; Commands and waits; What the agent receives; Token optimization for lightweight models; Goal continuation; Advanced settings; Language"
          ],
          [
            "待答组内的可折叠子组",
            "等待与加时",
            "Time limits and extensions"
          ],
          [
            "「适用预设」多选列表的可访问名称，不另设可见按钮",
            "选择预设",
            "Choose presets"
          ],
          [
            "设置服务不可用，没有可核实的生效值时同时使用下表的未知值",
            "暂时无法读取设置。",
            "Settings are temporarily unavailable."
          ],
          [
            "设置同步不可用且确认插件正使用备用值；没有确认运行值时不写默认值",
            "设置尚未同步。插件暂时使用备用值。",
            "Settings haven’t synced. The plugin is using fallback values for now."
          ],
          [
            "有可读数据但不能写入；仅当确认只读时",
            "此处只能查看设置。",
            "Settings are read-only here."
          ],
          [
            "启动时持久值无效，已确认使用出厂默认值时；先于字段显示，原值保留供修复",
            "插件暂时用默认值替代无效的设置项。请修正标出的设置后保存。",
            "The plugin is using defaults for invalid settings. Fix the marked settings and save."
          ],
          [
            "已确认启动降级且使用默认值，但此处不可写；在提示旁指出实际可用的修复位置和动作",
            "插件暂时用默认值替代无效的设置项。此处只能查看设置。",
            "The plugin is using defaults for invalid settings. Settings are read-only here."
          ],
          [
            "启动时设置无效且页面只读，已核实可修改的位置和错误项；{位置} 用实际入口或文件，{名称} 用字段名或具体配置项。只有确认正在使用默认值时才附第二句",
            "请在{位置}修正「{名称}」并保存。；暂时无法修改时，可先使用默认值。",
            "Correct “{名称}” in {位置} and save the change.; If you can’t edit it now, you can keep using the defaults."
          ],
          [
            "页面只读，只知道可能的配置位置或无法确认来源。不把候选路径当成已确认的错误来源",
            "请先核对标出的设置来自哪份配置。无法确认时，先不要改动文件。",
            "Check which configuration supplies the marked settings. If you’re not sure, leave the files unchanged."
          ],
          [
            "已确认启动时的持久设置不合法，但无法核实生效值；在提示旁指出实际可用的修复动作",
            "已保存的设置有误。暂时无法确认插件正在使用哪些设置。",
            "Saved settings are invalid. The current values couldn’t be verified."
          ],
          [
            "运行中拒绝非法更新，且确知所述设置仍使用上次生效值；不用于目标继续授权无法确认的状态",
            "有误的设置项仍使用上次的有效值。其他修改可能已生效，请逐项核对。",
            "Invalid settings keep their last valid values. Other changes may have taken effect. Check each setting."
          ],
          [
            "无法确认目标继续设置，不能给新请求许可；不表示设置已保存为关闭",
            "暂时无法确认是否允许 Agent 继续已暂停的目标。在确认前，Agent 不能通过本插件发起新的目标继续请求。DSH 原有的权限不变。",
            "The goal continuation setting couldn’t be verified. Model requests prepared now can’t use this plugin to resume a goal. Existing DSH permissions are unchanged."
          ],
          [
            "保存条操作按钮（有修改时吸底显示）",
            "放弃；保存；正在保存…",
            "Discard; Save; Saving…"
          ],
          [
            "确认拒绝或写入失败；草稿保留。具体可用原因用独立一行，未知时不猜原因",
            "设置未保存。修改仍保留在此页。",
            "Settings weren’t saved. Your edits are still on this page."
          ],
          [
            "能确认保存被优先级更高的配置挡住时，接在拒绝说明之后；有具体文件位置时另列。仅有路径或连接中断时不用本句",
            "另一份配置决定了这项设置的值。在此重复保存也不会生效，请先核对设置来源。",
            "Another configuration controls this setting. Saving here again won’t change it. Check where the value comes from first."
          ],
          [
            "保存结果未确认，能查看当前生效值时",
            "暂时无法确认设置是否已保存。修改仍保留在此页，请先核对当前设置，再决定是否重试。",
            "We couldn’t confirm whether the settings were saved. Your edits are still here. Check the current settings before trying again."
          ],
          [
            "保存结果未确认，也读不到当前生效值。只有确认已断线时才附第二句",
            "暂时无法确认设置是否已保存。修改仍保留在此页。；请等连接恢复后再核对设置。",
            "We couldn’t confirm whether the settings were saved. Your edits are still here.; Check the settings when the connection is restored."
          ],
          [
            "已确认保存，只有本次操作反馈；不常驻",
            "设置已保存。",
            "Settings saved."
          ],
          [
            "有用户层自定义值；不以是否等于出厂值判断",
            "已自定义",
            "Customized"
          ],
          [
            "仅暂存移除该字段用户层值的操作",
            "清除自定义值",
            "Clear custom value"
          ],
          [
            "清除已暂存且未发现限制；与当前生效值分开",
            "保存后将移除自定义值",
            "Saving will remove the custom value"
          ],
          [
            "不能清除、不能改值、两者都不能时分别选用；只限制实际不能做的操作",
            "无法在此处清除自定义值。；无法在此处修改设置。；无法在此处修改或清除自定义值。",
            "You can’t clear the custom value here.; You can’t change this setting here.; You can’t change or clear the custom value here."
          ],
          [
            "改值可能影响其他方案，在操作前显示。单项、连续多项、同时不能清除分别选用",
            "修改此项可能影响其他配置方案。；修改以下设置可能影响其他配置方案。；无法在此处清除自定义值。修改此项可能影响其他配置方案。",
            "Changes to this setting may affect other profiles.; Changes to the following settings may affect other profiles.; You can’t clear the custom value here. Changes to this setting may affect other profiles."
          ],
          [
            "本项展开按钮及可访问名称，控件表达展开状态",
            "查看原因；查看「{名称}」受限的原因",
            "See why; See why “{名称}” is restricted"
          ],
          [
            "本项详情，按实际情况分行列出。{来源}、{保存位置} 用下一行的类别。原文件与写入目标确实不同时附最后一句",
            "设置来源：{来源}；本页保存位置：{保存位置}；这项设置保存在另一个文件中。",
            "Setting comes from: {来源}; This page saves to: {保存位置}; This setting is stored in a different file."
          ],
          [
            "当前方案、共享配置、尚不能核实时分别选用。没有可写目标时省略保存位置",
            "当前配置方案；DSH 用户配置；尚未确认",
            "Current profile; DSH user configuration; Not yet confirmed"
          ],
          [
            "本项详情中经核实且有权显示时另列。{配置项} 为本插件准确的配置键",
            "配置文件：{位置}；配置项：{配置项}",
            "Configuration file: {位置}; Setting key: {配置项}"
          ],
          [
            "已确认不能在此清除但来源未核实，不归因为设置分散保存。仅有候选位置时附第二项",
            "暂时无法确认「{名称}」来自哪份配置。请先保留当前值，不要删除文件中的设置。；请核对：{位置}",
            "We can’t tell which configuration sets “{名称}”. Keep the current value for now and don’t remove any settings from the files.; Check: {位置}"
          ],
          [
            "清除已暂存而无法执行：本项操作及其可访问名称。保存区列出受影响的项，沿用错误定位入口",
            "撤销清除；撤销清除「{名称}」的自定义值；「{名称}」无法在此处清除。请先撤销这项清除操作。",
            "Undo clear; Undo clearing the custom value for “{名称}”; You can’t clear “{名称}” here. Undo this change before saving."
          ],
          [
            "清除后，重新读取确认该字段仍有用户层自定义值；{名称} 取字段标签。仅数值相同不能作此判断",
            "「{名称}」仍使用自定义值。即使其他配置中的值发生变化，这里也不会跟着变。",
            "“{名称}” still has a custom value and won’t follow changes to the underlying configuration."
          ],
          [
            "收起组有合法或非法未保存修改时；有错误同时标错误",
            "有未保存的修改",
            "Unsaved changes"
          ],
          [
            "保存区有未保存修改时，说明离开页面的后果；无修改时隐藏",
            "离开此页会丢弃未保存的修改。",
            "Leaving this page discards unsaved changes."
          ],
          [
            "组内有校验错误",
            "有设置需要修正",
            "Settings need attention"
          ],
          [
            "保存区：存在阻止保存的错误；定位首个字段的操作",
            "请先修正这些设置。；转到第一个错误",
            "Fix these settings before saving.; Go to first error"
          ],
          [
            "普通读数；{值} 为可核实生效值或以下未知值，非草稿",
            "生效：{值}",
            "Current: {值}"
          ],
          [
            "草稿读数；{值} 为实时换算值或以下无有效数值的读数",
            "待保存：{值}",
            "Unsaved: {值}"
          ],
          [
            "开关的生效值和草稿读数，分别代入已知的真值和假值；不改原始诊断",
            "开；关",
            "On; Off"
          ],
          [
            "启动时确认存在需修复的持久值；{原值} 为实际保存的值，与生效值和新草稿分开。取不到原值时用第二项",
            "需要修正的原值：{原值}；无法读取需要修正的原值。",
            "Saved value to fix: {原值}; The saved value that needs fixing couldn’t be read."
          ],
          [
            "生效值不可核实；空或非法输入没有可换算值时用破折号",
            "未知；—",
            "Unknown; —"
          ],
          [
            "秒数读数，按 5.4 格式。{数值} 为实际秒数；第二项仅用于低于 0.01 秒的正值",
            "{数值} 秒；小于 0.01 秒",
            "{数值} s; Less than 0.01 s"
          ],
          [
            "带圈问号的可访问名称；{名称} 取所在字段或组的显示名",
            "{名称}的说明",
            "Help for {名称}"
          ],
          [
            "已知可选值的设置填入其他值；{可选值} 列出该处实际接受的值，编辑配置时保留准确拼写",
            "此设置只接受以下值：{可选值}。",
            "This setting accepts only these values: {可选值}."
          ],
          [
            "开关、文本或非空文本类型不符。配置中的布尔值不用引号",
            "此设置只能填 true 或 false。；此设置需要文本。；此设置需要非空文本。",
            "Use true or false for this setting.; This setting requires text.; This setting requires nonempty text."
          ],
          [
            "需要配置对象却收到其他类型；标明出错位置，不用于仅有个别字段错误的对象",
            "此处需要一个配置对象，请按设置名称和对应的值填写。",
            "This must be a configuration object with setting names and their values."
          ],
          [
            "非法数值；仅整数项输入小数另用下一条",
            "请输入有效数字。",
            "Enter a valid number."
          ],
          [
            "要求正整数而草稿不是整数",
            "请输入正整数。",
            "Enter a positive whole number."
          ],
          [
            "超出固定范围，{最小值}／{最大值} 取该字段的合法边界，单位随输入控件",
            "不能小于 {最小值}。；不能大于 {最大值}。",
            "Enter at least {最小值}.; Enter no more than {最大值}."
          ],
          [
            "跨字段错误；{较小字段} 与 {较大字段} 取当前语言显示名，不填技术键或将草稿写作生效值",
            "「{较小字段}」不能大于「{较大字段}」。",
            "“{较小字段}” can’t be greater than “{较大字段}”."
          ],
          [
            "写入的命令作业类型确实为空字符串；页面留空只暂存清除用户层值，不报此错误",
            "命令作业的类型标识不能为空。",
            "A saved command job type can’t be empty."
          ],
          [
            "名单不是预设 ID 列表、含空 ID、含重复 ID；按确认的原因分别用三项。空名单本身合法",
            "此设置需要一份预设 ID 列表。；预设 ID 不能为空。；预设 ID 不能重复。",
            "This setting requires a list of preset IDs.; A preset ID can’t be empty.; Preset IDs can’t be repeated."
          ],
          [
            "明确风险：DSH 当前默认预设来自本插件。若设置页不能可靠读取当前值，改用下一行；确认不受影响时隐藏两行",
            "停用或卸载前，请先在 DSH 设置里更换默认预设，否则可能无法新建会话。",
            "Before disabling or uninstalling this plugin, change the default preset in DSH settings. Otherwise, new sessions may not open."
          ],
          [
            "无法确认 DSH 当前默认预设时的简短提示",
            "如果 DSH 默认预设来自此插件，请先在 DSH 设置里更换默认预设，再停用或卸载。",
            "If your DSH default preset comes from this plugin, change it in DSH settings before disabling or uninstalling."
          ],
          [
            "卸载后恢复指引；放在用户参考相应步骤，不依赖已移除的界面",
            "如果卸载后无法新建会话，请在 DSH 设置里清除原默认预设，或改选一个可用预设。",
            "If new sessions won’t open after uninstalling, clear the old default preset in DSH settings or select an available preset."
          ]
        ]
      },
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "标题、标签",
            "设置分散保存；已知限制",
            "Settings stored in multiple files; Known limitation"
          ],
          [
            "默认摘要。只有清除受限时用第一句，其他组合用第二句",
            "本插件的设置分别保存在当前配置方案和 DSH 用户配置中。本页一次只能写入其中一个文件，因此部分自定义值无法在此处清除。；本插件的设置分别保存在当前配置方案和 DSH 用户配置中。本页一次只能写入其中一个文件。请查看各项旁的提示，了解哪些操作受限。",
            "This plugin has settings in both the current profile and the DSH user configuration. This page can write to only one of these files at a time, so some custom values can’t be cleared here.; This plugin has settings in both the current profile and the DSH user configuration. This page can write to only one of these files at a time. Check the notes beside each setting to see which actions are affected."
          ],
          [
            "仅当当前设置可继续使用时附在摘要后",
            "你可以继续使用当前设置，无需立即修改配置文件。",
            "You can keep using your current settings without editing any files now."
          ],
          [
            "展开、收起及详情内小标题",
            "查看原因和处理方法；收起说明；为什么会这样？；怎么处理？",
            "Why this happens and what to do; Hide details; Why does this happen?; What can I do?"
          ],
          [
            "展开后解释两种位置",
            "当前配置方案（Profile）中的设置只对这个方案生效。多个方案可以共用同一份 DSH 用户配置（DSH HOME）。DSH 为本插件选择一个文件来保存本次修改，无法同时删除另一个文件里的自定义值。",
            "Settings in the current profile apply only to that profile. Several profiles can share the same DSH user configuration (DSH HOME). DSH chooses one file for this plugin’s changes and can’t remove a custom value from the other file in the same save."
          ],
          [
            "展开后给出选择",
            "不熟悉配置文件？在受影响的设置旁点「查看原因」，再点「复制处理说明」，就能把问题粘贴给 Agent。",
            "Not familiar with configuration files? Select “See why” beside a setting, then “Copy help request”. You can paste the request into a conversation with an agent."
          ],
          [
            "仅作建议，不要求迁移",
            "如果想集中管理，可以把适用范围相同的设置放在同一个文件里。只供当前方案使用的设置留在当前方案中，需要共用的才放入 DSH 用户配置。改文件前请先备份。",
            "To manage settings together, group only those that apply to the same profiles. Keep profile-specific settings in the current profile. Use the DSH user configuration only for shared settings. Back up each file before editing it."
          ],
          [
            "有可用入口时用第一项，否则给出文档查找位置",
            "查看详细操作步骤；请在本版本的《用户参考》中查找「设置分散保存」。",
            "View step-by-step instructions; Look for “Settings stored in multiple files” in the User reference for this version."
          ],
          [
            "受限项详情中的复制按钮、可访问名称、按钮旁的说明",
            "复制处理说明；复制「{名称}」的处理说明；只复制文字，不会发送消息或修改设置。",
            "Copy help request; Copy a help request for “{名称}”; This only copies text. It won’t send a message or change any settings."
          ],
          [
            "成功、明确失败、结果未确认分别选用。后两种同时显示可手动复制的正文",
            "已复制。请核对内容后再发送给 Agent。；未能复制。请选中下方文字手动复制。；无法确认是否已复制。你可以选中下方文字手动复制。",
            "Copied. Review the text before sending it to an agent.; Couldn’t copy the text. Select the text below to copy it manually.; We couldn’t confirm that the text was copied. Select the text below to copy it manually."
          ]
        ]
      },
      {
        "columns": [
          "内容",
          "中文",
          "English"
        ],
        "rows": [
          [
            "首段",
            "我在 DSH 的异步工具插件中遇到了「设置分散保存」的限制。受影响的设置是「{名称}」。",
            "I’m using the Async tools plugin in DSH. My settings are stored in multiple files, and this affects “{名称}”."
          ],
          [
            "按实际情况说明清除受限、改值受限、两者受限或修改范围",
            "我无法在设置页清除这项自定义值。；我无法在设置页修改这一项。；我无法在设置页修改或清除这项自定义值。；修改这一项可能影响其他配置方案。",
            "I can’t clear this custom value on the settings page.; I can’t change this setting on the settings page.; I can’t change or clear this custom value on the settings page.; Changing this setting may affect other profiles."
          ],
          [
            "分析请求",
            "请先帮我确认这项设置来自哪里、清除后会使用什么值、会影响哪些配置方案，以及能否不改文件就解决。如果无法确认，请告诉我需要核对什么。",
            "Please help me check where this setting comes from, what value would apply if I cleared it, which profiles would be affected, and whether I can resolve this without editing files. If you can’t verify something, tell me what to check."
          ],
          [
            "操作边界",
            "请先说明建议，不要直接改动。如果需要修改文件，请说明具体步骤、备份和恢复方法，等我确认后再操作。",
            "Give me advice first. Don’t make any changes yet. If a file needs editing, explain the steps, including how to back it up and restore it, and wait for my confirmation before proceeding."
          ]
        ]
      }
    ]
  },
  "5.7.5": {
    "title": "选择设置时看到的文字",
    "tables": [
      {
        "columns": [
          "字段与出现条件",
          "中文标签",
          "English label",
          "中文说明",
          "English help"
        ],
        "rows": [
          [
            "`boundPresets`，与组标题共用名称，说明放在多选列表前",
            "适用预设",
            "Presets",
            "勾选并保存后，Agent 会收到异步工具的使用指引。「轻量模型 Token 消耗优化」只对这里勾选的预设生效。异步提问和命令诊断需要分别开启。",
            "The agent gets instructions for using async tools with the presets you select. Token optimization for lightweight models applies only to selected presets. Async questions and command diagnostics have separate switches."
          ],
          [
            "`askTakeover`",
            "启用异步提问",
            "Enable async questions",
            "开启后，Agent 提问不会无限阻塞任务：你在输入框写消息时，新问题只在上方轻量提醒，可继续输入并排队发送；超过等待时间后 Agent 会继续工作，你之后仍可补答。",
            "Agent questions won’t block long tasks indefinitely. While you type, new questions appear lightly above the message box so you can keep typing and queue messages. If time runs out, the agent continues and you can still answer later."
          ],
          [
            "`askTimeoutMs`",
            "初始等待时间（秒）",
            "Initial wait for answers (s)",
            "同一批问题共用一个截止时间。时间一到，Agent 就可以继续工作，你仍可补答未结束的问题。修改时长只影响新问题。",
            "Questions asked together share a deadline. When time is up, the agent can continue, and you can still answer later. Changes apply to new questions."
          ],
          [
            "`askExtendMs`",
            "每次手动加时（秒）",
            "Time added per manual extension (s)",
            "每次点击加时按钮，都会给本会话中仍在等待的问题延长这段时间。",
            "Each time you extend the wait, this much time is added to active questions in this session."
          ],
          [
            "`askAutoExtendMs`",
            "作答时自动加时（秒）",
            "Time added when you start answering (s)",
            "首次进入作答区、点选选项或开始输入时自动延长一次；若已手动加时或已暂停则不再追加。",
            "Added once when you first start answering a batch. Skipped if you already extended manually or paused the timer."
          ],
          [
            "`defaultYieldMs`",
            "默认首次等待（秒）",
            "Default first wait (s)",
            "Agent 启动命令或工作流后先等多久。超过这段时间还没完成，Agent 会先拿到作业编号，任务继续在后台运行。",
            "How long to wait when a command or workflow starts. If it hasn’t finished when time is up, it keeps running in the background and the agent gets a job ID."
          ],
          [
            "`minYieldMs`／`maxYieldMs`，详见共用组说明",
            "首次等待下限（秒）；首次等待上限（秒）",
            "Minimum first wait (s); Maximum first wait (s)",
            "—",
            "—"
          ],
          [
            "`minWaitMs`／`maxWaitMs`，详见共用组说明",
            "单次等待下限（秒）；单次等待上限（秒）",
            "Minimum wait per call (s); Maximum wait per call (s)",
            "—",
            "—"
          ],
          [
            "`pollIntervalMs`（位于「高级设置」）",
            "子代理状态检查间隔（毫秒）",
            "Subagent status check interval (ms)",
            "如果没有收到子代理的状态更新，插件会按这个间隔重新检查。",
            "If no status update arrives from a subagent, check again at this interval."
          ],
          [
            "`maxResultChars`",
            "结果字符上限",
            "Result character limit",
            "一次发给 Agent 的所有结果共用这个字符上限。超出时，插件会标明省略了哪些内容。",
            "Limits how much result text is sent to the agent at once. Results delivered together share the limit, and shortened results show what was omitted."
          ],
          [
            "`workflowProgressLog`",
            "向 Agent 发送工作流进度",
            "Send workflow progress to the agent",
            "开启后，插件可以把后台工作流的阶段进度随结果发给 Agent。工作流在首次等待结束前完成时，结果不附进度。界面上仍可查看原始记录。",
            "When on, background workflows can send progress along with their results. A workflow that finishes within the initial wait doesn’t attach progress. You can still see the original records in the interface."
          ],
          [
            "`fullCommandEcho`",
            "向 Agent 附上命令和脚本原文",
            "Attach the original command or script for the agent",
            "开启后，插件可以把命令或脚本原文和后台结果一起发给 Agent。原文和结果共用字符上限。",
            "Include the original command or script with background results. It shares the same character limit as the result text."
          ],
          [
            "`subagentProvider`",
            "子代理创建后端",
            "Subagent backend",
            "选择用哪个服务创建子代理。这里不指定模型。",
            "Choose the service that starts subagents. This does not select a model."
          ],
          [
            "`jobKind`",
            "命令作业类型标识",
            "Command job type",
            "用于在作业列表和日志中识别命令作业。",
            "Identifies command jobs in job lists and logs."
          ],
          [
            "`silentFailureGuard`",
            "提醒检查没有输出的命令",
            "Warn when a command may not have run",
            "如果命令没有输出，又有迹象表明命令可能没有执行，插件会提醒 Agent 先检查。此功能只对「适用预设」中勾选的预设生效。",
            "For selected presets, tell the agent to check when a command has no output and may not have run."
          ],
          [
            "`agentManageGoal`",
            "允许 Agent 继续已暂停的目标",
            "Let the agent resume a paused goal",
            "默认关闭。开启后，原会话再次运行时，Agent 可自动继续处于「已暂停」的目标（保留已用轮次，不适用于「受阻」目标）。",
            "Off by default. When enabled, the agent can automatically resume a paused goal in the original session (preserving used rounds; does not apply to blocked goals)."
          ],
          [
            "`agentManageGoal`：紧接开关旁的说明显示，无需点问号",
            "同上",
            "Same label",
            "注意：你手动暂停的目标，Agent 同样可以继续。",
            "Note: The agent can also resume a goal you paused yourself."
          ],
          [
            "`uiLang`",
            "插件界面语言",
            "Plugin interface language",
            "用于本插件的设置、待答面板和其他由插件控制的界面文字。",
            "Used for settings, the questions panel, and other text this plugin controls in the interface."
          ],
          [
            "`agentLang`",
            "发给 Agent 的提示语言",
            "Language for agent instructions",
            "用于发给 Agent 的工具说明、参数说明、错误和提示。",
            "Used for tool descriptions, parameter help, errors, and guidance sent to the agent."
          ]
        ]
      },
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "`uiLang` 的 `auto`／`zh`／`en`；语言自称不随当前界面改变",
            "跟随 DSH；中文；English",
            "Follow DSH; 中文; English"
          ],
          [
            "`agentLang` 的 `en`／`zh`",
            "English（默认）；中文",
            "English (default); 中文"
          ],
          [
            "命令与等待组的问号帮助：首次等待",
            "命令或工作流启动后，Agent 会先等一段时间。任务在这段时间内完成，Agent 就会直接收到结果。否则，Agent 会先收到作业编号，任务继续在后台运行。",
            "When a command or workflow starts, the agent waits for a set amount of time. If the work finishes first, the agent gets the result right away. If the wait ends first, the agent gets a job ID and the work keeps running in the background."
          ],
          [
            "首次等待的展开帮助：示例值不取当前设置",
            "例如，首次等待时间为 20 秒。如果命令运行了 20 秒还没结束，Agent 会先收到作业编号，稍后再收到结果。即使你中途插话或取消等待，任务也会继续运行。",
            "For example, if the first wait is 20 seconds and the command takes longer, the agent gets a job ID first and the result later. Interrupting the conversation or cancelling the wait doesn’t stop the job."
          ],
          [
            "命令与等待组的问号帮助：任务启动后的每次等待，放在首次等待说明之后",
            "任务启动后，Agent 每次查询都可以指定最长等待时间。填 0 表示只查当前状态和已有结果，不等待。",
            "After work has started, the agent can choose how long to wait each time it checks. Use 0 to see the current status and available results without waiting."
          ],
          [
            "命令与等待组的问号帮助：上下限",
            "两种等待各有上下限。首次等待请求超出范围时，插件按相应的下限或上限等待；任务启动后的查询只对大于 0 的等待时间应用上下限。默认首次等待须在首次等待的上下限之间。",
            "The two waits have separate limits. If a first-wait request is outside its range, the plugin uses the corresponding limit. For later checks, the limits apply only to waits greater than 0. The default first wait must fall within its minimum and maximum bounds."
          ],
          [
            "展开：结果字符上限解释；不承诺所有结果有完整副本",
            "结果太长时，Agent 可能只收到开头和结尾，也可能分几次收到。能否查看其余内容，请看结果中的提示。作业状态和必要的诊断信息另计。这里按字符计数，不是按 Token 计数。",
            "Results over the limit may show only the start and end, or arrive in parts. Use the directions shown with the result to recover what’s available. Job status and essential diagnostics are counted separately. This is a character limit, not a token limit."
          ],
          [
            "展开：两个附加内容设置合用",
            "附加文字也占用结果字符上限。关闭工作流进度或原文，不会隐藏命令输出、最终结果或必要诊断。",
            "Extra text also counts toward the result character limit. Turning off progress updates or original text does not hide command output, final results, or essential diagnostics."
          ],
          [
            "展开：自选创建后端",
            "留空使用默认后端。自选服务必须已安装，并支持之后向同一子代理发消息。若服务不支持本次所需的模型选项，创建时会说明原因。",
            "Leave this blank to use the default. A custom service must be installed and let you send a follow-up to the same subagent. If it doesn’t support the model options you request, the creation attempt explains why."
          ],
          [
            "「适用预设」组的问号帮助：选择与刷新",
            "默认勾选本插件的两个预设。勾选不会安装工具。即使暂时找不到某个预设，也可以取消勾选。「刷新」只更新列表，不会保存修改。",
            "The two bundled presets are selected by default. Selecting a preset doesn’t install tools. You can uncheck a preset even if it’s missing. Refresh reloads the list without saving changes."
          ],
          [
            "同一帮助内，接上段：取消全部勾选",
            "取消全部勾选并保存后，插件不再接管新提问或提醒 Agent 检查命令，从下一步起也不再注入可选工作指引。后台作业会继续运行，面板里的问题仍可回答。",
            "If you clear all presets and save, the plugin stops handling new questions and flagging commands for review, and stops adding optional guidance starting with the next step. Background jobs keep running and you can still answer questions in the panel."
          ],
          [
            "展开：在会话内找到问题或核实答复",
            "在原会话中点「提问」查看问题。收起后仍会计时，新题不会自动展开；想暂停倒计时，可点面板头部的「暂停」。超时后仍可回答的问题会标为「可补答」。排队消息留到下一轮，不会提交答案。",
            "Select Questions in the original session. Collapsing the panel keeps the timer running and stops new questions from opening it; use Pause in the header when you want to freeze the timer. Look for “Can still answer” after time runs out. Queued messages go to the next turn and don’t submit an answer."
          ],
          [
            "同一帮助内，说明原生审批占用输入框时如何找回问题",
            "DSH 显示审批时可能暂时隐藏输入框。输入框恢复后，可在上方查看仍能回答的问题。",
            "DSH may temporarily hide the message box during approval. When it returns, check above it for questions you can still answer."
          ],
          [
            "目标继续的展开帮助：关闭何时生效",
            "关闭前已获许可的那次请求仍可继续目标。DSH 在同一步重试时，Agent 可能仍会看到旧的工具说明，但不能沿用原请求的许可。",
            "A request authorized before you turned this off can still resume the goal. If DSH retries the same step, the agent may still see the old tool instructions, but the retry can’t reuse that permission."
          ]
        ]
      },
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "展开字段 `pollIntervalMs` 的帮助",
            "此间隔不能超过「单次等待上限」。有状态更新时，不必等到下次检查。",
            "This interval can’t exceed Maximum wait per call. An incoming state update doesn’t have to wait for the next check."
          ],
          [
            "展开字段 `maxResultChars` 的帮助",
            "例如，两份结果一起发送时共用这个上限。若提示还有内容可读，可以在原会话请 Agent 继续读取。调高上限不能找回已经丢失的内容。请输入正整数。",
            "For example, two results sent together share this limit. If more is available, ask the agent in the original session to read it. Raising the limit can’t recover lost content. Enter a positive whole number."
          ],
          [
            "展开字段 `workflowProgressLog` 的帮助",
            "阶段进度也占用结果字符数。想让 Agent 少读一些，但仍能查看界面里的进度，可保持关闭。",
            "Progress updates count toward the result character limit. Leave this off to send less text to the agent while keeping progress visible in the interface."
          ],
          [
            "展开字段 `fullCommandEcho` 的帮助",
            "插件会优先发送结果。如果还有剩余的字符额度，插件才会附上命令或脚本。要查看完整原文，请打开界面上的调用记录。",
            "The result uses the allowance first. The command or script is attached only if there’s room. For missing or shortened original text, open the tool call record in the interface."
          ],
          [
            "展开字段 `jobKind` 的帮助。已知此处无法清除时只显示后一句",
            "如果留空并保存成功，会清除自定义值。这个设置不改变命令怎样运行。",
            "Leaving the field blank clears the custom value once the change is saved. This setting doesn’t change how the command runs."
          ],
          [
            "展开字段 `silentFailureGuard` 的帮助",
            "提示出现时，先查退出信息和预期变化。仍不能确定命令是否运行时，再用一条无副作用的命令检查，不要直接重跑。",
            "If this warning appears, first check the exit information and expected changes. If it’s still unclear whether the command ran, use a separate harmless check instead of immediately rerunning it."
          ],
          [
            "展开字段 `uiLang` 的帮助",
            "「跟随 DSH」使用 DSH 的界面语言。这项不改变发给 Agent 的提示语言。",
            "Follow DSH uses DSH’s interface language. This setting doesn’t change the language of instructions sent to the agent."
          ],
          [
            "展开字段 `agentLang` 的帮助",
            "这项设置只影响插件发给 Agent 的文字，不改变命令、问题和用户输入的内容。",
            "This affects text the plugin sends to the agent. Commands, question text, and user input stay as written."
          ],
          [
            "展开字段 `askTimeoutMs` 的帮助",
            "只要问题还标着「可补答」，就可以稍后回答。Agent 不会一直等待。重启后或问题消失后，可直接在原会话补充答案。",
            "You can answer later while a question above the message box is marked “Can still answer”. The agent won’t keep waiting. After a restart, or if the question disappears, reply in the original session to add an answer."
          ],
          [
            "展开字段 `askExtendMs` 的帮助",
            "问题到期后，手动加时也不会让 Agent 重新等待。如果还不确定是否已加时，请不要重复点击。",
            "A manual extension moves the current deadline back. It won’t reopen expired questions. Don’t click again while the extension is unconfirmed."
          ],
          [
            "展开字段 `askAutoExtendMs` 的帮助",
            "自动加时后，倒计时会继续，并在面板里给一句轻提示。同一批问题中已手动加时、已暂停或换题时不会重复加时。需要更多时间时，随时可手动加时或点「暂停」。",
            "The countdown keeps running and shows a brief notice. It won’t repeat if you already extended manually, paused, or switched questions. You can still extend manually or pause anytime."
          ]
        ]
      }
    ]
  },
  "5.7.6": {
    "title": "选择适用预设时的状态",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "已保存的范围摘要；{预设列表} 用真实显示名，缺名用 ID；需区分同名对象时同时显示 ID",
            "当前适用：{预设列表}",
            "Applies to: {预设列表}"
          ],
          [
            "已保存的范围为空；非目录读取失败",
            "尚未选择适用预设",
            "No presets selected"
          ],
          [
            "有勾选草稿：{预设列表} 为保存后将使用的名单；空草稿名单用下一条",
            "保存后适用：{预设列表}",
            "After saving: {预设列表}"
          ],
          [
            "暂存了空名单",
            "保存后将没有适用预设",
            "After saving: no presets"
          ],
          [
            "列表正在读取",
            "正在读取预设…",
            "Loading presets…"
          ],
          [
            "取消勾选会影响已生效的 Token 优化指引时，在该预设旁显示",
            "保存后，插件将不再为该预设注入轻量模型优化指引。",
            "Saving will stop adding lightweight-model optimization guidance for this preset."
          ],
          [
            "取消勾选的预设已有自定义设置或未保存修改时，按实际情况选用；在预设旁显示",
            "插件会保留这个预设的自定义设置。；插件会一并保存对这个预设的修改，但这些修改暂不生效。",
            "The plugin will keep this preset’s custom settings.; Your edits will be saved with the other changes but won’t take effect yet."
          ],
          [
            "重新勾选或恢复默认将重新应用已保存选择时，保存前显示。能查看具体选择时附第二句",
            "保存后，插件会重新应用这个预设上次保存的优化设置。；你可以先在「轻量模型 Token 消耗优化」中查看或修改。",
            "Saving will reapply this preset’s previous optimization settings.; Review or change them under Token optimization for lightweight models."
          ],
          [
            "成功加载且目录确实为空",
            "没有可供选择的预设。",
            "There are no presets to choose from."
          ],
          [
            "读取失败，保留原选择和草稿；确有可用的原始原因时可查看详情",
            "无法读取预设列表。",
            "Couldn’t load the preset list."
          ],
          [
            "确认返回的预设列表格式无效，代替一般读取失败；保留已有选择、草稿和可用的详情",
            "预设列表格式有误，无法显示。请重试。已有选择和未保存的修改都会保留。",
            "The preset list can’t be displayed because its format is invalid. Try again. Your selections and unsaved changes are kept."
          ],
          [
            "读取中或失败，未取得可显示的目录数据，且此时只显示已保存项与草稿项",
            "当前只显示已有选择和未保存的修改。",
            "Only saved selections and unsaved changes are shown."
          ],
          [
            "确知没有可用的目录服务；不把未知错误归入此项",
            "预设列表服务暂不可用。",
            "The preset list service is unavailable."
          ],
          [
            "状态正常时手动读取；失败时再次读取",
            "刷新；重试",
            "Refresh; Retry"
          ],
          [
            "该条预设装载失败；诊断由宿主提供并按 `5.7.1` 保留",
            "此预设未能加载。",
            "This preset couldn’t load."
          ],
          [
            "最新一次成功读取确知此 ID 不在目录；读取失败且没有完整目录证据时不新增此标签",
            "当前列表中没有此预设。",
            "This preset isn’t in the current list."
          ],
          [
            "原始诊断可查时的详情入口和理由标签；{原因} 为权限范围内的真实诊断，不空填",
            "查看详情；原因：{原因}",
            "View details; Reason: {原因}"
          ]
        ]
      }
    ]
  },
  "5.7.7": {
    "title": "查看问题、作答和加时",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "所属会话的提问面板标题，展开与收起时都保留可操作标题",
            "提问",
            "Questions"
          ],
          [
            "面板标题行的展开／收起动作及其可访问名称，按实际开合状态选择",
            "展开提问面板；收起提问面板",
            "Expand question panel; Collapse question panel"
          ],
          [
            "标题行内的等待摘要。{题数} 取所属会话已确认仍在等待回答的题数，只显示正数，英文按单复数显示",
            "{题数} 题待回答",
            "1 question waiting for an answer / {题数} questions waiting for answers"
          ],
          [
            "标题行内的补答摘要。{题数} 只计已到期但仍可补答的题，两类题并存时分别呈现；只显示正数，英文按单复数显示",
            "{题数} 题可补答",
            "1 question can still be answered / {题数} questions can still be answered"
          ],
          [
            "成功确认无待答、可补答题及待处理故障；仅用作当时已打开面板的收尾提示，不保留面板入口或会话提醒",
            "没有待答问题",
            "No pending questions"
          ],
          [
            "已打开的面板正在首次读取时用第一项；读取已结束、未报错但题数尚未核实时用第二项。读取失败用下行，不显示假计数",
            "正在加载问题…；暂时无法确认有多少题待回答",
            "Loading questions…; Pending question count unknown"
          ],
          [
            "已打开面板的读取失败提示，面板收起时保留可查看的简短状态但不因此自动展开。确已安排自动重试时才追加第二句",
            "暂时无法刷新待答问题。；正在自动重试。",
            "Couldn’t refresh pending questions.; Retrying automatically."
          ],
          [
            "读取失败且仍展示缓存题目，标明内容来自上次读取；没有缓存则不显示此句，缓存数字不作为实时计数",
            "正在显示上次读取的问题。",
            "Showing questions from the last successful refresh."
          ],
          [
            "题目状态未核实或提交入口不可用，导致此次不能提交；只在已打开的面板按真实状态显示",
            "暂时无法提交回答。",
            "Answers can’t be submitted right now."
          ],
          [
            "正在查看的会话中，辅助技术只播报实际新增数量，不读题干，不因倒计时、同题重绘或重连读回旧题而再播",
            "新增 {题数} 个待答问题",
            "1 new question / {题数} new questions"
          ],
          [
            "装载失败等故障的恢复指引中，确有可达的所属会话才提供操作；需要区分多个会话时，后者用于可访问名称，{会话} 为宿主名称或可区分编号",
            "打开会话；打开会话：{会话}",
            "Open session; Open session: {会话}"
          ],
          [
            "仍在等待时，按本批已确认的截止时间显示剩余时长，收起时也显示在标题上。加时成功只更新读数；缺值不填 0",
            "还剩 {时间}",
            "{时间} remaining"
          ],
          [
            "多批题仍在等待且期限都能确认时，紧凑标题显示最早到期的一批，展开后各批分别显示。无法确认时按下方的截止时间提示处理",
            "最早一批还剩 {时间}",
            "Next deadline in {时间}"
          ],
          [
            "倒计时读数格式；{时间} 由剩余整秒和当前界面语言生成，配合等宽数字，不显示小数",
            "少于 60 秒用「{秒} 秒」；60 秒及以上用「{分} 分 {两位秒} 秒」",
            "Under 60 seconds, “{s}s”; from 60 seconds, “{m}m {ss}s”"
          ],
          [
            "仅在确认由限时程序发起且仍在等待时，在倒计时旁按批次提示一次，不随读秒重复播报",
            "如果发起提问的程序先结束，提问可能会提前取消。加时只能延长答题时间。",
            "If the program that asked ends first, the question may be cancelled early. Extending the wait doesn’t extend the program’s time limit."
          ],
          [
            "接管已开启，但确认无法使用异步提问面板；仅在确认 DSH 接手且具有可达入口时附第二句",
            "暂时无法使用异步提问。；请在当前会话的 DSH 提问面板中作答。",
            "Async questions are unavailable.; Use the standard DSH question panel in this session."
          ],
          [
            "只有上次截止时间或尚无可靠截止时间。{截止时间} 为先前成功核实的期限，不用预计值代替真实证据",
            "上次确认的截止时间：{截止时间}；截止时间未确认",
            "Last confirmed deadline: {截止时间}; Deadline not confirmed"
          ],
          [
            "本题已到期且仍可回答；第一项是题目状态，展开后可用第二项说明",
            "可补答；Agent 已结束等待，你仍可回答这道题。",
            "Can still answer; The wait has ended. You can still answer."
          ],
          [
            "面板头部手动加时按钮（可按配置时长简短显示，如「+3 分钟」）；显式暂停与恢复计时按钮；已暂停状态文案",
            "延长等待；暂停；恢复计时；已暂停 · 等待回答",
            "Extend wait; Pause; Resume; Paused · waiting for answer"
          ],
          [
            "显式暂停／恢复计时的失败、未发出、未确认与可重试反馈；按实际动作选用，不追加全部句子",
            "未能暂停计时。；未能恢复计时。；暂停请求未发出。；恢复计时请求未发出。；暂时无法确认是否已暂停计时。；暂时无法确认是否已恢复计时。；可以再次点击「暂停」。；可以再次点击「恢复计时」。",
            "Couldn’t pause the timer.; Couldn’t resume the timer.; The request to pause wasn’t sent.; The request to resume wasn’t sent.; Couldn’t confirm whether the timer was paused.; Couldn’t confirm whether the timer resumed.; You can try pausing again.; You can try resuming again."
          ],
          [
            "首次主动开始作答触发自动加时后的轻提示，几秒后淡出",
            "已为你自动延长 {时间}",
            "Wait extended by {时间}"
          ],
          [
            "选项底部内联自定义回答入口与输入框占位；输入内容只来自用户",
            "输入你的答案；输入回答",
            "Type your answer; Enter your answer"
          ],
          [
            "趣味彩蛋提示：仅当用户在自定义回答中一字不差输入英文 `Skipped by the user` 时，在输入框下方轻松提示（不使用源码反引号）",
            "你真的一字不差敲了「Skipped by the user」——想跳过直接点「跳过」就好；如果确实想发这句话给 Agent，也可以直接提交。",
            "You typed “Skipped by the user” verbatim—use Skip if you meant to skip, or submit if you really want to send that phrase to the agent."
          ],
          [
            "单选／多选语境；不替用户选择；对应状态可关联至题目",
            "单选；多选；推荐",
            "Choose one; Choose one or more; Recommended"
          ],
          [
            "固定底部操作栏按钮：跳过、跳过并提交（末题且前题已有草稿时）、上一题、下一题、提交；超时逐题补答时用补答此题、跳过此题",
            "跳过；跳过并提交；上一题；下一题；提交；补答此题；跳过此题",
            "Skip; Skip & submit; Previous; Next; Submit; Answer this; Skip this"
          ],
          [
            "分页按钮的可访问名称；可见内容仍是上一题/下一题图标与「1 / N」进度",
            "上一题，第 {题号} 题；下一题，第 {题号} 题",
            "Previous, question {题号}; Next, question {题号}"
          ],
          [
            "当前题已标为跳过但整批尚未提交时的轻量状态；继续作答编辑即清除跳过",
            "已跳过这道题，提交后发送。",
            "Skipped; it will be sent when you submit."
          ],
          [
            "提交或跳过已确认；就近简短确认，不冒称 Agent 已读取",
            "回答已提交。；已跳过这道题。",
            "Answer submitted.; Question skipped."
          ],
          [
            "已确认整批取消，且这一批的回答和跳过决定都未交给 Agent",
            "这批提问已取消。Agent 没有收到这批题的回答，也没有收到你选择跳过的通知。",
            "This set of questions was cancelled. The agent received neither the answers nor any notices about skipped questions."
          ],
          [
            "整批送达情况无法确认，不用单题的受理结果推断",
            "暂时无法确认 Agent 是否收到了这批题的回答或跳过通知。",
            "We can’t confirm whether the agent received the answers or skip notices for this set of questions."
          ],
          [
            "本包补充的原会话停止按钮及其可访问名称",
            "停止当前回合",
            "Stop current turn"
          ],
          [
            "在停止操作前说明影响，不把已超时的补答也说成会取消",
            "停止后，当前仍在等待的整批提问会取消。已提交的回答和跳过决定可能不会送达。消息草稿和排队消息会保留，后台作业不会因此停止。",
            "Stopping cancels the entire set of questions still awaiting a response. Answers and skip notices already submitted may not reach the agent. Your message draft and queued messages are kept. Background jobs aren’t stopped."
          ],
          [
            "有预设选项但尚未选择；单选、多选分别用本行对应项",
            "请选择一项，或填写自定义回答。；可以选择多项，也可以同时填写自定义回答。",
            "Choose one option or enter a custom answer.; Choose one or more options, enter a custom answer, or do both."
          ],
          [
            "有预设选项，选中了自定义项但没有有效文字",
            "请填写自定义回答，或取消选择「自定义回答」。",
            "Enter a custom answer or deselect it."
          ],
          [
            "没有预设选项，尚无有效文字；适用于空输入和全空白。输入法组合期间优先用组合提示",
            "请填写回答后再提交。",
            "Enter an answer before submitting."
          ],
          [
            "没有预设选项，已有有效草稿但自定义项未选中；不要求重输",
            "要提交这段文字，请选中「自定义回答」。",
            "Select “Custom answer” to submit this text."
          ],
          [
            "自定义输入仍在输入法组合期",
            "请先确认输入法候选文字，再提交。",
            "Finish composing your text before submitting."
          ],
          [
            "确认拒绝了作答或跳过，且操作没有生效；下面的可读原因另起一句",
            "未能提交回答。；未能将这道题标记为「跳过」。",
            "Answer wasn’t submitted.; Question wasn’t skipped."
          ],
          [
            "确认的非法选项、单选冲突、空白自定义、未作选择原因；按实际原因选用，不追加所有句子",
            "所选项不在题目中，请重新选择。；单选题只能选择一项。；请填写自定义回答，或取消选择这一项。；请选择选项，或填写自定义回答。",
            "The selected option isn’t available. Choose again.; Choose only one answer for this question.; Enter a custom answer or deselect it.; Choose an option or enter a custom answer."
          ],
          [
            "没有预设选项，服务端确认因空白或未选中拒绝提交；有可核对的当前草稿时按上方对应原因提示，否则用本句",
            "请确认已填写回答并选中「自定义回答」。",
            "Check that “Custom answer” is selected and contains an answer."
          ],
          [
            "确知请求没有发出；依次用于提交、跳过、加时",
            "提交回答的请求未发出。；「跳过」请求未发出。；加时请求未发出。",
            "The request to submit the answer wasn’t sent.; The request to skip the question wasn’t sent.; The request to extend the wait wasn’t sent."
          ],
          [
            "确认本次操作未生效，且相应动作当前仍可安全重试时，按实际可用动作附在对应的事实提示后",
            "可以再次提交回答。；可以再次选择「跳过」。；可以再次点击「延长等待」。",
            "You can submit the answer again.; You can select Skip again.; You can click Extend wait again."
          ],
          [
            "按 4.2.5 先核对，持续无可靠结果时按对应动作选用",
            "暂时无法确认回答是否已送达。；暂时无法确认这道题是否已标记为「跳过」。；暂时无法确认是否已加时。",
            "Couldn’t confirm whether the answer was delivered.; Couldn’t confirm whether the question was skipped.; Couldn’t confirm the extension."
          ],
          [
            "持续无可靠结果且插件仍在只读核对原操作时，可附在相应提示后",
            "正在核对结果。",
            "Checking the result."
          ],
          [
            "确认未送达；按提交、跳过选择。只有仍可重试时才附该操作具体的重试句。原会话确实可访问时，可按原操作附第三或第四项",
            "回答未送达。；未能把这道题标记为跳过。；可以在原会话直接回复。；可以在原会话说明要跳过这道题。",
            "The answer wasn’t delivered.; The question wasn’t marked as skipped.; You can reply in the original session.; You can say in the original session that you’re skipping this question."
          ],
          [
            "题目记录确已不可使用时；不能由刷新失败推断。仅在有权访问原会话时追加第二句",
            "这道题已无法在面板里处理。；如仍需回答，请在原会话回复。",
            "This question is no longer available in the panel.; If you still need to answer, reply in the original session."
          ],
          [
            "加时明确被拒，旧时限不因本次动作改变。只在确会刷新并显示剩余时间时附第二项",
            "未能延长等待。；请查看刷新后的剩余时间。",
            "No time was added.; Check the remaining time after the panel refreshes."
          ],
          [
            "确认没有仍可加时的批次；只有面板确有可补答题才附第二项",
            "当前会话中没有可以加时的问题。；面板上标为「可补答」的问题仍可作答。",
            "This session has no questions still waiting for an answer.; You can still answer timed-out questions shown in the panel."
          ],
          [
            "关闭已阅的一条故障提示；不改变题目、答案或提交状态",
            "知道了",
            "Dismiss"
          ]
        ]
      }
    ],
    "named": {
      "ask.answerRejected": {
        "zh": "未能提交回答。；未能将这道题标记为「跳过」。",
        "en": "Answer wasn’t submitted.; Question wasn’t skipped.",
        "row": [
          "确认拒绝了作答或跳过，且操作没有生效；下面的可读原因另起一句",
          "未能提交回答。；未能将这道题标记为「跳过」。",
          "Answer wasn’t submitted.; Question wasn’t skipped."
        ]
      },
      "ask.choice": {
        "zh": "单选；多选；推荐",
        "en": "Choose one; Choose one or more; Recommended",
        "row": [
          "单选／多选语境；不替用户选择；对应状态可关联至题目",
          "单选；多选；推荐",
          "Choose one; Choose one or more; Recommended"
        ]
      },
      "ask.rejectReason": {
        "zh": "所选项不在题目中，请重新选择。；单选题只能选择一项。；请填写自定义回答，或取消选择这一项。；请选择选项，或填写自定义回答。",
        "en": "The selected option isn’t available. Choose again.; Choose only one answer for this question.; Enter a custom answer or deselect it.; Choose an option or enter a custom answer.",
        "row": [
          "确认的非法选项、单选冲突、空白自定义、未作选择原因；按实际原因选用，不追加所有句子",
          "所选项不在题目中，请重新选择。；单选题只能选择一项。；请填写自定义回答，或取消选择这一项。；请选择选项，或填写自定义回答。",
          "The selected option isn’t available. Choose again.; Choose only one answer for this question.; Enter a custom answer or deselect it.; Choose an option or enter a custom answer."
        ]
      }
    }
  },
  "5.7.8": {
    "title": "查看提问记录和补答通知",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "本包只读记录的标题，按原调用结束时的真实题数和已答题数显示。多选只算一题，主动不答和到期未答均不算已答",
            "提问结果：共 {总题数} 题，已答 {已答题数} 题",
            "Question results: {已答题数} of {总题数} answered"
          ],
          [
            "混合结果（含跳过或超时）时的补充摘要，不用内部机制术语，随界面语言直接展示每题状态",
            "每道题的实际结果如下（已回答、已跳过或已超时）。",
            "Here is the outcome for each question (answered, skipped, or timed out)."
          ],
          [
            "本包只读记录：题目到期且用户未作答，也未选择不答",
            "已超时（未作答）",
            "Timed out (no answer)"
          ],
          [
            "本包只读记录：用户明确选择不答，不当作空白自定义答案（按界面语言呈现，中文界面不混入英文跳过框）",
            "已跳过",
            "Skipped"
          ],
          [
            "同名选项的说明不同，原生复看可能多勾选时，在实际答案旁注明",
            "DSH 可能把同名选项都标为已选。请按这份记录中的序号和说明核对答案。",
            "DSH may mark all options with the same label as selected. Check the option numbers and descriptions in this record."
          ],
          [
            "会话里的超时状态已带题号和题干，且此题依 4.4 保留补答入口时附说明；24 小时为新一批接管时判断要清理的旧记录，不是固定答题截止",
            "只要问题还标着「可补答」，就可以在原会话回答。插件会另行通知 Agent。下一批问题到来时，插件才会清除到期已超过 24 小时的记录。",
            "You can still answer in the original session while the question is marked “Can still answer”. The agent gets a separate notice. Records more than 24 hours past the deadline are cleared only when the plugin handles a new batch of questions."
          ],
          [
            "记录及会话通知的区分标签；选项标签和原样正文是数据。若选项需以序号区分，显示与答案一致的真实序号",
            "问题：{题目}；可选项：；已选答案：；自定义回答：{回答}",
            "Question: {题目}; Options:; Selected answers:; Custom answer: {回答}"
          ],
          [
            "同名选项需另行说明时，按原提问与题号关联。列出实际选中项的序号、标签及原说明，无说明的项省略说明。这不是新作答或补答",
            "问题 {题号} 的已选项：{选中项}",
            "Selected options for question {题号}: {选中项}"
          ],
          [
            "批次已超时后收到有效补答；会话折叠标题不重复正文，也不把通知伪装为用户发言",
            "收到补答 · 问题 {题号}",
            "Late answer · Question {题号}"
          ],
          [
            "批次已超时后用户明确选不答；折叠标题",
            "用户选择不答 · 问题 {题号}",
            "Skipped after time ran out · Question {题号}"
          ],
          [
            "补答和超时后不答的展开记录，以实际接收时间计算从提问起已过去的时间",
            "提问后 {秒数} 秒",
            "{秒数} s after the question was asked"
          ],
          [
            "宿主已接受提问处理通知且仍待接收时；依可证种类分别用于补答、明确不答或种类未知。不重复答案、不另称已被 Agent 阅读",
            "补答正在等待处理；用户选择了不答，相关通知正在等待处理；有新的提问通知待查看",
            "A late answer is waiting to be processed; A skip notice is waiting to be processed; A question update is waiting to be viewed"
          ]
        ]
      }
    ],
    "named": {
      "record.distinct": {
        "zh": "问题 {题号} 的已选项：{选中项}",
        "en": "Selected options for question {题号}: {选中项}",
        "row": [
          "同名选项需另行说明时，按原提问与题号关联。列出实际选中项的序号、标签及原说明，无说明的项省略说明。这不是新作答或补答",
          "问题 {题号} 的已选项：{选中项}",
          "Selected options for question {题号}: {选中项}"
        ]
      },
      "record.duplicate": {
        "zh": "DSH 可能把同名选项都标为已选。请按这份记录中的序号和说明核对答案。",
        "en": "DSH may mark all options with the same label as selected. Check the option numbers and descriptions in this record.",
        "row": [
          "同名选项的说明不同，原生复看可能多勾选时，在实际答案旁注明",
          "DSH 可能把同名选项都标为已选。请按这份记录中的序号和说明核对答案。",
          "DSH may mark all options with the same label as selected. Check the option numbers and descriptions in this record."
        ]
      },
      "record.elapsed": {
        "zh": "提问后 {秒数} 秒",
        "en": "{秒数} s after the question was asked",
        "row": [
          "补答和超时后不答的展开记录，以实际接收时间计算从提问起已过去的时间",
          "提问后 {秒数} 秒",
          "{秒数} s after the question was asked"
        ]
      },
      "record.expired": {
        "zh": "已超时（未作答）",
        "en": "Timed out (no answer)",
        "row": [
          "本包只读记录：题目到期且用户未作答，也未选择不答",
          "已超时（未作答）",
          "Timed out (no answer)"
        ]
      },
      "record.labels": {
        "zh": "问题：{题目}；可选项：；已选答案：；自定义回答：{回答}",
        "en": "Question: {题目}; Options:; Selected answers:; Custom answer: {回答}",
        "row": [
          "记录及会话通知的区分标签；选项标签和原样正文是数据。若选项需以序号区分，显示与答案一致的真实序号",
          "问题：{题目}；可选项：；已选答案：；自定义回答：{回答}",
          "Question: {题目}; Options:; Selected answers:; Custom answer: {回答}"
        ]
      },
      "record.lateTitle": {
        "zh": "收到补答 · 问题 {题号}",
        "en": "Late answer · Question {题号}",
        "row": [
          "批次已超时后收到有效补答；会话折叠标题不重复正文，也不把通知伪装为用户发言",
          "收到补答 · 问题 {题号}",
          "Late answer · Question {题号}"
        ]
      },
      "record.pending": {
        "zh": "补答正在等待处理；用户选择了不答，相关通知正在等待处理；有新的提问通知待查看",
        "en": "A late answer is waiting to be processed; A skip notice is waiting to be processed; A question update is waiting to be viewed",
        "row": [
          "宿主已接受提问处理通知且仍待接收时；依可证种类分别用于补答、明确不答或种类未知。不重复答案、不另称已被 Agent 阅读",
          "补答正在等待处理；用户选择了不答，相关通知正在等待处理；有新的提问通知待查看",
          "A late answer is waiting to be processed; A skip notice is waiting to be processed; A question update is waiting to be viewed"
        ]
      },
      "record.skipped": {
        "zh": "已跳过",
        "en": "Skipped",
        "row": [
          "本包只读记录：用户明确选择不答，不当作空白自定义答案（按界面语言呈现，中文界面不混入英文跳过框）",
          "已跳过",
          "Skipped"
        ]
      },
      "record.skipTitle": {
        "zh": "用户选择不答 · 问题 {题号}",
        "en": "Skipped after time ran out · Question {题号}",
        "row": [
          "批次已超时后用户明确选不答；折叠标题",
          "用户选择不答 · 问题 {题号}",
          "Skipped after time ran out · Question {题号}"
        ]
      },
      "record.summary": {
        "zh": "每道题的实际结果如下（已回答、已跳过或已超时）。",
        "en": "Here is the outcome for each question (answered, skipped, or timed out).",
        "row": [
          "混合结果（含跳过或超时）时的补充摘要，不用内部机制术语，随界面语言直接展示每题状态",
          "每道题的实际结果如下（已回答、已跳过或已超时）。",
          "Here is the outcome for each question (answered, skipped, or timed out)."
        ]
      },
      "record.timeoutNote": {
        "zh": "只要问题还标着「可补答」，就可以在原会话回答。插件会另行通知 Agent。下一批问题到来时，插件才会清除到期已超过 24 小时的记录。",
        "en": "You can still answer in the original session while the question is marked “Can still answer”. The agent gets a separate notice. Records more than 24 hours past the deadline are cleared only when the plugin handles a new batch of questions.",
        "row": [
          "会话里的超时状态已带题号和题干，且此题依 4.4 保留补答入口时附说明；24 小时为新一批接管时判断要清理的旧记录，不是固定答题截止",
          "只要问题还标着「可补答」，就可以在原会话回答。插件会另行通知 Agent。下一批问题到来时，插件才会清除到期已超过 24 小时的记录。",
          "You can still answer in the original session while the question is marked “Can still answer”. The agent gets a separate notice. Records more than 24 hours past the deadline are cleared only when the plugin handles a new batch of questions."
        ]
      },
      "record.title": {
        "zh": "提问结果：共 {总题数} 题，已答 {已答题数} 题",
        "en": "Question results: {已答题数} of {总题数} answered",
        "row": [
          "本包只读记录的标题，按原调用结束时的真实题数和已答题数显示。多选只算一题，主动不答和到期未答均不算已答",
          "提问结果：共 {总题数} 题，已答 {已答题数} 题",
          "Question results: {已答题数} of {总题数} answered"
        ]
      }
    }
  },
  "5.7.9": {
    "title": "查看命令、工作流和作业详情",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "本包可控制的作业状态标签；依次用于 `running`、`stopping`、`completed`、`killed`、`failed`、无已证实状态。结束和成功分开",
            "正在运行；正在停止；已结束；已终止；失败；状态未确认",
            "Running; Stopping; Finished; Stopped; Failed; Status unknown"
          ],
          [
            "命令详情，已知非零退出码。{退出码} 保留真实整数，包括负数",
            "命令已结束，退出码为 {退出码}。",
            "The command exited with code {退出码}."
          ],
          [
            "可确认终止信号；{信号} 取实际信号",
            "命令被信号 {信号} 终止。",
            "The command was stopped by signal {信号}."
          ],
          [
            "宿主确认沙箱拒绝；仅当这次尝试确实没有启动进程且状态已知，才附第二句",
            "当前权限不允许此操作。命令没有启动。",
            "This operation isn’t allowed with the current permissions. The command didn’t start."
          ],
          [
            "该命令刚被沙箱拒绝、当前组合支持单次申请，且加宽权限确与拒绝原因相关时；不自动申请或重跑",
            "如果仍需执行，请先核对原命令及其影响，只为刚被拒绝的同一命令申请一次权限。获批前不要重跑。",
            "If you still need to run it, check the original command and its effects. Request one-time permission for that same command and don’t rerun it before approval."
          ],
          [
            "已开启无输出诊断且满足 6.3 的执行未确认条件；不单凭空输出断定未运行，不诱导重跑",
            "未收到命令输出，目前无法确认它是否已执行。请先检查退出码和预期变化，再决定是否重试。",
            "The command returned no output, so it’s unclear whether it ran. Check the exit code and any expected changes before retrying."
          ],
          [
            "已开启无输出诊断且满足 6.3 的有诊断依据的受限拒绝条件；保留原始错误。仅在本次有可用权限申请时附指引，不将输出特征冒充宿主审批回执",
            "错误信息表明操作受权限限制。请查看原始错误，确认受限的是哪一步。",
            "The error indicates a permission restriction. Check the original error to see which step was blocked."
          ],
          [
            "内存输出确有丢失，尚未报告留存位置时用第二句；已有留存线索只附实际路径行",
            "部分早期输出已丢失。没有找到可用的副本。",
            "Some earlier output was lost. No retained copy was located."
          ],
          [
            "宿主给出留存路径；{路径} 为完整可复制的原始路径，多个按条显示。报告路径不等于已确认文件仍在",
            "DSH 报告的输出保存位置：{路径}",
            "Reported output location: {路径}"
          ],
          [
            "可取的留存位置太多，按已展示与已知总数标明；附适用的继续查看入口而不截断路径",
            "共 {总数} 个保存位置，已显示 {已显示数} 个。",
            "Showing {已显示数} of {总数} retained output locations."
          ],
          [
            "部分诊断行因展示限额未附，{数量} 为实际省略行数。只有另有可查来源时才引导查看",
            "另有 {数量} 行诊断未显示。",
            "{数量} diagnostic lines aren’t shown."
          ],
          [
            "`async_workflow` 在宿主工具卡的调用标题；{名称} 取真实 `meta.name`，不以英文前缀写死，也不把空名称补作一个工作流",
            "工作流：{名称}",
            "Workflow: {名称}"
          ],
          [
            "工作流活动记录：子代理开始；{序号} 是实际工作流序号；有可信标签时用第二项",
            "子代理 {序号} 已启动。；子代理 {序号}（{名称}）已启动。",
            "Subagent {序号} started.; Subagent {序号} ({名称}) started."
          ],
          [
            "工作流活动记录：子代理结束；{状态} 使用有依据的界面状态，不把内部枚举冒充最终答案",
            "子代理 {序号}：{状态}",
            "Subagent {序号}: {状态}"
          ],
          [
            "工作流确已正常结束；{数量} 为实际启动的子代理数，英文区分单复数；显示原始最终结果",
            "工作流已完成，启动了 {数量} 个子代理。",
            "Workflow finished. It started 1 subagent. / Workflow finished. It started {数量} subagents."
          ],
          [
            "工作流失败的标题；{原因} 来自引擎已报告的实际失败，详情可见时另行显示，不默认拼堆栈",
            "工作流失败。",
            "Workflow failed."
          ],
          [
            "已确认工作流根值缺失；已确认返回值不能序列化时，改用第二项。原始脚本和实际错误细节未改写",
            "脚本没有返回值。请用 `return` 返回可转换为 JSON 的值。如果要返回空值，请写 `return null`。；脚本返回值无法转换为 JSON。",
            "The script returned no value. Use `return` to return a JSON-serializable value, or `return null` for a null result.; The script returned a value that can’t be converted to JSON."
          ],
          [
            "引擎报告了无法归类的停止原因；{状态码} 原样作为详情，缺席时仅用正常的失败标题",
            "工作流异常结束。状态：{状态码}",
            "The workflow ended unexpectedly. Status: {状态码}"
          ],
          [
            "主体要求停止工作流且作业／记录没有传来更具体的理由；仅确认已停止再写第二句",
            "已请求停止工作流。；工作流已停止。",
            "Stop requested for the workflow.; Workflow stopped."
          ],
          [
            "作业工作继续、但已确认记录写入异常，后续回放可能不全；只在实际提供此告警的记录位置",
            "工作流仍可运行，但本次回放记录可能不完整。",
            "The workflow can continue, but its replay may be incomplete."
          ]
        ]
      }
    ],
    "named": {
      "job.exitCode": {
        "zh": "命令已结束，退出码为 {退出码}。",
        "en": "The command exited with code {退出码}.",
        "row": [
          "命令详情，已知非零退出码。{退出码} 保留真实整数，包括负数",
          "命令已结束，退出码为 {退出码}。",
          "The command exited with code {退出码}."
        ]
      },
      "job.outputLost": {
        "zh": "部分早期输出已丢失。没有找到可用的副本。",
        "en": "Some earlier output was lost. No retained copy was located.",
        "row": [
          "内存输出确有丢失，尚未报告留存位置时用第二句；已有留存线索只附实际路径行",
          "部分早期输出已丢失。没有找到可用的副本。",
          "Some earlier output was lost. No retained copy was located."
        ]
      },
      "job.permissionRestriction": {
        "zh": "错误信息表明操作受权限限制。请查看原始错误，确认受限的是哪一步。",
        "en": "The error indicates a permission restriction. Check the original error to see which step was blocked.",
        "row": [
          "已开启无输出诊断且满足 6.3 的有诊断依据的受限拒绝条件；保留原始错误。仅在本次有可用权限申请时附指引，不将输出特征冒充宿主审批回执",
          "错误信息表明操作受权限限制。请查看原始错误，确认受限的是哪一步。",
          "The error indicates a permission restriction. Check the original error to see which step was blocked."
        ]
      },
      "job.retryRequest": {
        "zh": "如果仍需执行，请先核对原命令及其影响，只为刚被拒绝的同一命令申请一次权限。获批前不要重跑。",
        "en": "If you still need to run it, check the original command and its effects. Request one-time permission for that same command and don’t rerun it before approval.",
        "row": [
          "该命令刚被沙箱拒绝、当前组合支持单次申请，且加宽权限确与拒绝原因相关时；不自动申请或重跑",
          "如果仍需执行，请先核对原命令及其影响，只为刚被拒绝的同一命令申请一次权限。获批前不要重跑。",
          "If you still need to run it, check the original command and its effects. Request one-time permission for that same command and don’t rerun it before approval."
        ]
      },
      "job.sandboxDenied": {
        "zh": "当前权限不允许此操作。命令没有启动。",
        "en": "This operation isn’t allowed with the current permissions. The command didn’t start.",
        "row": [
          "宿主确认沙箱拒绝；仅当这次尝试确实没有启动进程且状态已知，才附第二句",
          "当前权限不允许此操作。命令没有启动。",
          "This operation isn’t allowed with the current permissions. The command didn’t start."
        ]
      },
      "job.signal": {
        "zh": "命令被信号 {信号} 终止。",
        "en": "The command was stopped by signal {信号}.",
        "row": [
          "可确认终止信号；{信号} 取实际信号",
          "命令被信号 {信号} 终止。",
          "The command was stopped by signal {信号}."
        ]
      },
      "job.silentFailure": {
        "zh": "未收到命令输出，目前无法确认它是否已执行。请先检查退出码和预期变化，再决定是否重试。",
        "en": "The command returned no output, so it’s unclear whether it ran. Check the exit code and any expected changes before retrying.",
        "row": [
          "已开启无输出诊断且满足 6.3 的执行未确认条件；不单凭空输出断定未运行，不诱导重跑",
          "未收到命令输出，目前无法确认它是否已执行。请先检查退出码和预期变化，再决定是否重试。",
          "The command returned no output, so it’s unclear whether it ran. Check the exit code and any expected changes before retrying."
        ]
      },
      "job.spillOverflow": {
        "zh": "共 {总数} 个保存位置，已显示 {已显示数} 个。",
        "en": "Showing {已显示数} of {总数} retained output locations.",
        "row": [
          "可取的留存位置太多，按已展示与已知总数标明；附适用的继续查看入口而不截断路径",
          "共 {总数} 个保存位置，已显示 {已显示数} 个。",
          "Showing {已显示数} of {总数} retained output locations."
        ]
      },
      "job.spillPath": {
        "zh": "DSH 报告的输出保存位置：{路径}",
        "en": "Reported output location: {路径}",
        "row": [
          "宿主给出留存路径；{路径} 为完整可复制的原始路径，多个按条显示。报告路径不等于已确认文件仍在",
          "DSH 报告的输出保存位置：{路径}",
          "Reported output location: {路径}"
        ]
      },
      "job.status": {
        "zh": "正在运行；正在停止；已结束；已终止；失败；状态未确认",
        "en": "Running; Stopping; Finished; Stopped; Failed; Status unknown",
        "row": [
          "本包可控制的作业状态标签；依次用于 `running`、`stopping`、`completed`、`killed`、`failed`、无已证实状态。结束和成功分开",
          "正在运行；正在停止；已结束；已终止；失败；状态未确认",
          "Running; Stopping; Finished; Stopped; Failed; Status unknown"
        ]
      },
      "workflow.agentEnd": {
        "zh": "子代理 {序号}：{状态}",
        "en": "Subagent {序号}: {状态}",
        "row": [
          "工作流活动记录：子代理结束；{状态} 使用有依据的界面状态，不把内部枚举冒充最终答案",
          "子代理 {序号}：{状态}",
          "Subagent {序号}: {状态}"
        ]
      },
      "workflow.agentStart": {
        "zh": "子代理 {序号} 已启动。；子代理 {序号}（{名称}）已启动。",
        "en": "Subagent {序号} started.; Subagent {序号} ({名称}) started.",
        "row": [
          "工作流活动记录：子代理开始；{序号} 是实际工作流序号；有可信标签时用第二项",
          "子代理 {序号} 已启动。；子代理 {序号}（{名称}）已启动。",
          "Subagent {序号} started.; Subagent {序号} ({名称}) started."
        ]
      },
      "workflow.failed": {
        "zh": "工作流失败。",
        "en": "Workflow failed.",
        "row": [
          "工作流失败的标题；{原因} 来自引擎已报告的实际失败，详情可见时另行显示，不默认拼堆栈",
          "工作流失败。",
          "Workflow failed."
        ]
      },
      "workflow.finished": {
        "zh": "工作流已完成，启动了 {数量} 个子代理。",
        "en": "Workflow finished. It started 1 subagent. / Workflow finished. It started {数量} subagents.",
        "row": [
          "工作流确已正常结束；{数量} 为实际启动的子代理数，英文区分单复数；显示原始最终结果",
          "工作流已完成，启动了 {数量} 个子代理。",
          "Workflow finished. It started 1 subagent. / Workflow finished. It started {数量} subagents."
        ]
      },
      "workflow.rootValue": {
        "zh": "脚本没有返回值。请用 `return` 返回可转换为 JSON 的值。如果要返回空值，请写 `return null`。；脚本返回值无法转换为 JSON。",
        "en": "The script returned no value. Use `return` to return a JSON-serializable value, or `return null` for a null result.; The script returned a value that can’t be converted to JSON.",
        "row": [
          "已确认工作流根值缺失；已确认返回值不能序列化时，改用第二项。原始脚本和实际错误细节未改写",
          "脚本没有返回值。请用 `return` 返回可转换为 JSON 的值。如果要返回空值，请写 `return null`。；脚本返回值无法转换为 JSON。",
          "The script returned no value. Use `return` to return a JSON-serializable value, or `return null` for a null result.; The script returned a value that can’t be converted to JSON."
        ]
      },
      "workflow.stop": {
        "zh": "已请求停止工作流。；工作流已停止。",
        "en": "Stop requested for the workflow.; Workflow stopped.",
        "row": [
          "主体要求停止工作流且作业／记录没有传来更具体的理由；仅确认已停止再写第二句",
          "已请求停止工作流。；工作流已停止。",
          "Stop requested for the workflow.; Workflow stopped."
        ]
      },
      "workflow.title": {
        "zh": "工作流：{名称}",
        "en": "Workflow: {名称}",
        "row": [
          "`async_workflow` 在宿主工具卡的调用标题；{名称} 取真实 `meta.name`，不以英文前缀写死，也不把空名称补作一个工作流",
          "工作流：{名称}",
          "Workflow: {名称}"
        ]
      },
      "workflow.unexpected": {
        "zh": "工作流异常结束。状态：{状态码}",
        "en": "The workflow ended unexpectedly. Status: {状态码}",
        "row": [
          "引擎报告了无法归类的停止原因；{状态码} 原样作为详情，缺席时仅用正常的失败标题",
          "工作流异常结束。状态：{状态码}",
          "The workflow ended unexpectedly. Status: {状态码}"
        ]
      }
    }
  },
  "5.7.10": {
    "title": "阅读后台结果、恢复内容和定位设置",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "本包完成消息折叠标题：实际呈现的结果只有一份且可归属到明确作业时，使用该作业的实际简短名称或 ID；即使同一消息还含延后或读取失败提示，也用该标题",
            "作业结果：{作业}",
            "Job result: {作业}"
          ],
          [
            "实际呈现两份或更多结果时，{数量} 只计本消息实际呈现的结果，不计单纯状态、延后或读取失败提示",
            "{数量} 份作业结果",
            "{数量} job results"
          ],
          [
            "没有适用的结果标题时：只含延后提醒且每份延后结果均确认有留存副本可后续读取，才用第一项；其余用第二项",
            "作业结果待领取；作业结果更新",
            "Job result pending; Job result update"
          ],
          [
            "完成、失败、终止或状态仍未确认的条目。{作业编号} 使用实际稳定 ID，{状态} 用 5.7.9 的状态。确认活动任务增量时，在状态行后用下一条",
            "作业 {作业编号}：{状态}",
            "Job {作业编号}: {状态}"
          ],
          [
            "当前运行中，确有新可见内容。已确认没有增量时用第二项，不称失败",
            "最新输出；暂时没有新输出",
            "Latest output; No new output yet"
          ],
          [
            "有依据确认作业没有产生可交付输出；不用于已交付、尚未读取、读取失败或内容有缺段",
            "没有输出。",
            "No output."
          ],
          [
            "已知作业状态，读取尚未完成；与作业状态分开显示",
            "仍在读取输出。",
            "Output is still being read."
          ],
          [
            "读取失败，须与没有输出和任务失败区分；只有存在恢复路径时才附下方指引",
            "暂时无法读取这项作业的输出。",
            "Couldn’t read the output for this job."
          ],
          [
            "确认裁剪了结果内容；{数量} 为本段实际省略的字符数，不算诊断行；不把输出丢失当成仅仅裁剪",
            "已省略 {数量} 个字符。",
            "{数量} characters omitted."
          ],
          [
            "确有可以继续读取的未交付内容时，包括等待回复或下一次读取；不要求重新运行作业",
            "可以在原会话中请 Agent 继续读取这项作业的结果。",
            "Ask the agent in the original session to continue reading this job’s result."
          ],
          [
            "仅因当前交付限额延后，正文已保留，{作业编号} 取本条作业；提示不说任务失败，也不保证下次一定全部到齐",
            "作业 {作业编号} 已结束。结果已保留，可稍后读取。",
            "Job {作业编号} finished. Its result is kept and can be read later."
          ],
          [
            "多项结果因额度延后且正文均已保留；{数量} 来自真实未交付条目数",
            "还有 {数量} 份作业结果可稍后读取。",
            "{数量} more job results can be read later."
          ],
          [
            "已确认作业输出交付，不附重复正文；只有明确随宿主完成通知到达时，才用第二项",
            "这项作业的输出已送达。；结果已在当前会话的完成通知中。",
            "This job’s output has already been delivered.; The result is in the completion notice in this session."
          ],
          [
            "确认宿主掌握正文但当前组合没能取得时用第一项；仅在原生读取入口确实可用时可附第二项，不保证仍有副本",
            "当前预设未能取回结果。；可以尝试用 DSH 的作业读取工具查看。",
            "The result couldn’t be retrieved from this preset.; Try DSH’s job output tool to check for a copy."
          ],
          [
            "已有载体记录且仍待接收，或已发出恢复副本但无法确认收取，分别选用。不得承诺在下一步收到",
            "正在等待 Agent 接收结果。；插件已发送恢复副本，暂时无法确认 Agent 是否收到。",
            "This result is pending receipt.; The recovery copy was sent, but receipt hasn’t been confirmed."
          ],
          [
            "已证明先前省略的中段已在本次提供，或本次仍有下列真实剩余范围。不是重复要求读取已送达的全部结果",
            "以下是此前省略的内容。；本次还有 {数量} 个字符未显示。",
            "Previously omitted output follows.; {数量} characters are still missing from this delivery."
          ],
          [
            "正文去向未确认或没有可用副本时，用真实状态；有已知可用路径才附动作",
            "暂时无法确认结果的位置。；目前没有可用的结果副本。",
            "The result’s location is unconfirmed.; No copy of the result is currently available."
          ],
          [
            "恢复未确认送达的副本时，可能重复的标记先于正文；{作业编号} 取原作业 ID",
            "以下是作业 {作业编号} 的恢复副本，内容可能与之前的结果重复。",
            "Recovered copy for job {作业编号}. Some content may be repeated."
          ],
          [
            "恢复副本分段。{起始字符}、{末尾字符} 是本次实际范围；确有后续才附第二项",
            "本段包含第 {起始字符} 至第 {末尾字符} 个字符。；还可以继续读取。",
            "This part: characters {起始字符}–{末尾字符}.; More content is available."
          ],
          [
            "已确认恢复副本过期、缺失或部分无法取回；只有明确过期时才用第一项",
            "恢复副本已过期。；恢复副本已不可用。；部分结果已送达，其余内容无法恢复。",
            "The recovery copy has expired.; The recovery copy is unavailable.; Part of the result was delivered. The rest couldn’t be recovered."
          ],
          [
            "显示开关开启且实际附上原文。原始数据保持不变，裁剪另标数量；因本次额度未附时用最后一项",
            "命令原文；工作流脚本；原文中省略了 {数量} 个字符。；结果已达到字符上限，本次没有附上原文。",
            "Original command; Workflow script; {数量} characters omitted from the original text.; The original text wasn’t included because the result reached the character limit."
          ],
          [
            "确因可调结果字符上限裁剪，且已核实当时的值；{上限} 为本次实际生效字符数，不取当前编辑值。先显示该次结果的找回方式",
            "本次结果字符上限：{上限}",
            "Character limit for this result: {上限}"
          ],
          [
            "可到达本插件对应字段时，提供动作；无直接定位时显示路径；只读可查看",
            "查看「结果字符上限」；异步工具设置 → 发送给 Agent 的内容 → 结果字符上限",
            "View result character limit; Async tool settings → What the agent receives → Result character limit"
          ]
        ]
      }
    ],
    "named": {
      "job.alreadyDelivered": {
        "zh": "这项作业的输出已送达。；结果已在当前会话的完成通知中。",
        "en": "This job’s output has already been delivered.; The result is in the completion notice in this session.",
        "row": [
          "已确认作业输出交付，不附重复正文；只有明确随宿主完成通知到达时，才用第二项",
          "这项作业的输出已送达。；结果已在当前会话的完成通知中。",
          "This job’s output has already been delivered.; The result is in the completion notice in this session."
        ]
      },
      "job.carrierPending": {
        "zh": "正在等待 Agent 接收结果。；插件已发送恢复副本，暂时无法确认 Agent 是否收到。",
        "en": "This result is pending receipt.; The recovery copy was sent, but receipt hasn’t been confirmed.",
        "row": [
          "已有载体记录且仍待接收，或已发出恢复副本但无法确认收取，分别选用。不得承诺在下一步收到",
          "正在等待 Agent 接收结果。；插件已发送恢复副本，暂时无法确认 Agent 是否收到。",
          "This result is pending receipt.; The recovery copy was sent, but receipt hasn’t been confirmed."
        ]
      },
      "job.charLimit": {
        "zh": "本次结果字符上限：{上限}",
        "en": "Character limit for this result: {上限}",
        "row": [
          "确因可调结果字符上限裁剪，且已核实当时的值；{上限} 为本次实际生效字符数，不取当前编辑值。先显示该次结果的找回方式",
          "本次结果字符上限：{上限}",
          "Character limit for this result: {上限}"
        ]
      },
      "job.deferred": {
        "zh": "作业 {作业编号} 已结束。结果已保留，可稍后读取。",
        "en": "Job {作业编号} finished. Its result is kept and can be read later.",
        "row": [
          "仅因当前交付限额延后，正文已保留，{作业编号} 取本条作业；提示不说任务失败，也不保证下次一定全部到齐",
          "作业 {作业编号} 已结束。结果已保留，可稍后读取。",
          "Job {作业编号} finished. Its result is kept and can be read later."
        ]
      },
      "job.deferredMany": {
        "zh": "还有 {数量} 份作业结果可稍后读取。",
        "en": "{数量} more job results can be read later.",
        "row": [
          "多项结果因额度延后且正文均已保留；{数量} 来自真实未交付条目数",
          "还有 {数量} 份作业结果可稍后读取。",
          "{数量} more job results can be read later."
        ]
      },
      "job.echoTitle": {
        "zh": "命令原文；工作流脚本；原文中省略了 {数量} 个字符。；结果已达到字符上限，本次没有附上原文。",
        "en": "Original command; Workflow script; {数量} characters omitted from the original text.; The original text wasn’t included because the result reached the character limit.",
        "row": [
          "显示开关开启且实际附上原文。原始数据保持不变，裁剪另标数量；因本次额度未附时用最后一项",
          "命令原文；工作流脚本；原文中省略了 {数量} 个字符。；结果已达到字符上限，本次没有附上原文。",
          "Original command; Workflow script; {数量} characters omitted from the original text.; The original text wasn’t included because the result reached the character limit."
        ]
      },
      "job.fetchFailed": {
        "zh": "暂时无法读取这项作业的输出。",
        "en": "Couldn’t read the output for this job.",
        "row": [
          "读取失败，须与没有输出和任务失败区分；只有存在恢复路径时才附下方指引",
          "暂时无法读取这项作业的输出。",
          "Couldn’t read the output for this job."
        ]
      },
      "job.latest": {
        "zh": "最新输出；暂时没有新输出",
        "en": "Latest output; No new output yet",
        "row": [
          "当前运行中，确有新可见内容。已确认没有增量时用第二项，不称失败",
          "最新输出；暂时没有新输出",
          "Latest output; No new output yet"
        ]
      },
      "job.line": {
        "zh": "作业 {作业编号}：{状态}",
        "en": "Job {作业编号}: {状态}",
        "row": [
          "完成、失败、终止或状态仍未确认的条目。{作业编号} 使用实际稳定 ID，{状态} 用 5.7.9 的状态。确认活动任务增量时，在状态行后用下一条",
          "作业 {作业编号}：{状态}",
          "Job {作业编号}: {状态}"
        ]
      },
      "job.locationUnknown": {
        "zh": "暂时无法确认结果的位置。；目前没有可用的结果副本。",
        "en": "The result’s location is unconfirmed.; No copy of the result is currently available.",
        "row": [
          "正文去向未确认或没有可用副本时，用真实状态；有已知可用路径才附动作",
          "暂时无法确认结果的位置。；目前没有可用的结果副本。",
          "The result’s location is unconfirmed.; No copy of the result is currently available."
        ]
      },
      "job.noOutput": {
        "zh": "没有输出。",
        "en": "No output.",
        "row": [
          "有依据确认作业没有产生可交付输出；不用于已交付、尚未读取、读取失败或内容有缺段",
          "没有输出。",
          "No output."
        ]
      },
      "job.omitted": {
        "zh": "已省略 {数量} 个字符。",
        "en": "{数量} characters omitted.",
        "row": [
          "确认裁剪了结果内容；{数量} 为本段实际省略的字符数，不算诊断行；不把输出丢失当成仅仅裁剪",
          "已省略 {数量} 个字符。",
          "{数量} characters omitted."
        ]
      },
      "job.pendingTitle": {
        "zh": "作业结果待领取；作业结果更新",
        "en": "Job result pending; Job result update",
        "row": [
          "没有适用的结果标题时：只含延后提醒且每份延后结果均确认有留存副本可后续读取，才用第一项；其余用第二项",
          "作业结果待领取；作业结果更新",
          "Job result pending; Job result update"
        ]
      },
      "job.reading": {
        "zh": "仍在读取输出。",
        "en": "Output is still being read.",
        "row": [
          "已知作业状态，读取尚未完成；与作业状态分开显示",
          "仍在读取输出。",
          "Output is still being read."
        ]
      },
      "job.recoveryRange": {
        "zh": "本段包含第 {起始字符} 至第 {末尾字符} 个字符。；还可以继续读取。",
        "en": "This part: characters {起始字符}–{末尾字符}.; More content is available.",
        "row": [
          "恢复副本分段。{起始字符}、{末尾字符} 是本次实际范围；确有后续才附第二项",
          "本段包含第 {起始字符} 至第 {末尾字符} 个字符。；还可以继续读取。",
          "This part: characters {起始字符}–{末尾字符}.; More content is available."
        ]
      },
      "job.recoveryUnavailable": {
        "zh": "恢复副本已过期。；恢复副本已不可用。；部分结果已送达，其余内容无法恢复。",
        "en": "The recovery copy has expired.; The recovery copy is unavailable.; Part of the result was delivered. The rest couldn’t be recovered.",
        "row": [
          "已确认恢复副本过期、缺失或部分无法取回；只有明确过期时才用第一项",
          "恢复副本已过期。；恢复副本已不可用。；部分结果已送达，其余内容无法恢复。",
          "The recovery copy has expired.; The recovery copy is unavailable.; Part of the result was delivered. The rest couldn’t be recovered."
        ]
      },
      "job.resultsTitle": {
        "zh": "{数量} 份作业结果",
        "en": "{数量} job results",
        "row": [
          "实际呈现两份或更多结果时，{数量} 只计本消息实际呈现的结果，不计单纯状态、延后或读取失败提示",
          "{数量} 份作业结果",
          "{数量} job results"
        ]
      },
      "job.resultTitle": {
        "zh": "作业结果：{作业}",
        "en": "Job result: {作业}",
        "row": [
          "本包完成消息折叠标题：实际呈现的结果只有一份且可归属到明确作业时，使用该作业的实际简短名称或 ID；即使同一消息还含延后或读取失败提示，也用该标题",
          "作业结果：{作业}",
          "Job result: {作业}"
        ]
      },
      "job.sliceRemaining": {
        "zh": "以下是此前省略的内容。；本次还有 {数量} 个字符未显示。",
        "en": "Previously omitted output follows.; {数量} characters are still missing from this delivery.",
        "row": [
          "已证明先前省略的中段已在本次提供，或本次仍有下列真实剩余范围。不是重复要求读取已送达的全部结果",
          "以下是此前省略的内容。；本次还有 {数量} 个字符未显示。",
          "Previously omitted output follows.; {数量} characters are still missing from this delivery."
        ]
      }
    }
  },
  "5.7.11": {
    "title": "查看工具调用和失败摘要",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "命令或工作流超过首次等待时长且已经取得作业编号；{作业编号} 取真实标识",
            "作业仍在后台运行。作业编号：{作业编号}",
            "Still running in the background. Job ID: {作业编号}"
          ],
          [
            "插话或调用取消结束首次等待，确认后台作业不因此停止；未取得编号时省略编号行",
            "等待已结束，后台作业不会因此停止。",
            "The wait ended without stopping the background job."
          ],
          [
            "首次等待结束时尚不能确认目标状态，后续用可查的真实状态更新",
            "已结束等待，暂时无法确认作业状态。",
            "The wait ended. The job’s status is unconfirmed."
          ],
          [
            "作业准入触顶且进程或引擎尚未启动。{上限} 取实际并发限制，已知作业另行展示；其他准入拒绝不得套用",
            "同时运行的作业数已达上限（{上限}）。请等其他作业结束，或停止不再需要的作业。",
            "The concurrent job limit ({上限}) has been reached. Wait for an existing job to finish, or stop one you no longer need."
          ],
          [
            "命令、工作流或子代理在启动前明确拒绝；按实际对象选句。原因另用适用条款或原样诊断",
            "命令没有启动。；工作流没有启动。；子代理没有启动。",
            "The command didn’t start.; The workflow didn’t start.; The subagent didn’t start."
          ],
          [
            "调用在启动前确定取消",
            "未启动：调用已取消。",
            "Nothing started because the call was cancelled."
          ],
          [
            "一次权限申请确被拒绝、已取消，或没有可用审批入口。只在进程未启动时同时使用相应的未启动提示",
            "本次权限申请未获批准。；本次权限申请已取消。；当前没有可用的审批入口。",
            "The permission request wasn’t approved.; The permission request was cancelled.; No approval method is available here."
          ],
          [
            "申请的权限没有比当前权限更宽；实际模式名可在详情查看。此句不是批准该命令",
            "本次申请的权限并不比当前权限更高。",
            "The requested permissions don’t extend the current permissions."
          ],
          [
            "作业已结束但仍取不到可用的执行结局；不把此项归入运行成功",
            "作业已结束，但无法确认执行结果。",
            "The job ended, but its outcome couldn’t be confirmed."
          ],
          [
            "无法确认命令是否已执行且需要给出后续动作；指定了工作目录时也适用",
            "请先检查已有输出和预期变化，再决定是否重试。",
            "Check the output and any expected changes before deciding whether to retry."
          ],
          [
            "工作目录错误已证实；{目录} 为按当前会话解析的实际路径，必须适用才显示。目录有效但启动失败用已证实的相应原因",
            "找不到工作目录：{目录}；指定路径不是目录：{目录}；无法核实工作目录：{目录}",
            "Working directory not found: {目录}; The selected path isn’t a directory: {目录}; Couldn’t verify the working directory: {目录}"
          ],
          [
            "不具备适用的会话上下文",
            "请在 Agent 会话中使用此工具。",
            "Use this tool in an agent session."
          ],
          [
            "不具备工作流所需的引擎，确认不是普通脚本错误",
            "当前预设无法运行工作流。",
            "This preset can’t run workflows."
          ],
          [
            "工作流失败原因可确认属于脚本参数、语法或不支持的钩子／值；实际位置、参数名和宿主错误放详情",
            "工作流脚本无法运行，请查看错误详情。",
            "The workflow script couldn’t run. See the error details."
          ],
          [
            "参数无效、缺失、冲突或宿主版本不支持；{参数} 用真实涉及的参数名。具体合法值或关系按行为契约列出",
            "参数不正确：{参数}；缺少参数：{参数}；这些参数不能同时使用：{参数}；当前版本不支持此参数：{参数}",
            "Invalid parameter: {参数}; Missing parameter: {参数}; These parameters can’t be used together: {参数}; This version doesn’t support the parameter: {参数}"
          ],
          [
            "`wait_ms` 缺失或非法，必须说明正等待下限不适用于即时检查",
            "请填写 `wait_ms`。填 0 可立即检查。；`wait_ms` 必须是大于或等于 0 的有限数值。",
            "Specify `wait_ms`. Use 0 to check immediately.; `wait_ms` must be a finite number greater than or equal to 0."
          ],
          [
            "模型路由须成对但只提供了其中一项",
            "请同时指定模型供应商和模型。",
            "Specify both the model provider and the model."
          ],
          [
            "`async_wait` 确认无符合条件的工作、无法确认条件、已经进入等待后工作不再运行，分别选择",
            "目前没有可以等待的任务。；暂时无法确认是否有可以等待的任务。；本次等待的范围内已没有运行中的任务。",
            "There’s no running work to wait for.; Couldn’t confirm whether there’s work to wait for.; No work in this wait is still running."
          ],
          [
            "`async_wait` 因到期、插话或调用取消而返回；按真实原因；任务独立状态见结果和目标行",
            "本次等待时间已用完。；用户中途发来消息，等待已结束。；本次等待已取消。",
            "The wait reached its time limit.; A message interrupted the wait.; The wait was cancelled."
          ],
          [
            "零等待或普通检查已完成，确认当前没有新结果；读取失败或有未确认项时不能用此句替代",
            "暂无新的可读结果。",
            "There are no new results to read yet."
          ],
          [
            "已完成关系与可见性查询但目标不可见；{编号} 只用调用者提供的 ID，不泄漏不可见状态。查询失败不使用本行",
            "当前会话中找不到可等待的目标：{编号}",
            "No waitable target with this ID is visible in the session: {编号}"
          ],
          [
            "查询失败或超过检查窗口；{编号} 仅当已知对应请求且允许展示",
            "暂时无法确认目标状态。",
            "Couldn’t confirm the target’s status."
          ],
          [
            "收到目标消息、确认目标状态变化、收到其他可处理消息时分别选句；不得冒充目标成功或最终答案",
            "收到子代理消息。；子代理状态已更新。；收到会话消息。",
            "A message arrived from the subagent.; The subagent’s status changed.; A message arrived in the session."
          ],
          [
            "结算通知已到，无法确认子代理是否仍运行；不据此确认停止或最终回答送达",
            "已收到子代理的结束通知，但暂时无法确认子代理是否仍在运行。",
            "The subagent sent an end notice, but its running status couldn’t be confirmed."
          ],
          [
            "待处理通知包括补答、明确不答或种类不明；入口已到和等待中到达按同一事实选择，不把不答显示成回答",
            "收到补答通知。；收到不答通知。；收到提问处理通知。",
            "A late-answer notice arrived.; A skip notice arrived.; A question update arrived."
          ],
          [
            "确认子代理派生。{代理编号} 为稳定 `agent_id`；有宿主确认的地址时另显示第二项，且不替换稳定编号",
            "子代理已启动。编号：{代理编号}；子代理地址：{地址}",
            "Subagent started. ID: {代理编号}; Subagent address: {地址}"
          ],
          [
            "启动回执中的已选路由。仅两项都核实时用完整路由；不表示模型请求已经发出",
            "为子代理选定的模型：{供应商ID}/{模型ID}",
            "Model selected for this subagent: {供应商ID}/{模型ID}"
          ],
          [
            "只核实了一项、两项来源不同或均未知时，分别显示供应商和模型的真实值或未知项；不拿请求值填缺项",
            "供应商：{供应商ID}；模型：{模型ID}；供应商未确认；模型未确认",
            "Provider: {供应商ID}; Model: {模型ID}; Provider not confirmed; Model not confirmed"
          ],
          [
            "路由来源已核实才给对应标签。仅两项同源时可给整条路由一个标签；不同或只核实一项来源时，标签跟随各自字段。不添未知来源标签",
            "本次指定；工具的默认设置；后端的默认设置；DSH 默认子代理模型；继承自父 Agent",
            "Specified for this request; Tool default; Backend default; DSH default subagent model; Inherited from the parent agent"
          ],
          [
            "显式模型选择确被关闭、生效名单为空、所选路由不在生效名单，分别选用。路由用准确的供应商和模型 ID",
            "DSH 尚未开启子代理模型选择功能。；当前没有可供子代理选择的模型。；当前设置不允许使用这个模型：{供应商ID}/{模型ID}",
            "DSH isn’t set to allow explicit model selection for subagents.; No models are currently available for explicit selection.; This route isn’t allowed by the current settings: {供应商ID}/{模型ID}"
          ],
          [
            "模型选择设置值无效，或读取／确认失败，分别选择。不得视为设置关闭、空名单或允许",
            "模型选择设置无效。；无法确认当前的模型选择设置。",
            "The model selection settings are invalid.; Couldn’t verify the current model selection settings."
          ],
          [
            "后端未提供或不支持请求，不能把读取失败或身份不明当作未注册；有已证实关联且可定位时附设置入口",
            "当前子代理后端不可用。；当前子代理后端不支持这项请求。；暂时无法确认子代理后端是否可用。",
            "The subagent backend is unavailable.; The subagent backend doesn’t support this request.; Couldn’t verify whether the subagent backend is available."
          ],
          [
            "定位 `subagentProvider`；只在该项确与失败有关时提供，显示实际后端 ID 时另用右列的第二项",
            "查看「子代理创建后端」；本次后端：{后端}",
            "View subagent backend; Backend for this request: {后端}"
          ],
          [
            "所选预设不允许或后端不支持切换；只显示真实可选项，不另尝试创建",
            "这个子代理目前不能使用所选预设。",
            "The selected preset can’t be used for this subagent."
          ],
          [
            "确认超过宿主委派深度时；{上限} 已核实才使用第一句，未知用第二句",
            "此次委派会超过子代理层级上限（{上限}）。；此次委派会超过子代理层级上限。",
            "This delegation would exceed the subagent depth limit ({上限}).; This delegation would exceed the subagent depth limit."
          ],
          [
            "模型目录：成功列出供应商、指定供应商模型、搜索结果、精确模型，分别按实际查询显示标题",
            "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
            "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}"
          ],
          [
            "确认当前筛选没有匹配、目录未列出该供应商／模型，或供应商没有已列模型。分别按已核实的范围使用，均不表示没有权限或服务不可用",
            "没有匹配的结果。；目录中没有列出：{名称}；目录中没有列出这家供应商的模型。",
            "No matching results.; Not listed in the catalog: {名称}; This provider has no models listed."
          ],
          [
            "供应商条目的模型数量：已核实目标策略、仅掌握目录数、枚举失败三态。{数量} 取对应来源，不填虚假 0",
            "允许选择 {数量} 个模型；目录列出 {数量} 个模型；模型数量未知",
            "{数量} models allowed; {数量} models listed; Model count unknown"
          ],
          [
            "条目来自已确认的允许名单而非目录",
            "来自允许名单",
            "From the allowlist"
          ],
          [
            "确认部分供应商失败；{供应商列表} 取实际失败对象，不把总数显示为完整目录",
            "无法读取以下供应商的部分或全部模型：{供应商列表}",
            "Some models couldn’t be listed: {供应商列表}"
          ],
          [
            "目录整体、供应商或指定模型详情读取失败；按已证实的对象填 {对象}，无对象细节用目录名称；不据此声称不存在",
            "无法读取{对象}。",
            "Couldn’t load {对象}."
          ],
          [
            "目标适用性，经指定工具和当次设置核实后分别报告。{工具} 取准确名称，有依据的状态与实际原因在详情列出",
            "{工具}：允许选择；{工具}：不允许选择；{工具}：适用性未确认",
            "{工具}: Allowed; {工具}: Not allowed; {工具}: Not confirmed"
          ],
          [
            "多个候选或无已确认目标，不按某个工具擅自生成创建示例",
            "请指定要检查的子代理创建工具。；当前会话中没有已确认的子代理创建工具。",
            "Specify which subagent tool to check.; No subagent creation tool could be confirmed in this session."
          ],
          [
            "模型推理强度标签与默认值标记；ID 和名称按目录原样显示，缺失不补设",
            "推理强度；默认；未列出推理强度",
            "Reasoning effort; Default; No reasoning effort levels listed"
          ],
          [
            "页数、完整性与条数；总数来自完整结果，部分结果用已取得数量。分页参数按实际返回提供",
            "第 {页码}／{总页数} 页，共 {总数} 条；已取得 {数量} 条（结果不完整）",
            "Page {页码} of {总页数}, {总数} results; {数量} results retrieved (incomplete)"
          ],
          [
            "分页所需的 `version` 缺失，且继续参数可以从上一页取得",
            "请使用上一页返回的 `version`。",
            "Use the `version` returned on the previous page."
          ],
          [
            "目录或策略已变化，先前分页参数已失效。普通非法或越界参数不归为目录变化",
            "结果已更新，请用相同条件从第一页重新查询。",
            "The results have changed. Start again from page one with the same filters."
          ],
          [
            "页码超过在当前筛选下核实的末页；{页码}、{总页数} 取实际请求与实际可确认页数",
            "第 {页码} 页超出范围。当前结果共 {总页数} 页。",
            "Page {页码} is out of range. These results have {总页数} pages."
          ],
          [
            "接管前确认提问无法显示或某题选项重复；不能写成用户未答。{题号} 来自实际题目；更详细输入诊断放工具记录",
            "这批问题无法显示。；问题 {题号} 有重复的选项。",
            "These questions couldn’t be shown.; Question {题号} has duplicate options."
          ]
        ]
      }
    ],
    "named": {
      "agent.depthLimit": {
        "zh": "此次委派会超过子代理层级上限（{上限}）。；此次委派会超过子代理层级上限。",
        "en": "This delegation would exceed the subagent depth limit ({上限}).; This delegation would exceed the subagent depth limit.",
        "row": [
          "确认超过宿主委派深度时；{上限} 已核实才使用第一句，未知用第二句",
          "此次委派会超过子代理层级上限（{上限}）。；此次委派会超过子代理层级上限。",
          "This delegation would exceed the subagent depth limit ({上限}).; This delegation would exceed the subagent depth limit."
        ]
      },
      "agent.modelSelected": {
        "zh": "为子代理选定的模型：{供应商ID}/{模型ID}",
        "en": "Model selected for this subagent: {供应商ID}/{模型ID}",
        "row": [
          "启动回执中的已选路由。仅两项都核实时用完整路由；不表示模型请求已经发出",
          "为子代理选定的模型：{供应商ID}/{模型ID}",
          "Model selected for this subagent: {供应商ID}/{模型ID}"
        ]
      },
      "agent.presetUnsupported": {
        "zh": "这个子代理目前不能使用所选预设。",
        "en": "The selected preset can’t be used for this subagent.",
        "row": [
          "所选预设不允许或后端不支持切换；只显示真实可选项，不另尝试创建",
          "这个子代理目前不能使用所选预设。",
          "The selected preset can’t be used for this subagent."
        ]
      },
      "agent.providerModelUnknown": {
        "zh": "供应商：{供应商ID}；模型：{模型ID}；供应商未确认；模型未确认",
        "en": "Provider: {供应商ID}; Model: {模型ID}; Provider not confirmed; Model not confirmed",
        "row": [
          "只核实了一项、两项来源不同或均未知时，分别显示供应商和模型的真实值或未知项；不拿请求值填缺项",
          "供应商：{供应商ID}；模型：{模型ID}；供应商未确认；模型未确认",
          "Provider: {供应商ID}; Model: {模型ID}; Provider not confirmed; Model not confirmed"
        ]
      },
      "agent.routePair": {
        "zh": "请同时指定模型供应商和模型。",
        "en": "Specify both the model provider and the model.",
        "row": [
          "模型路由须成对但只提供了其中一项",
          "请同时指定模型供应商和模型。",
          "Specify both the model provider and the model."
        ]
      },
      "agent.routeSource": {
        "zh": "本次指定；工具的默认设置；后端的默认设置；DSH 默认子代理模型；继承自父 Agent",
        "en": "Specified for this request; Tool default; Backend default; DSH default subagent model; Inherited from the parent agent",
        "row": [
          "路由来源已核实才给对应标签。仅两项同源时可给整条路由一个标签；不同或只核实一项来源时，标签跟随各自字段。不添未知来源标签",
          "本次指定；工具的默认设置；后端的默认设置；DSH 默认子代理模型；继承自父 Agent",
          "Specified for this request; Tool default; Backend default; DSH default subagent model; Inherited from the parent agent"
        ]
      },
      "agent.started": {
        "zh": "子代理已启动。编号：{代理编号}；子代理地址：{地址}",
        "en": "Subagent started. ID: {代理编号}; Subagent address: {地址}",
        "row": [
          "确认子代理派生。{代理编号} 为稳定 `agent_id`；有宿主确认的地址时另显示第二项，且不替换稳定编号",
          "子代理已启动。编号：{代理编号}；子代理地址：{地址}",
          "Subagent started. ID: {代理编号}; Subagent address: {地址}"
        ]
      },
      "ask.rejectDuplicateOptionLabels": {
        "zh": "这批问题无法显示。；问题 {题号} 有重复的选项。",
        "en": "These questions couldn’t be shown.; Question {题号} has duplicate options.",
        "row": [
          "接管前确认提问无法显示或某题选项重复；不能写成用户未答。{题号} 来自实际题目；更详细输入诊断放工具记录",
          "这批问题无法显示。；问题 {题号} 有重复的选项。",
          "These questions couldn’t be shown.; Question {题号} has duplicate options."
        ]
      },
      "ask.rejectQuestionsShape": {
        "zh": "这批问题无法显示。；问题 {题号} 有重复的选项。",
        "en": "These questions couldn’t be shown.; Question {题号} has duplicate options.",
        "row": [
          "接管前确认提问无法显示或某题选项重复；不能写成用户未答。{题号} 来自实际题目；更详细输入诊断放工具记录",
          "这批问题无法显示。；问题 {题号} 有重复的选项。",
          "These questions couldn’t be shown.; Question {题号} has duplicate options."
        ]
      },
      "backend.unavailable": {
        "zh": "当前子代理后端不可用。；当前子代理后端不支持这项请求。；暂时无法确认子代理后端是否可用。",
        "en": "The subagent backend is unavailable.; The subagent backend doesn’t support this request.; Couldn’t verify whether the subagent backend is available.",
        "row": [
          "后端未提供或不支持请求，不能把读取失败或身份不明当作未注册；有已证实关联且可定位时附设置入口",
          "当前子代理后端不可用。；当前子代理后端不支持这项请求。；暂时无法确认子代理后端是否可用。",
          "The subagent backend is unavailable.; The subagent backend doesn’t support this request.; Couldn’t verify whether the subagent backend is available."
        ]
      },
      "backend.unconfirmed": {
        "zh": "当前子代理后端不可用。；当前子代理后端不支持这项请求。；暂时无法确认子代理后端是否可用。",
        "en": "The subagent backend is unavailable.; The subagent backend doesn’t support this request.; Couldn’t verify whether the subagent backend is available.",
        "row": [
          "后端未提供或不支持请求，不能把读取失败或身份不明当作未注册；有已证实关联且可定位时附设置入口",
          "当前子代理后端不可用。；当前子代理后端不支持这项请求。；暂时无法确认子代理后端是否可用。",
          "The subagent backend is unavailable.; The subagent backend doesn’t support this request.; Couldn’t verify whether the subagent backend is available."
        ]
      },
      "backend.unsupported": {
        "zh": "当前子代理后端不可用。；当前子代理后端不支持这项请求。；暂时无法确认子代理后端是否可用。",
        "en": "The subagent backend is unavailable.; The subagent backend doesn’t support this request.; Couldn’t verify whether the subagent backend is available.",
        "row": [
          "后端未提供或不支持请求，不能把读取失败或身份不明当作未注册；有已证实关联且可定位时附设置入口",
          "当前子代理后端不可用。；当前子代理后端不支持这项请求。；暂时无法确认子代理后端是否可用。",
          "The subagent backend is unavailable.; The subagent backend doesn’t support this request.; Couldn’t verify whether the subagent backend is available."
        ]
      },
      "count.allowed": {
        "zh": "允许选择 {数量} 个模型；目录列出 {数量} 个模型；模型数量未知",
        "en": "{数量} models allowed; {数量} models listed; Model count unknown",
        "row": [
          "供应商条目的模型数量：已核实目标策略、仅掌握目录数、枚举失败三态。{数量} 取对应来源，不填虚假 0",
          "允许选择 {数量} 个模型；目录列出 {数量} 个模型；模型数量未知",
          "{数量} models allowed; {数量} models listed; Model count unknown"
        ]
      },
      "count.catalog": {
        "zh": "允许选择 {数量} 个模型；目录列出 {数量} 个模型；模型数量未知",
        "en": "{数量} models allowed; {数量} models listed; Model count unknown",
        "row": [
          "供应商条目的模型数量：已核实目标策略、仅掌握目录数、枚举失败三态。{数量} 取对应来源，不填虚假 0",
          "允许选择 {数量} 个模型；目录列出 {数量} 个模型；模型数量未知",
          "{数量} models allowed; {数量} models listed; Model count unknown"
        ]
      },
      "count.unknown": {
        "zh": "允许选择 {数量} 个模型；目录列出 {数量} 个模型；模型数量未知",
        "en": "{数量} models allowed; {数量} models listed; Model count unknown",
        "row": [
          "供应商条目的模型数量：已核实目标策略、仅掌握目录数、枚举失败三态。{数量} 取对应来源，不填虚假 0",
          "允许选择 {数量} 个模型；目录列出 {数量} 个模型；模型数量未知",
          "{数量} models allowed; {数量} models listed; Model count unknown"
        ]
      },
      "effort.default": {
        "zh": "推理强度；默认；未列出推理强度",
        "en": "Reasoning effort; Default; No reasoning effort levels listed",
        "row": [
          "模型推理强度标签与默认值标记；ID 和名称按目录原样显示，缺失不补设",
          "推理强度；默认；未列出推理强度",
          "Reasoning effort; Default; No reasoning effort levels listed"
        ]
      },
      "effort.label": {
        "zh": "推理强度；默认；未列出推理强度",
        "en": "Reasoning effort; Default; No reasoning effort levels listed",
        "row": [
          "模型推理强度标签与默认值标记；ID 和名称按目录原样显示，缺失不补设",
          "推理强度；默认；未列出推理强度",
          "Reasoning effort; Default; No reasoning effort levels listed"
        ]
      },
      "effort.none": {
        "zh": "推理强度；默认；未列出推理强度",
        "en": "Reasoning effort; Default; No reasoning effort levels listed",
        "row": [
          "模型推理强度标签与默认值标记；ID 和名称按目录原样显示，缺失不补设",
          "推理强度；默认；未列出推理强度",
          "Reasoning effort; Default; No reasoning effort levels listed"
        ]
      },
      "empty.noMatch": {
        "zh": "没有匹配的结果。；目录中没有列出：{名称}；目录中没有列出这家供应商的模型。",
        "en": "No matching results.; Not listed in the catalog: {名称}; This provider has no models listed.",
        "row": [
          "确认当前筛选没有匹配、目录未列出该供应商／模型，或供应商没有已列模型。分别按已核实的范围使用，均不表示没有权限或服务不可用",
          "没有匹配的结果。；目录中没有列出：{名称}；目录中没有列出这家供应商的模型。",
          "No matching results.; Not listed in the catalog: {名称}; This provider has no models listed."
        ]
      },
      "empty.notListed": {
        "zh": "没有匹配的结果。；目录中没有列出：{名称}；目录中没有列出这家供应商的模型。",
        "en": "No matching results.; Not listed in the catalog: {名称}; This provider has no models listed.",
        "row": [
          "确认当前筛选没有匹配、目录未列出该供应商／模型，或供应商没有已列模型。分别按已核实的范围使用，均不表示没有权限或服务不可用",
          "没有匹配的结果。；目录中没有列出：{名称}；目录中没有列出这家供应商的模型。",
          "No matching results.; Not listed in the catalog: {名称}; This provider has no models listed."
        ]
      },
      "empty.providerNoModels": {
        "zh": "没有匹配的结果。；目录中没有列出：{名称}；目录中没有列出这家供应商的模型。",
        "en": "No matching results.; Not listed in the catalog: {名称}; This provider has no models listed.",
        "row": [
          "确认当前筛选没有匹配、目录未列出该供应商／模型，或供应商没有已列模型。分别按已核实的范围使用，均不表示没有权限或服务不可用",
          "没有匹配的结果。；目录中没有列出：{名称}；目录中没有列出这家供应商的模型。",
          "No matching results.; Not listed in the catalog: {名称}; This provider has no models listed."
        ]
      },
      "incomplete.count": {
        "zh": "第 {页码}／{总页数} 页，共 {总数} 条；已取得 {数量} 条（结果不完整）",
        "en": "Page {页码} of {总页数}, {总数} results; {数量} results retrieved (incomplete)",
        "row": [
          "页数、完整性与条数；总数来自完整结果，部分结果用已取得数量。分页参数按实际返回提供",
          "第 {页码}／{总页数} 页，共 {总数} 条；已取得 {数量} 条（结果不完整）",
          "Page {页码} of {总页数}, {总数} results; {数量} results retrieved (incomplete)"
        ]
      },
      "job.notStarted": {
        "zh": "命令没有启动。；工作流没有启动。；子代理没有启动。",
        "en": "The command didn’t start.; The workflow didn’t start.; The subagent didn’t start.",
        "row": [
          "命令、工作流或子代理在启动前明确拒绝；按实际对象选句。原因另用适用条款或原样诊断",
          "命令没有启动。；工作流没有启动。；子代理没有启动。",
          "The command didn’t start.; The workflow didn’t start.; The subagent didn’t start."
        ]
      },
      "job.outcomeUnknown": {
        "zh": "作业已结束，但无法确认执行结果。",
        "en": "The job ended, but its outcome couldn’t be confirmed.",
        "row": [
          "作业已结束但仍取不到可用的执行结局；不把此项归入运行成功",
          "作业已结束，但无法确认执行结果。",
          "The job ended, but its outcome couldn’t be confirmed."
        ]
      },
      "job.sandboxEscalation": {
        "zh": "本次权限申请未获批准。；本次权限申请已取消。；当前没有可用的审批入口。",
        "en": "The permission request wasn’t approved.; The permission request was cancelled.; No approval method is available here.",
        "row": [
          "一次权限申请确被拒绝、已取消，或没有可用审批入口。只在进程未启动时同时使用相应的未启动提示",
          "本次权限申请未获批准。；本次权限申请已取消。；当前没有可用的审批入口。",
          "The permission request wasn’t approved.; The permission request was cancelled.; No approval method is available here."
        ]
      },
      "job.sandboxEscalationCancelled": {
        "zh": "本次权限申请未获批准。；本次权限申请已取消。；当前没有可用的审批入口。",
        "en": "The permission request wasn’t approved.; The permission request was cancelled.; No approval method is available here.",
        "row": [
          "一次权限申请确被拒绝、已取消，或没有可用审批入口。只在进程未启动时同时使用相应的未启动提示",
          "本次权限申请未获批准。；本次权限申请已取消。；当前没有可用的审批入口。",
          "The permission request wasn’t approved.; The permission request was cancelled.; No approval method is available here."
        ]
      },
      "job.sandboxEscalationUnavailable": {
        "zh": "本次权限申请未获批准。；本次权限申请已取消。；当前没有可用的审批入口。",
        "en": "The permission request wasn’t approved.; The permission request was cancelled.; No approval method is available here.",
        "row": [
          "一次权限申请确被拒绝、已取消，或没有可用审批入口。只在进程未启动时同时使用相应的未启动提示",
          "本次权限申请未获批准。；本次权限申请已取消。；当前没有可用的审批入口。",
          "The permission request wasn’t approved.; The permission request was cancelled.; No approval method is available here."
        ]
      },
      "job.sandboxNotWider": {
        "zh": "本次申请的权限并不比当前权限更高。",
        "en": "The requested permissions don’t extend the current permissions.",
        "row": [
          "申请的权限没有比当前权限更宽；实际模式名可在详情查看。此句不是批准该命令",
          "本次申请的权限并不比当前权限更高。",
          "The requested permissions don’t extend the current permissions."
        ]
      },
      "job.waiterCancelled": {
        "zh": "未启动：调用已取消。",
        "en": "Nothing started because the call was cancelled.",
        "row": [
          "调用在启动前确定取消",
          "未启动：调用已取消。",
          "Nothing started because the call was cancelled."
        ]
      },
      "job.waitLimit": {
        "zh": "同时运行的作业数已达上限（{上限}）。请等其他作业结束，或停止不再需要的作业。",
        "en": "The concurrent job limit ({上限}) has been reached. Wait for an existing job to finish, or stop one you no longer need.",
        "row": [
          "作业准入触顶且进程或引擎尚未启动。{上限} 取实际并发限制，已知作业另行展示；其他准入拒绝不得套用",
          "同时运行的作业数已达上限（{上限}）。请等其他作业结束，或停止不再需要的作业。",
          "The concurrent job limit ({上限}) has been reached. Wait for an existing job to finish, or stop one you no longer need."
        ]
      },
      "model.noneAvailable": {
        "zh": "DSH 尚未开启子代理模型选择功能。；当前没有可供子代理选择的模型。；当前设置不允许使用这个模型：{供应商ID}/{模型ID}",
        "en": "DSH isn’t set to allow explicit model selection for subagents.; No models are currently available for explicit selection.; This route isn’t allowed by the current settings: {供应商ID}/{模型ID}",
        "row": [
          "显式模型选择确被关闭、生效名单为空、所选路由不在生效名单，分别选用。路由用准确的供应商和模型 ID",
          "DSH 尚未开启子代理模型选择功能。；当前没有可供子代理选择的模型。；当前设置不允许使用这个模型：{供应商ID}/{模型ID}",
          "DSH isn’t set to allow explicit model selection for subagents.; No models are currently available for explicit selection.; This route isn’t allowed by the current settings: {供应商ID}/{模型ID}"
        ]
      },
      "model.routeNotAllowed": {
        "zh": "DSH 尚未开启子代理模型选择功能。；当前没有可供子代理选择的模型。；当前设置不允许使用这个模型：{供应商ID}/{模型ID}",
        "en": "DSH isn’t set to allow explicit model selection for subagents.; No models are currently available for explicit selection.; This route isn’t allowed by the current settings: {供应商ID}/{模型ID}",
        "row": [
          "显式模型选择确被关闭、生效名单为空、所选路由不在生效名单，分别选用。路由用准确的供应商和模型 ID",
          "DSH 尚未开启子代理模型选择功能。；当前没有可供子代理选择的模型。；当前设置不允许使用这个模型：{供应商ID}/{模型ID}",
          "DSH isn’t set to allow explicit model selection for subagents.; No models are currently available for explicit selection.; This route isn’t allowed by the current settings: {供应商ID}/{模型ID}"
        ]
      },
      "model.selectionDisabled": {
        "zh": "DSH 尚未开启子代理模型选择功能。；当前没有可供子代理选择的模型。；当前设置不允许使用这个模型：{供应商ID}/{模型ID}",
        "en": "DSH isn’t set to allow explicit model selection for subagents.; No models are currently available for explicit selection.; This route isn’t allowed by the current settings: {供应商ID}/{模型ID}",
        "row": [
          "显式模型选择确被关闭、生效名单为空、所选路由不在生效名单，分别选用。路由用准确的供应商和模型 ID",
          "DSH 尚未开启子代理模型选择功能。；当前没有可供子代理选择的模型。；当前设置不允许使用这个模型：{供应商ID}/{模型ID}",
          "DSH isn’t set to allow explicit model selection for subagents.; No models are currently available for explicit selection.; This route isn’t allowed by the current settings: {供应商ID}/{模型ID}"
        ]
      },
      "page.beyondEnd": {
        "zh": "第 {页码} 页超出范围。当前结果共 {总页数} 页。",
        "en": "Page {页码} is out of range. These results have {总页数} pages.",
        "row": [
          "页码超过在当前筛选下核实的末页；{页码}、{总页数} 取实际请求与实际可确认页数",
          "第 {页码} 页超出范围。当前结果共 {总页数} 页。",
          "Page {页码} is out of range. These results have {总页数} pages."
        ]
      },
      "page.summary": {
        "zh": "第 {页码}／{总页数} 页，共 {总数} 条；已取得 {数量} 条（结果不完整）",
        "en": "Page {页码} of {总页数}, {总数} results; {数量} results retrieved (incomplete)",
        "row": [
          "页数、完整性与条数；总数来自完整结果，部分结果用已取得数量。分页参数按实际返回提供",
          "第 {页码}／{总页数} 页，共 {总数} 条；已取得 {数量} 条（结果不完整）",
          "Page {页码} of {总页数}, {总数} results; {数量} results retrieved (incomplete)"
        ]
      },
      "param.error": {
        "zh": "参数不正确：{参数}；缺少参数：{参数}；这些参数不能同时使用：{参数}；当前版本不支持此参数：{参数}",
        "en": "Invalid parameter: {参数}; Missing parameter: {参数}; These parameters can’t be used together: {参数}; This version doesn’t support the parameter: {参数}",
        "row": [
          "参数无效、缺失、冲突或宿主版本不支持；{参数} 用真实涉及的参数名。具体合法值或关系按行为契约列出",
          "参数不正确：{参数}；缺少参数：{参数}；这些参数不能同时使用：{参数}；当前版本不支持此参数：{参数}",
          "Invalid parameter: {参数}; Missing parameter: {参数}; These parameters can’t be used together: {参数}; This version doesn’t support the parameter: {参数}"
        ]
      },
      "partial.failed": {
        "zh": "无法读取以下供应商的部分或全部模型：{供应商列表}",
        "en": "Some models couldn’t be listed: {供应商列表}",
        "row": [
          "确认部分供应商失败；{供应商列表} 取实际失败对象，不把总数显示为完整目录",
          "无法读取以下供应商的部分或全部模型：{供应商列表}",
          "Some models couldn’t be listed: {供应商列表}"
        ]
      },
      "read.failed": {
        "zh": "无法读取{对象}。",
        "en": "Couldn’t load {对象}.",
        "row": [
          "目录整体、供应商或指定模型详情读取失败；按已证实的对象填 {对象}，无对象细节用目录名称；不据此声称不存在",
          "无法读取{对象}。",
          "Couldn’t load {对象}."
        ]
      },
      "result.model": {
        "zh": "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
        "en": "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}",
        "row": [
          "模型目录：成功列出供应商、指定供应商模型、搜索结果、精确模型，分别按实际查询显示标题",
          "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
          "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}"
        ]
      },
      "result.providerModels": {
        "zh": "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
        "en": "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}",
        "row": [
          "模型目录：成功列出供应商、指定供应商模型、搜索结果、精确模型，分别按实际查询显示标题",
          "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
          "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}"
        ]
      },
      "result.providers": {
        "zh": "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
        "en": "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}",
        "row": [
          "模型目录：成功列出供应商、指定供应商模型、搜索结果、精确模型，分别按实际查询显示标题",
          "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
          "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}"
        ]
      },
      "result.search": {
        "zh": "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
        "en": "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}",
        "row": [
          "模型目录：成功列出供应商、指定供应商模型、搜索结果、精确模型，分别按实际查询显示标题",
          "子代理模型供应商；{供应商} 的模型；与「{搜索词}」匹配的模型；模型：{模型}",
          "Subagent model providers; Models from {供应商}; Models matching “{搜索词}”; Model: {模型}"
        ]
      },
      "selection.invalid": {
        "zh": "模型选择设置无效。；无法确认当前的模型选择设置。",
        "en": "The model selection settings are invalid.; Couldn’t verify the current model selection settings.",
        "row": [
          "模型选择设置值无效，或读取／确认失败，分别选择。不得视为设置关闭、空名单或允许",
          "模型选择设置无效。；无法确认当前的模型选择设置。",
          "The model selection settings are invalid.; Couldn’t verify the current model selection settings."
        ]
      },
      "selection.unconfirmed": {
        "zh": "模型选择设置无效。；无法确认当前的模型选择设置。",
        "en": "The model selection settings are invalid.; Couldn’t verify the current model selection settings.",
        "row": [
          "模型选择设置值无效，或读取／确认失败，分别选择。不得视为设置关闭、空名单或允许",
          "模型选择设置无效。；无法确认当前的模型选择设置。",
          "The model selection settings are invalid.; Couldn’t verify the current model selection settings."
        ]
      },
      "source.allowlist": {
        "zh": "来自允许名单",
        "en": "From the allowlist",
        "row": [
          "条目来自已确认的允许名单而非目录",
          "来自允许名单",
          "From the allowlist"
        ]
      },
      "target.none": {
        "zh": "请指定要检查的子代理创建工具。；当前会话中没有已确认的子代理创建工具。",
        "en": "Specify which subagent tool to check.; No subagent creation tool could be confirmed in this session.",
        "row": [
          "多个候选或无已确认目标，不按某个工具擅自生成创建示例",
          "请指定要检查的子代理创建工具。；当前会话中没有已确认的子代理创建工具。",
          "Specify which subagent tool to check.; No subagent creation tool could be confirmed in this session."
        ]
      },
      "target.specify": {
        "zh": "请指定要检查的子代理创建工具。；当前会话中没有已确认的子代理创建工具。",
        "en": "Specify which subagent tool to check.; No subagent creation tool could be confirmed in this session.",
        "row": [
          "多个候选或无已确认目标，不按某个工具擅自生成创建示例",
          "请指定要检查的子代理创建工具。；当前会话中没有已确认的子代理创建工具。",
          "Specify which subagent tool to check.; No subagent creation tool could be confirmed in this session."
        ]
      },
      "target.verdict": {
        "zh": "{工具}：允许选择；{工具}：不允许选择；{工具}：适用性未确认",
        "en": "{工具}: Allowed; {工具}: Not allowed; {工具}: Not confirmed",
        "row": [
          "目标适用性，经指定工具和当次设置核实后分别报告。{工具} 取准确名称，有依据的状态与实际原因在详情列出",
          "{工具}：允许选择；{工具}：不允许选择；{工具}：适用性未确认",
          "{工具}: Allowed; {工具}: Not allowed; {工具}: Not confirmed"
        ]
      },
      "tool.noContext": {
        "zh": "请在 Agent 会话中使用此工具。",
        "en": "Use this tool in an agent session.",
        "row": [
          "不具备适用的会话上下文",
          "请在 Agent 会话中使用此工具。",
          "Use this tool in an agent session."
        ]
      },
      "version.changed": {
        "zh": "结果已更新，请用相同条件从第一页重新查询。",
        "en": "The results have changed. Start again from page one with the same filters.",
        "row": [
          "目录或策略已变化，先前分页参数已失效。普通非法或越界参数不归为目录变化",
          "结果已更新，请用相同条件从第一页重新查询。",
          "The results have changed. Start again from page one with the same filters."
        ]
      },
      "version.missing": {
        "zh": "请使用上一页返回的 `version`。",
        "en": "Use the `version` returned on the previous page.",
        "row": [
          "分页所需的 `version` 缺失，且继续参数可以从上一页取得",
          "请使用上一页返回的 `version`。",
          "Use the `version` returned on the previous page."
        ]
      },
      "wait.cancelled": {
        "zh": "本次等待时间已用完。；用户中途发来消息，等待已结束。；本次等待已取消。",
        "en": "The wait reached its time limit.; A message interrupted the wait.; The wait was cancelled.",
        "row": [
          "`async_wait` 因到期、插话或调用取消而返回；按真实原因；任务独立状态见结果和目标行",
          "本次等待时间已用完。；用户中途发来消息，等待已结束。；本次等待已取消。",
          "The wait reached its time limit.; A message interrupted the wait.; The wait was cancelled."
        ]
      },
      "wait.checked": {
        "zh": "暂无新的可读结果。",
        "en": "There are no new results to read yet.",
        "row": [
          "零等待或普通检查已完成，确认当前没有新结果；读取失败或有未确认项时不能用此句替代",
          "暂无新的可读结果。",
          "There are no new results to read yet."
        ]
      },
      "wait.concurrentLimit": {
        "zh": "同时运行的作业数已达上限（{上限}）。请等其他作业结束，或停止不再需要的作业。",
        "en": "The concurrent job limit ({上限}) has been reached. Wait for an existing job to finish, or stop one you no longer need.",
        "row": [
          "作业准入触顶且进程或引擎尚未启动。{上限} 取实际并发限制，已知作业另行展示；其他准入拒绝不得套用",
          "同时运行的作业数已达上限（{上限}）。请等其他作业结束，或停止不再需要的作业。",
          "The concurrent job limit ({上限}) has been reached. Wait for an existing job to finish, or stop one you no longer need."
        ]
      },
      "wait.idle": {
        "zh": "目前没有可以等待的任务。；暂时无法确认是否有可以等待的任务。；本次等待的范围内已没有运行中的任务。",
        "en": "There’s no running work to wait for.; Couldn’t confirm whether there’s work to wait for.; No work in this wait is still running.",
        "row": [
          "`async_wait` 确认无符合条件的工作、无法确认条件、已经进入等待后工作不再运行，分别选择",
          "目前没有可以等待的任务。；暂时无法确认是否有可以等待的任务。；本次等待的范围内已没有运行中的任务。",
          "There’s no running work to wait for.; Couldn’t confirm whether there’s work to wait for.; No work in this wait is still running."
        ]
      },
      "wait.interrupted": {
        "zh": "等待已结束，后台作业不会因此停止。",
        "en": "The wait ended without stopping the background job.",
        "row": [
          "插话或调用取消结束首次等待，确认后台作业不因此停止；未取得编号时省略编号行",
          "等待已结束，后台作业不会因此停止。",
          "The wait ended without stopping the background job."
        ]
      },
      "wait.notVisible": {
        "zh": "当前会话中找不到可等待的目标：{编号}",
        "en": "No waitable target with this ID is visible in the session: {编号}",
        "row": [
          "已完成关系与可见性查询但目标不可见；{编号} 只用调用者提供的 ID，不泄漏不可见状态。查询失败不使用本行",
          "当前会话中找不到可等待的目标：{编号}",
          "No waitable target with this ID is visible in the session: {编号}"
        ]
      },
      "wait.noWork": {
        "zh": "目前没有可以等待的任务。；暂时无法确认是否有可以等待的任务。；本次等待的范围内已没有运行中的任务。",
        "en": "There’s no running work to wait for.; Couldn’t confirm whether there’s work to wait for.; No work in this wait is still running.",
        "row": [
          "`async_wait` 确认无符合条件的工作、无法确认条件、已经进入等待后工作不再运行，分别选择",
          "目前没有可以等待的任务。；暂时无法确认是否有可以等待的任务。；本次等待的范围内已没有运行中的任务。",
          "There’s no running work to wait for.; Couldn’t confirm whether there’s work to wait for.; No work in this wait is still running."
        ]
      },
      "wait.queryUnconfirmed": {
        "zh": "暂时无法确认目标状态。",
        "en": "Couldn’t confirm the target’s status.",
        "row": [
          "查询失败或超过检查窗口；{编号} 仅当已知对应请求且允许展示",
          "暂时无法确认目标状态。",
          "Couldn’t confirm the target’s status."
        ]
      },
      "wait.returnReason": {
        "zh": "本次等待时间已用完。；用户中途发来消息，等待已结束。；本次等待已取消。",
        "en": "The wait reached its time limit.; A message interrupted the wait.; The wait was cancelled.",
        "row": [
          "`async_wait` 因到期、插话或调用取消而返回；按真实原因；任务独立状态见结果和目标行",
          "本次等待时间已用完。；用户中途发来消息，等待已结束。；本次等待已取消。",
          "The wait reached its time limit.; A message interrupted the wait.; The wait was cancelled."
        ]
      },
      "wait.running": {
        "zh": "作业仍在后台运行。作业编号：{作业编号}",
        "en": "Still running in the background. Job ID: {作业编号}",
        "row": [
          "命令或工作流超过首次等待时长且已经取得作业编号；{作业编号} 取真实标识",
          "作业仍在后台运行。作业编号：{作业编号}",
          "Still running in the background. Job ID: {作业编号}"
        ]
      },
      "wait.trigger": {
        "zh": "收到子代理消息。；子代理状态已更新。；收到会话消息。",
        "en": "A message arrived from the subagent.; The subagent’s status changed.; A message arrived in the session.",
        "row": [
          "收到目标消息、确认目标状态变化、收到其他可处理消息时分别选句；不得冒充目标成功或最终答案",
          "收到子代理消息。；子代理状态已更新。；收到会话消息。",
          "A message arrived from the subagent.; The subagent’s status changed.; A message arrived in the session."
        ]
      },
      "wait.waitMs": {
        "zh": "请填写 `wait_ms`。填 0 可立即检查。；`wait_ms` 必须是大于或等于 0 的有限数值。",
        "en": "Specify `wait_ms`. Use 0 to check immediately.; `wait_ms` must be a finite number greater than or equal to 0.",
        "row": [
          "`wait_ms` 缺失或非法，必须说明正等待下限不适用于即时检查",
          "请填写 `wait_ms`。填 0 可立即检查。；`wait_ms` 必须是大于或等于 0 的有限数值。",
          "Specify `wait_ms`. Use 0 to check immediately.; `wait_ms` must be a finite number greater than or equal to 0."
        ]
      },
      "workdir.error": {
        "zh": "找不到工作目录：{目录}；指定路径不是目录：{目录}；无法核实工作目录：{目录}",
        "en": "Working directory not found: {目录}; The selected path isn’t a directory: {目录}; Couldn’t verify the working directory: {目录}",
        "row": [
          "工作目录错误已证实；{目录} 为按当前会话解析的实际路径，必须适用才显示。目录有效但启动失败用已证实的相应原因",
          "找不到工作目录：{目录}；指定路径不是目录：{目录}；无法核实工作目录：{目录}",
          "Working directory not found: {目录}; The selected path isn’t a directory: {目录}; Couldn’t verify the working directory: {目录}"
        ]
      },
      "workflow.scriptFailed": {
        "zh": "工作流脚本无法运行，请查看错误详情。",
        "en": "The workflow script couldn’t run. See the error details.",
        "row": [
          "工作流失败原因可确认属于脚本参数、语法或不支持的钩子／值；实际位置、参数名和宿主错误放详情",
          "工作流脚本无法运行，请查看错误详情。",
          "The workflow script couldn’t run. See the error details."
        ]
      },
      "workflow.unavailable": {
        "zh": "当前预设无法运行工作流。",
        "en": "This preset can’t run workflows.",
        "row": [
          "不具备工作流所需的引擎，确认不是普通脚本错误",
          "当前预设无法运行工作流。",
          "This preset can’t run workflows."
        ]
      }
    }
  },
  "5.7.12": {
    "title": "本兼容线的宿主差异",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "`async_agent` 收到旧参数 `cwd`，明确未启动",
            "子代理未启动。请移除 `cwd`，在任务中写明子目录。单条命令可用 `workdir` 指定目录。",
            "The subagent didn’t start. Remove `cwd` and specify the subdirectory in the task. Use `workdir` for an individual command."
          ],
          [
            "子代理短名无效；保留收到的技术值及实际错误原因，可见时另列",
            "子代理名称须以小写英文字母开头，长度为 1–32 个字符，只能包含小写英文字母、数字和连字符。不能使用保留名称 `lead`。",
            "Use 1–32 lowercase letters, digits, or hyphens, starting with a letter. The name `lead` is reserved."
          ],
          [
            "确认同一创建方下短名重复；{名称} 取本次请求值",
            "子代理名称「{名称}」已被使用，请换一个名称。",
            "The subagent name “{名称}” is already in use. Choose a different name."
          ],
          [
            "未同时提供显式模型路由却指定推理强度。同次失败采用这条较具体的提示，不重复显示通用路由成对提示",
            "指定推理强度时，请同时指定模型供应商和模型。",
            "Specify both the provider and the model when setting reasoning effort."
          ],
          [
            "详情可查看真实生效的推理强度；只有本次确知采用了所选模型的默认项才给第二项",
            "推理强度：{强度}；使用所选模型的默认推理强度",
            "Reasoning effort: {强度}; Using the selected model’s default reasoning effort"
          ],
          [
            "成功创建，按 5.7.11 同时呈现稳定 ID 和宿主确认的实际地址；历史记录没有名字、宿主确认以同一会话 ID 寻址时说明其用途，不拼路径",
            "向这个子代理发消息时，请使用它的会话编号。",
            "Use the session ID to address this subagent."
          ],
          [
            "查询目标在会话内可见，但宿主确认当前步骤不能调用",
            "此工具在当前步骤不可用。仍可查看模型目录。",
            "This tool can’t be used in the current step. You can still view the model catalog."
          ],
          [
            "读取当前步骤许可失败、被取消或不在执行步骤中；不能以此说“被拒绝”或提供宣称可以调用的创建示例",
            "无法确认此工具在当前步骤是否可用。",
            "Couldn’t confirm whether this tool can be used in the current step."
          ],
          [
            "第三方更新确已完成，且本包有自身状态说明时：确认可用及实际版本用第一项；无法确认当前版本或可用性时分别用下一项；确认不可用也须说明",
            "插件已更新，当前版本：{版本}；插件已更新，当前版本尚未确认。；插件已更新，尚未确认是否可用。；插件已更新，但当前不可用。",
            "Plugin updated. Current version: {版本}; Plugin updated, but its current version is unconfirmed.; Plugin updated, but its availability is unconfirmed.; Plugin updated, but it’s currently unavailable."
          ],
          [
            "更新失败但确认插件仍可用。{版本} 取本次实际运行版本，不因请求失败假定已回退；版本无法确认时用第二项",
            "更新未完成。插件仍可使用，当前版本：{版本}；更新未完成。插件仍可使用，但版本尚未确认。",
            "The update didn’t complete. The plugin is still available at version {版本}.; The update didn’t complete. The plugin is still available, but its version is unconfirmed."
          ],
          [
            "更新失败，明确插件不可用，或暂不能确认是否可用，分别选句；如果更新结果本身也不明，不称更新失败",
            "更新未完成，插件当前不可用。；更新未完成，暂不能确认插件是否可用。；无法确认更新结果。",
            "The update didn’t complete, and the plugin is unavailable.; The update didn’t complete. Plugin availability is unconfirmed.; Couldn’t confirm the update result."
          ],
          [
            "确实能到达 DSH 插件管理详情时提供查看动作。宿主原有记录、提示和恢复入口不改写",
            "在 DSH 插件管理中查看状态",
            "View status in DSH’s plugin manager"
          ]
        ]
      }
    ],
    "named": {
      "agent.duplicateName": {
        "zh": "子代理名称「{名称}」已被使用，请换一个名称。",
        "en": "The subagent name “{名称}” is already in use. Choose a different name.",
        "row": [
          "确认同一创建方下短名重复；{名称} 取本次请求值",
          "子代理名称「{名称}」已被使用，请换一个名称。",
          "The subagent name “{名称}” is already in use. Choose a different name."
        ]
      },
      "agent.effortModelDefault": {
        "zh": "推理强度：{强度}；使用所选模型的默认推理强度",
        "en": "Reasoning effort: {强度}; Using the selected model’s default reasoning effort",
        "row": [
          "详情可查看真实生效的推理强度；只有本次确知采用了所选模型的默认项才给第二项",
          "推理强度：{强度}；使用所选模型的默认推理强度",
          "Reasoning effort: {强度}; Using the selected model’s default reasoning effort"
        ]
      },
      "agent.effortRoute": {
        "zh": "指定推理强度时，请同时指定模型供应商和模型。",
        "en": "Specify both the provider and the model when setting reasoning effort.",
        "row": [
          "未同时提供显式模型路由却指定推理强度。同次失败采用这条较具体的提示，不重复显示通用路由成对提示",
          "指定推理强度时，请同时指定模型供应商和模型。",
          "Specify both the provider and the model when setting reasoning effort."
        ]
      },
      "agent.effortSelected": {
        "zh": "推理强度：{强度}；使用所选模型的默认推理强度",
        "en": "Reasoning effort: {强度}; Using the selected model’s default reasoning effort",
        "row": [
          "详情可查看真实生效的推理强度；只有本次确知采用了所选模型的默认项才给第二项",
          "推理强度：{强度}；使用所选模型的默认推理强度",
          "Reasoning effort: {强度}; Using the selected model’s default reasoning effort"
        ]
      },
      "agent.invalidName": {
        "zh": "子代理名称须以小写英文字母开头，长度为 1–32 个字符，只能包含小写英文字母、数字和连字符。不能使用保留名称 `lead`。",
        "en": "Use 1–32 lowercase letters, digits, or hyphens, starting with a letter. The name `lead` is reserved.",
        "row": [
          "子代理短名无效；保留收到的技术值及实际错误原因，可见时另列",
          "子代理名称须以小写英文字母开头，长度为 1–32 个字符，只能包含小写英文字母、数字和连字符。不能使用保留名称 `lead`。",
          "Use 1–32 lowercase letters, digits, or hyphens, starting with a letter. The name `lead` is reserved."
        ]
      },
      "agent.sessionAddress": {
        "zh": "向这个子代理发消息时，请使用它的会话编号。",
        "en": "Use the session ID to address this subagent.",
        "row": [
          "成功创建，按 5.7.11 同时呈现稳定 ID 和宿主确认的实际地址；历史记录没有名字、宿主确认以同一会话 ID 寻址时说明其用途，不拼路径",
          "向这个子代理发消息时，请使用它的会话编号。",
          "Use the session ID to address this subagent."
        ]
      },
      "agent.unsupportedCwd": {
        "zh": "子代理未启动。请移除 `cwd`，在任务中写明子目录。单条命令可用 `workdir` 指定目录。",
        "en": "The subagent didn’t start. Remove `cwd` and specify the subdirectory in the task. Use `workdir` for an individual command.",
        "row": [
          "`async_agent` 收到旧参数 `cwd`，明确未启动",
          "子代理未启动。请移除 `cwd`，在任务中写明子目录。单条命令可用 `workdir` 指定目录。",
          "The subagent didn’t start. Remove `cwd` and specify the subdirectory in the task. Use `workdir` for an individual command."
        ]
      },
      "target.stepUnavailable": {
        "zh": "此工具在当前步骤不可用。仍可查看模型目录。",
        "en": "This tool can’t be used in the current step. You can still view the model catalog.",
        "row": [
          "查询目标在会话内可见，但宿主确认当前步骤不能调用",
          "此工具在当前步骤不可用。仍可查看模型目录。",
          "This tool can’t be used in the current step. You can still view the model catalog."
        ]
      },
      "target.unconfirmed": {
        "zh": "无法确认此工具在当前步骤是否可用。",
        "en": "Couldn’t confirm whether this tool can be used in the current step.",
        "row": [
          "读取当前步骤许可失败、被取消或不在执行步骤中；不能以此说“被拒绝”或提供宣称可以调用的创建示例",
          "无法确认此工具在当前步骤是否可用。",
          "Couldn’t confirm whether this tool can be used in the current step."
        ]
      }
    }
  },
  "5.7.13": {
    "title": "轻量模型 Token 消耗优化：设置文案和指引原文",
    "tables": [
      {
        "columns": [
          "位置与出现条件",
          "中文",
          "English"
        ],
        "rows": [
          [
            "分组标题",
            "轻量模型 Token 消耗优化",
            "Token optimization for lightweight models"
          ],
          [
            "模式三选一标签（按顺序）",
            "关闭；全部开启；按预设自定义",
            "Off; On for all; Per preset"
          ],
          [
            "模式下方常驻说明（适用模型边界与开源来源）",
            "面向轻量或能力较弱的模型，通过注入精简工作指引减少冗余步骤，降低长任务 Token 消耗。对强模型可能起反作用，默认关闭。",
            "Adds concise working guidance for lightweight or weaker models to cut redundant steps and save tokens on long tasks. Off by default; may hinder stronger models."
          ],
          [
            "来源说明与完整版引导（附 `dsh-flash-presets` 链接）",
            "指引文案参考开源项目 dsh-flash-presets。如需更完整的省流效果（如提前上下文压缩），建议直接安装 dsh-flash-presets 插件。",
            "Guidance is adapted from the open-source dsh-flash-presets project. For full token-saving features such as earlier compaction, install dsh-flash-presets directly."
          ],
          [
            "选「全部开启」时的紧凑摘要与折叠预览入口",
            "将对「适用预设」中已勾选的全部预设启用以下 16 条适用指引。；查看全部指引原文（16 条）",
            "Applies all 16 applicable guidelines to every preset checked under Presets.; View all 16 guidelines"
          ],
          [
            "选「按预设自定义」时，无已选预设的提示",
            "请先在「适用预设」中勾选一个或多个预设。",
            "First select one or more presets under Presets."
          ],
          [
            "选「按预设自定义」时，每个预设的三档选项，以及「自选条目」旁的快捷操作",
            "关闭；全部开启；自选条目；全选；清空",
            "Off; All on; Custom; Select all; Clear all"
          ],
          [
            "逐条指引行内的原文展开按钮与草稿语言标注",
            "原文；预览使用的是尚未保存的提示语言",
            "Text; Preview: unsaved instruction language"
          ],
          [
            "生效时机说明（有修改时简洁展示）",
            "保存后，从原会话 Agent 的下一步起生效。",
            "Changes take effect on the agent’s next step in this session."
          ],
          [
            "清除本组全部自定义设置前的说明",
            "保存后，将恢复「轻量模型 Token 消耗优化」为默认关闭，并清除各预设的自定义条目。",
            "Saving resets token optimization to Off and clears custom selections for all presets."
          ]
        ]
      },
      {
        "columns": [
          "设置标签",
          "English label",
          "中文注入原文",
          "English text sent to the agent"
        ],
        "rows": [
          [
            "重新安排投入",
            "Reassess effort",
            "优先完成决定交付结果的步骤；投入明显超出预估时，根据已有结果重新安排下一步。",
            "Prioritize the steps that determine the outcome. When the work takes substantially more effort than expected, use what you’ve learned to decide what to do next."
          ],
          [
            "先查关键事实",
            "Check the key fact first",
            "下一步取决于尚未确认的事实时，先做一个低成本检查，确认最影响判断的事实。",
            "If the next step depends on an unconfirmed fact, start with a low-cost check of the fact that matters most to the decision."
          ],
          [
            "先完成可交付版本",
            "Start with a deliverable version",
            "先做出满足交付条件的最小可用版本，再按实际收益完善。",
            "Start with the smallest usable version that meets the delivery requirements, then refine it where that adds value."
          ],
          [
            "集中验证",
            "Verify before delivery",
            "交付前围绕验收条件集中检查，并说明验证结果。",
            "Before delivery, check the result against the acceptance criteria and report what the checks showed."
          ],
          [
            "复用验证结果",
            "Reuse verification results",
            "复用仍适用于当前成果的验证结果，把复测集中在受改动影响的部分。",
            "Reuse verification results that still apply, and focus retesting on what changed or was affected."
          ],
          [
            "用专用工具查看文件",
            "Use file inspection tools",
            "用 `glob` 找文件、`grep` 定位内容、`read` 查看相关段落。",
            "Use `glob` to find files, `grep` to locate content, and `read` to inspect the relevant sections."
          ],
          [
            "合并独立调用",
            "Group independent calls",
            "把同一工作步骤中彼此独立的调用合在一起。",
            "Group independent calls that belong to the same step."
          ],
          [
            "筛选长结果",
            "Focus long results",
            "结果很长时，筛出当前判断所需的内容，保留关键结果和诊断。",
            "For long results, keep what the current decision needs, including key findings and diagnostics."
          ],
          [
            "合并 PTC 调用",
            "Group PTC calls",
            "在 PTC 模式下，把同一步骤中适合合批的调用放进同一个 `run_code` 程序。",
            "In PTC mode, put calls from the same step that can be grouped into one `run_code` program."
          ],
          [
            "复用已读内容",
            "Reuse material already read",
            "已有材料足以支持当前判断时，直接复用；需要补充时，只读取相关的新内容。",
            "Use material you’ve already read when it’s enough for the current decision. If you need more, read only the relevant new material."
          ],
          [
            "记录后续要用的证据",
            "Record evidence for later steps",
            "记录后续步骤会用到的事实和证据位置。",
            "Record the facts and evidence locations that later steps will need."
          ],
          [
            "定点修改",
            "Make targeted edits",
            "修改已有文件时，用 `edit` 更新需要变动的部分。",
            "Use `edit` to update the parts of an existing file that need to change."
          ],
          [
            "按用户要求选择回复语言",
            "Follow the requested language",
            "用用户要求的语言回复。",
            "Reply in the language the user requests."
          ],
          [
            "围绕任务范围推进",
            "Work within the requested scope",
            "围绕用户指定的目标和范围取材、推进。",
            "Use sources and take steps that serve the user’s stated objective and scope."
          ],
          [
            "明确委派任务",
            "Give subagents well-defined work",
            "委派时，明确子代理的任务和交付物。",
            "When delegating, give subagents a clear task and deliverable."
          ],
          [
            "换一种方法",
            "Try a different approach",
            "当前方法反复失败时，换一种方法尝试。",
            "If the current approach keeps failing, try a different one."
          ]
        ]
      }
    ]
  },
  "5.8.1": {
    "title": "命令和编排共用的首次等待说明",
    "tables": [
      {
        "columns": [
          "位置",
          "中文原文",
          "English text"
        ],
        "rows": [
          [
            "首次等待",
            "首次等待内完成就直接返回结果。超时或用户插话时返回 `job_id`，作业在后台继续，结果会自动送达。停止回合只结束等待，可能收不到编号。不要重复启动。",
            "If the job finishes during the first wait, its result comes back directly. A timeout or user interruption returns a `job_id`; the job continues in the background and its result arrives automatically. Stopping the turn ends only the wait and may hide the ID. Don’t start the job again."
          ],
          [
            "有 `job_list`",
            "编号缺失时查 `job_list`。",
            "Use `job_list` to find a missing ID."
          ],
          [
            "有 `job_kill`",
            "要停止作业，调用 `job_kill`。",
            "To stop the job, use `job_kill`."
          ],
          [
            "`yield_ms`",
            "首次等待毫秒数，默认 {defaultYieldMs}，超出 {minYieldMs}–{maxYieldMs} 时按相应边界取值。不是作业时限。",
            "First wait in ms. Default: {defaultYieldMs}. Clamped to {minYieldMs}–{maxYieldMs}. Not a job time limit."
          ],
          [
            "五个基础工具仅在配置降级时追加一次；{detail} 限可公开的原因",
            "配置异常：{detail}。当前使用备用设置，请在设置页修正并保存。",
            "Configuration issue: {detail}. Fallback settings are in use. Correct and save the settings."
          ]
        ]
      }
    ],
    "named": {
      "wait.degraded": {
        "zh": "配置异常：{detail}。当前使用备用设置，请在设置页修正并保存。",
        "en": "Configuration issue: {detail}. Fallback settings are in use. Correct and save the settings.",
        "row": [
          "五个基础工具仅在配置降级时追加一次；{detail} 限可公开的原因",
          "配置异常：{detail}。当前使用备用设置，请在设置页修正并保存。",
          "Configuration issue: {detail}. Fallback settings are in use. Correct and save the settings."
        ]
      },
      "wait.first": {
        "zh": "首次等待内完成就直接返回结果。超时或用户插话时返回 `job_id`，作业在后台继续，结果会自动送达。停止回合只结束等待，可能收不到编号。不要重复启动。",
        "en": "If the job finishes during the first wait, its result comes back directly. A timeout or user interruption returns a `job_id`; the job continues in the background and its result arrives automatically. Stopping the turn ends only the wait and may hide the ID. Don’t start the job again.",
        "row": [
          "首次等待",
          "首次等待内完成就直接返回结果。超时或用户插话时返回 `job_id`，作业在后台继续，结果会自动送达。停止回合只结束等待，可能收不到编号。不要重复启动。",
          "If the job finishes during the first wait, its result comes back directly. A timeout or user interruption returns a `job_id`; the job continues in the background and its result arrives automatically. Stopping the turn ends only the wait and may hide the ID. Don’t start the job again."
        ]
      },
      "wait.jobKill": {
        "zh": "要停止作业，调用 `job_kill`。",
        "en": "To stop the job, use `job_kill`.",
        "row": [
          "有 `job_kill`",
          "要停止作业，调用 `job_kill`。",
          "To stop the job, use `job_kill`."
        ]
      },
      "wait.jobList": {
        "zh": "编号缺失时查 `job_list`。",
        "en": "Use `job_list` to find a missing ID.",
        "row": [
          "有 `job_list`",
          "编号缺失时查 `job_list`。",
          "Use `job_list` to find a missing ID."
        ]
      },
      "wait.yieldMs": {
        "zh": "首次等待毫秒数，默认 {defaultYieldMs}，超出 {minYieldMs}–{maxYieldMs} 时按相应边界取值。不是作业时限。",
        "en": "First wait in ms. Default: {defaultYieldMs}. Clamped to {minYieldMs}–{maxYieldMs}. Not a job time limit.",
        "row": [
          "`yield_ms`",
          "首次等待毫秒数，默认 {defaultYieldMs}，超出 {minYieldMs}–{maxYieldMs} 时按相应边界取值。不是作业时限。",
          "First wait in ms. Default: {defaultYieldMs}. Clamped to {minYieldMs}–{maxYieldMs}. Not a job time limit."
        ]
      }
    }
  },
  "5.8.2": {
    "title": "`async_run`",
    "tables": [
      {
        "columns": [
          "位置",
          "中文原文",
          "English text"
        ],
        "rows": [
          [
            "描述",
            "运行一条 {shell} 命令。",
            "Run a {shell} command."
          ],
          [
            "`command`",
            "要执行的命令。",
            "Command to run."
          ],
          [
            "`description`",
            "用 5–10 个词简述命令要做什么。",
            "Describe the action in 5–10 words."
          ],
          [
            "`workdir`",
            "仅用于本次命令。省略时用会话当前目录，相对路径也从该目录解析。",
            "Directory for this command only. Defaults to the session’s current directory, which also resolves relative paths."
          ],
          [
            "`sandbox_permissions`",
            "仅在沙箱刚拒绝此命令后，申请更宽权限重试原命令一次。须提供 `justification` 并获批准。",
            "Only after a sandbox denial, request a wider mode for one retry of the same command. Requires `justification` and approval."
          ],
          [
            "`justification`",
            "用一句话向用户说明这条命令为什么需要更宽权限。",
            "Explain to the user in one sentence why this command needs wider access."
          ],
          [
            "条件警示",
            "捕获或重定向后没有输出，不能判定命令是否执行。先核退出码和预期变化，必要时另用无副作用、直接显示结果的命令检查。确认能安全重复且已获授权再重试。",
            "Empty captured or redirected output doesn’t show whether the command ran. Check the exit code and expected effects. If needed, run a separate harmless check without capturing output. Retry only if safe and authorized."
          ]
        ]
      }
    ],
    "named": {
      "run.command": {
        "zh": "要执行的命令。",
        "en": "Command to run.",
        "row": [
          "`command`",
          "要执行的命令。",
          "Command to run."
        ]
      },
      "run.description": {
        "zh": "运行一条 {shell} 命令。",
        "en": "Run a {shell} command.",
        "row": [
          "描述",
          "运行一条 {shell} 命令。",
          "Run a {shell} command."
        ]
      },
      "run.descriptionParam": {
        "zh": "用 5–10 个词简述命令要做什么。",
        "en": "Describe the action in 5–10 words.",
        "row": [
          "`description`",
          "用 5–10 个词简述命令要做什么。",
          "Describe the action in 5–10 words."
        ]
      },
      "run.justification": {
        "zh": "用一句话向用户说明这条命令为什么需要更宽权限。",
        "en": "Explain to the user in one sentence why this command needs wider access.",
        "row": [
          "`justification`",
          "用一句话向用户说明这条命令为什么需要更宽权限。",
          "Explain to the user in one sentence why this command needs wider access."
        ]
      },
      "run.sandboxPermissions": {
        "zh": "仅在沙箱刚拒绝此命令后，申请更宽权限重试原命令一次。须提供 `justification` 并获批准。",
        "en": "Only after a sandbox denial, request a wider mode for one retry of the same command. Requires `justification` and approval.",
        "row": [
          "`sandbox_permissions`",
          "仅在沙箱刚拒绝此命令后，申请更宽权限重试原命令一次。须提供 `justification` 并获批准。",
          "Only after a sandbox denial, request a wider mode for one retry of the same command. Requires `justification` and approval."
        ]
      },
      "run.warning": {
        "zh": "捕获或重定向后没有输出，不能判定命令是否执行。先核退出码和预期变化，必要时另用无副作用、直接显示结果的命令检查。确认能安全重复且已获授权再重试。",
        "en": "Empty captured or redirected output doesn’t show whether the command ran. Check the exit code and expected effects. If needed, run a separate harmless check without capturing output. Retry only if safe and authorized.",
        "row": [
          "条件警示",
          "捕获或重定向后没有输出，不能判定命令是否执行。先核退出码和预期变化，必要时另用无副作用、直接显示结果的命令检查。确认能安全重复且已获授权再重试。",
          "Empty captured or redirected output doesn’t show whether the command ran. Check the exit code and expected effects. If needed, run a separate harmless check without capturing output. Retry only if safe and authorized."
        ]
      },
      "run.workdir": {
        "zh": "仅用于本次命令。省略时用会话当前目录，相对路径也从该目录解析。",
        "en": "Directory for this command only. Defaults to the session’s current directory, which also resolves relative paths.",
        "row": [
          "`workdir`",
          "仅用于本次命令。省略时用会话当前目录，相对路径也从该目录解析。",
          "Directory for this command only. Defaults to the session’s current directory, which also resolves relative paths."
        ]
      }
    }
  },
  "5.8.3": {
    "title": "`async_wait`",
    "tables": [
      {
        "columns": [
          "位置",
          "中文原文",
          "English text"
        ],
        "rows": [
          [
            "描述",
            "只等运行中的作业或直接子代理。没有可等的工作就返回，不等未来消息。用户插话会打断等待，排队消息不会。结束等待不停止任务。返回时附上就绪且未交付的作业内容；子代理最终答复另行送达。到期后重新判断是否还需等待，当前阶段完成就报告并结束回合。",
            "Wait only for active jobs or running direct subagents. With no active work, return without waiting for future messages. User steering interrupts the wait; queued messages don’t. Ending the wait doesn’t stop work. Returns ready, undelivered job output. Subagents reply separately. Reassess on timeout. When this stage is done, report and end the turn."
          ],
          [
            "恢复说明",
            "需要补取遗漏内容或核对送达时，指定原作业并传 `wait_ms=0`。恢复副本可能重复，已确认送达的正文不重发。",
            "For missing output or uncertain delivery, name the original job and set `wait_ms=0`. A recovery copy may duplicate content. Confirmed output isn’t resent."
          ],
          [
            "`wait_ms`",
            "必填。0 只检查一次，查不清的状态标为未确认。正数是本次总预算（毫秒），按 {minWaitMs}–{maxWaitMs} 取值。例如 `wait_ms={defaultWaitMs}`。",
            "Required. Use 0 for one check; unresolved states are unconfirmed. Positive values set the total budget in ms, clamped to {minWaitMs}–{maxWaitMs}. Example: `wait_ms={defaultWaitMs}`."
          ],
          [
            "`targets`",
            "省略或传空数组：有可处理消息或作业结果就返回。指定目标：任一目标作业结束或目标子代理有新变化就返回，其他通知不打断等待。",
            "Omit or pass an empty array to return on any actionable message or ready job result. With targets, return when any named job ends or a named subagent reports a change. Unrelated notices don’t interrupt the wait."
          ],
          [
            "`targets[].kind`",
            "`job` 表示作业，`agent` 表示直接子代理。",
            "`job` for a job, `agent` for a direct subagent."
          ],
          [
            "`targets[].id`",
            "作业用 `job_id`，子代理用创建回执中的 `agent_id`，不用名称或路径。",
            "Use `job_id` for a job or the `agent_id` returned at delegation, not the agent’s name or path."
          ]
        ]
      }
    ],
    "named": {
      "waitTool.description": {
        "zh": "只等运行中的作业或直接子代理。没有可等的工作就返回，不等未来消息。用户插话会打断等待，排队消息不会。结束等待不停止任务。返回时附上就绪且未交付的作业内容；子代理最终答复另行送达。到期后重新判断是否还需等待，当前阶段完成就报告并结束回合。",
        "en": "Wait only for active jobs or running direct subagents. With no active work, return without waiting for future messages. User steering interrupts the wait; queued messages don’t. Ending the wait doesn’t stop work. Returns ready, undelivered job output. Subagents reply separately. Reassess on timeout. When this stage is done, report and end the turn.",
        "row": [
          "描述",
          "只等运行中的作业或直接子代理。没有可等的工作就返回，不等未来消息。用户插话会打断等待，排队消息不会。结束等待不停止任务。返回时附上就绪且未交付的作业内容；子代理最终答复另行送达。到期后重新判断是否还需等待，当前阶段完成就报告并结束回合。",
          "Wait only for active jobs or running direct subagents. With no active work, return without waiting for future messages. User steering interrupts the wait; queued messages don’t. Ending the wait doesn’t stop work. Returns ready, undelivered job output. Subagents reply separately. Reassess on timeout. When this stage is done, report and end the turn."
        ]
      },
      "waitTool.id": {
        "zh": "作业用 `job_id`，子代理用创建回执中的 `agent_id`，不用名称或路径。",
        "en": "Use `job_id` for a job or the `agent_id` returned at delegation, not the agent’s name or path.",
        "row": [
          "`targets[].id`",
          "作业用 `job_id`，子代理用创建回执中的 `agent_id`，不用名称或路径。",
          "Use `job_id` for a job or the `agent_id` returned at delegation, not the agent’s name or path."
        ]
      },
      "waitTool.kind": {
        "zh": "`job` 表示作业，`agent` 表示直接子代理。",
        "en": "`job` for a job, `agent` for a direct subagent.",
        "row": [
          "`targets[].kind`",
          "`job` 表示作业，`agent` 表示直接子代理。",
          "`job` for a job, `agent` for a direct subagent."
        ]
      },
      "waitTool.recovery": {
        "zh": "需要补取遗漏内容或核对送达时，指定原作业并传 `wait_ms=0`。恢复副本可能重复，已确认送达的正文不重发。",
        "en": "For missing output or uncertain delivery, name the original job and set `wait_ms=0`. A recovery copy may duplicate content. Confirmed output isn’t resent.",
        "row": [
          "恢复说明",
          "需要补取遗漏内容或核对送达时，指定原作业并传 `wait_ms=0`。恢复副本可能重复，已确认送达的正文不重发。",
          "For missing output or uncertain delivery, name the original job and set `wait_ms=0`. A recovery copy may duplicate content. Confirmed output isn’t resent."
        ]
      },
      "waitTool.targets": {
        "zh": "省略或传空数组：有可处理消息或作业结果就返回。指定目标：任一目标作业结束或目标子代理有新变化就返回，其他通知不打断等待。",
        "en": "Omit or pass an empty array to return on any actionable message or ready job result. With targets, return when any named job ends or a named subagent reports a change. Unrelated notices don’t interrupt the wait.",
        "row": [
          "`targets`",
          "省略或传空数组：有可处理消息或作业结果就返回。指定目标：任一目标作业结束或目标子代理有新变化就返回，其他通知不打断等待。",
          "Omit or pass an empty array to return on any actionable message or ready job result. With targets, return when any named job ends or a named subagent reports a change. Unrelated notices don’t interrupt the wait."
        ]
      },
      "waitTool.waitMs": {
        "zh": "必填。0 只检查一次，查不清的状态标为未确认。正数是本次总预算（毫秒），按 {minWaitMs}–{maxWaitMs} 取值。例如 `wait_ms={defaultWaitMs}`。",
        "en": "Required. Use 0 for one check; unresolved states are unconfirmed. Positive values set the total budget in ms, clamped to {minWaitMs}–{maxWaitMs}. Example: `wait_ms={defaultWaitMs}`.",
        "row": [
          "`wait_ms`",
          "必填。0 只检查一次，查不清的状态标为未确认。正数是本次总预算（毫秒），按 {minWaitMs}–{maxWaitMs} 取值。例如 `wait_ms={defaultWaitMs}`。",
          "Required. Use 0 for one check; unresolved states are unconfirmed. Positive values set the total budget in ms, clamped to {minWaitMs}–{maxWaitMs}. Example: `wait_ms={defaultWaitMs}`."
        ]
      }
    }
  },
  "5.8.4": {
    "title": "`async_agent`",
    "tables": [
      {
        "columns": [
          "位置",
          "中文原文",
          "English text"
        ],
        "rows": [
          [
            "描述",
            "通过 {backend} 启动新的后台子代理，立即返回 `agent_id` 和地址。子代理从父会话当前工作区启动。结果通过消息或完成通知另行送达；最后已向父代理发消息时，完成通知不再附答复。",
            "Start a new background subagent via {backend}. Returns its `agent_id` and address immediately. It starts in the parent session’s current workspace. Results arrive separately by message or completion notice. If the child’s last action was to message its parent, the notice omits the reply."
          ],
          [
            "有 `async_wait`",
            "需要等待时，用 `async_wait`，目标为 `kind=\"agent\"` 和返回的 `agent_id`。",
            "To wait, use `async_wait` with `kind=\"agent\"` and the returned `agent_id`."
          ],
          [
            "支持选模",
            "显式选模须同时给出 `provider` 和 `model`，创建时按当前设置检查。都省略时按配置使用默认值或继承父路由。",
            "To select a model, pass both `provider` and `model`. Current settings are checked at launch. Omit both for configured defaults or inheritance from the parent."
          ],
          [
            "支持选模且有查询入口",
            "可先用 `async_list_subagent_models` 查询可选模型。",
            "Use `async_list_subagent_models` to check available choices first."
          ],
          [
            "后端不支持选模时，替代以上两句",
            "此后端不接受模型或推理强度参数。",
            "This backend doesn’t accept model selection or reasoning effort options."
          ],
          [
            "`description`",
            "用 3–5 个词概括任务，供界面显示。",
            "A 3–5 word task label for display."
          ],
          [
            "`prompt`，独立上下文",
            "子代理看不到本对话。写清任务、必要背景、约束和交付物。",
            "The subagent can’t see this conversation. Include the task, necessary context, constraints, and deliverables."
          ],
          [
            "`prompt`，继承上下文",
            "子代理只继承父会话已结束的回合，首轮没有可继承的对话。写清任务和交付物，列出本轮确定的路径、约束和决定。",
            "The subagent inherits only completed turns. On the first turn there’s no conversation to inherit. Include the task, deliverables, and any paths, constraints, or decisions from this turn."
          ],
          [
            "`name`",
            "同级唯一短名，1–32 个小写字母、数字或连字符，以字母开头。`lead` 为保留名。省略时自动分配。",
            "Unique among siblings. Use 1–32 lowercase letters, digits, or hyphens, starting with a letter. `lead` is reserved. Omit for automatic naming."
          ],
          [
            "`provider`",
            "LLM 供应商 ID。",
            "LLM provider ID."
          ],
          [
            "`model`",
            "该供应商下的准确模型 ID。",
            "Exact model ID for that provider."
          ],
          [
            "`reasoning_effort`",
            "推理强度 ID，须同时指定供应商和模型。已选模型但省略此项时用该模型的默认强度。",
            "Effort ID. Requires both provider and model. Selecting a model without an effort uses that model’s default effort."
          ],
          [
            "`agent_preset`",
            "可选预设：{choices}。省略时使用配置默认值或继承父预设。",
            "Allowed presets: {choices}. Omit for the configured default or the parent preset."
          ]
        ]
      }
    ],
    "named": {
      "agentTool.description": {
        "zh": "通过 {backend} 启动新的后台子代理，立即返回 `agent_id` 和地址。子代理从父会话当前工作区启动。结果通过消息或完成通知另行送达；最后已向父代理发消息时，完成通知不再附答复。",
        "en": "Start a new background subagent via {backend}. Returns its `agent_id` and address immediately. It starts in the parent session’s current workspace. Results arrive separately by message or completion notice. If the child’s last action was to message its parent, the notice omits the reply.",
        "row": [
          "描述",
          "通过 {backend} 启动新的后台子代理，立即返回 `agent_id` 和地址。子代理从父会话当前工作区启动。结果通过消息或完成通知另行送达；最后已向父代理发消息时，完成通知不再附答复。",
          "Start a new background subagent via {backend}. Returns its `agent_id` and address immediately. It starts in the parent session’s current workspace. Results arrive separately by message or completion notice. If the child’s last action was to message its parent, the notice omits the reply."
        ]
      },
      "agentTool.descriptionParam": {
        "zh": "用 3–5 个词概括任务，供界面显示。",
        "en": "A 3–5 word task label for display.",
        "row": [
          "`description`",
          "用 3–5 个词概括任务，供界面显示。",
          "A 3–5 word task label for display."
        ]
      },
      "agentTool.discovery": {
        "zh": "可先用 `async_list_subagent_models` 查询可选模型。",
        "en": "Use `async_list_subagent_models` to check available choices first.",
        "row": [
          "支持选模且有查询入口",
          "可先用 `async_list_subagent_models` 查询可选模型。",
          "Use `async_list_subagent_models` to check available choices first."
        ]
      },
      "agentTool.effort": {
        "zh": "推理强度 ID，须同时指定供应商和模型。已选模型但省略此项时用该模型的默认强度。",
        "en": "Effort ID. Requires both provider and model. Selecting a model without an effort uses that model’s default effort.",
        "row": [
          "`reasoning_effort`",
          "推理强度 ID，须同时指定供应商和模型。已选模型但省略此项时用该模型的默认强度。",
          "Effort ID. Requires both provider and model. Selecting a model without an effort uses that model’s default effort."
        ]
      },
      "agentTool.model": {
        "zh": "显式选模须同时给出 `provider` 和 `model`，创建时按当前设置检查。都省略时按配置使用默认值或继承父路由。",
        "en": "To select a model, pass both `provider` and `model`. Current settings are checked at launch. Omit both for configured defaults or inheritance from the parent.",
        "row": [
          "支持选模",
          "显式选模须同时给出 `provider` 和 `model`，创建时按当前设置检查。都省略时按配置使用默认值或继承父路由。",
          "To select a model, pass both `provider` and `model`. Current settings are checked at launch. Omit both for configured defaults or inheritance from the parent."
        ]
      },
      "agentTool.modelParam": {
        "zh": "该供应商下的准确模型 ID。",
        "en": "Exact model ID for that provider.",
        "row": [
          "`model`",
          "该供应商下的准确模型 ID。",
          "Exact model ID for that provider."
        ]
      },
      "agentTool.name": {
        "zh": "同级唯一短名，1–32 个小写字母、数字或连字符，以字母开头。`lead` 为保留名。省略时自动分配。",
        "en": "Unique among siblings. Use 1–32 lowercase letters, digits, or hyphens, starting with a letter. `lead` is reserved. Omit for automatic naming.",
        "row": [
          "`name`",
          "同级唯一短名，1–32 个小写字母、数字或连字符，以字母开头。`lead` 为保留名。省略时自动分配。",
          "Unique among siblings. Use 1–32 lowercase letters, digits, or hyphens, starting with a letter. `lead` is reserved. Omit for automatic naming."
        ]
      },
      "agentTool.noModel": {
        "zh": "此后端不接受模型或推理强度参数。",
        "en": "This backend doesn’t accept model selection or reasoning effort options.",
        "row": [
          "后端不支持选模时，替代以上两句",
          "此后端不接受模型或推理强度参数。",
          "This backend doesn’t accept model selection or reasoning effort options."
        ]
      },
      "agentTool.preset": {
        "zh": "可选预设：{choices}。省略时使用配置默认值或继承父预设。",
        "en": "Allowed presets: {choices}. Omit for the configured default or the parent preset.",
        "row": [
          "`agent_preset`",
          "可选预设：{choices}。省略时使用配置默认值或继承父预设。",
          "Allowed presets: {choices}. Omit for the configured default or the parent preset."
        ]
      },
      "agentTool.promptInherit": {
        "zh": "子代理只继承父会话已结束的回合，首轮没有可继承的对话。写清任务和交付物，列出本轮确定的路径、约束和决定。",
        "en": "The subagent inherits only completed turns. On the first turn there’s no conversation to inherit. Include the task, deliverables, and any paths, constraints, or decisions from this turn.",
        "row": [
          "`prompt`，继承上下文",
          "子代理只继承父会话已结束的回合，首轮没有可继承的对话。写清任务和交付物，列出本轮确定的路径、约束和决定。",
          "The subagent inherits only completed turns. On the first turn there’s no conversation to inherit. Include the task, deliverables, and any paths, constraints, or decisions from this turn."
        ]
      },
      "agentTool.promptNew": {
        "zh": "子代理看不到本对话。写清任务、必要背景、约束和交付物。",
        "en": "The subagent can’t see this conversation. Include the task, necessary context, constraints, and deliverables.",
        "row": [
          "`prompt`，独立上下文",
          "子代理看不到本对话。写清任务、必要背景、约束和交付物。",
          "The subagent can’t see this conversation. Include the task, necessary context, constraints, and deliverables."
        ]
      },
      "agentTool.provider": {
        "zh": "LLM 供应商 ID。",
        "en": "LLM provider ID.",
        "row": [
          "`provider`",
          "LLM 供应商 ID。",
          "LLM provider ID."
        ]
      },
      "agentTool.wait": {
        "zh": "需要等待时，用 `async_wait`，目标为 `kind=\"agent\"` 和返回的 `agent_id`。",
        "en": "To wait, use `async_wait` with `kind=\"agent\"` and the returned `agent_id`.",
        "row": [
          "有 `async_wait`",
          "需要等待时，用 `async_wait`，目标为 `kind=\"agent\"` 和返回的 `agent_id`。",
          "To wait, use `async_wait` with `kind=\"agent\"` and the returned `agent_id`."
        ]
      }
    }
  },
  "5.8.5": {
    "title": "`async_list_subagent_models`",
    "tables": [
      {
        "columns": [
          "位置",
          "中文原文",
          "English text"
        ],
        "rows": [
          [
            "描述",
            "只读查询子代理模型，不创建子代理或发起推理。无筛选时列供应商。目录收录不等于目标工具获准选择，也不保证远端可用。",
            "Browse subagent models without starting an agent or running inference. With no filters, list providers. A catalog entry doesn’t guarantee permission or service availability."
          ],
          [
            "`provider`",
            "供应商 ID。指定后只查该供应商的模型。",
            "Provider ID. Limit results to this provider."
          ],
          [
            "`model`",
            "指定 `provider` 和准确模型 ID 查看详情及推理强度，不能同时搜索。",
            "Exact model ID. Requires `provider`. Returns details and reasoning efforts. Omit `query`."
          ],
          [
            "`query`",
            "按供应商或模型的 ID、名称搜索，不区分大小写。",
            "Case-insensitive search across provider and model IDs and names."
          ],
          [
            "`target_tool`",
            "要检查的子代理创建工具名。只有一个可识别入口时可省略；否则不推断能否选用。",
            "Name of the delegation tool to check. If omitted, applicability is unconfirmed unless exactly one tool is recognized."
          ],
          [
            "`page`",
            "页码，从 1 开始。",
            "Page number, starting at 1."
          ],
          [
            "`page_size`",
            "每页 1–100 项，默认 20。",
            "Entries per page: 1–100, default 20."
          ],
          [
            "`version`",
            "翻页时沿用原查询条件和上一页返回的版本。版本失效时从第 1 页重查。",
            "For page 2 onward, keep the same filters and pass the previous page’s version. Restart at page 1 if it expires."
          ]
        ]
      }
    ],
    "named": {
      "listModels.description": {
        "zh": "只读查询子代理模型，不创建子代理或发起推理。无筛选时列供应商。目录收录不等于目标工具获准选择，也不保证远端可用。",
        "en": "Browse subagent models without starting an agent or running inference. With no filters, list providers. A catalog entry doesn’t guarantee permission or service availability.",
        "row": [
          "描述",
          "只读查询子代理模型，不创建子代理或发起推理。无筛选时列供应商。目录收录不等于目标工具获准选择，也不保证远端可用。",
          "Browse subagent models without starting an agent or running inference. With no filters, list providers. A catalog entry doesn’t guarantee permission or service availability."
        ]
      },
      "listModels.model": {
        "zh": "指定 `provider` 和准确模型 ID 查看详情及推理强度，不能同时搜索。",
        "en": "Exact model ID. Requires `provider`. Returns details and reasoning efforts. Omit `query`.",
        "row": [
          "`model`",
          "指定 `provider` 和准确模型 ID 查看详情及推理强度，不能同时搜索。",
          "Exact model ID. Requires `provider`. Returns details and reasoning efforts. Omit `query`."
        ]
      },
      "listModels.page": {
        "zh": "页码，从 1 开始。",
        "en": "Page number, starting at 1.",
        "row": [
          "`page`",
          "页码，从 1 开始。",
          "Page number, starting at 1."
        ]
      },
      "listModels.pageSize": {
        "zh": "每页 1–100 项，默认 20。",
        "en": "Entries per page: 1–100, default 20.",
        "row": [
          "`page_size`",
          "每页 1–100 项，默认 20。",
          "Entries per page: 1–100, default 20."
        ]
      },
      "listModels.provider": {
        "zh": "供应商 ID。指定后只查该供应商的模型。",
        "en": "Provider ID. Limit results to this provider.",
        "row": [
          "`provider`",
          "供应商 ID。指定后只查该供应商的模型。",
          "Provider ID. Limit results to this provider."
        ]
      },
      "listModels.query": {
        "zh": "按供应商或模型的 ID、名称搜索，不区分大小写。",
        "en": "Case-insensitive search across provider and model IDs and names.",
        "row": [
          "`query`",
          "按供应商或模型的 ID、名称搜索，不区分大小写。",
          "Case-insensitive search across provider and model IDs and names."
        ]
      },
      "listModels.targetTool": {
        "zh": "要检查的子代理创建工具名。只有一个可识别入口时可省略；否则不推断能否选用。",
        "en": "Name of the delegation tool to check. If omitted, applicability is unconfirmed unless exactly one tool is recognized.",
        "row": [
          "`target_tool`",
          "要检查的子代理创建工具名。只有一个可识别入口时可省略；否则不推断能否选用。",
          "Name of the delegation tool to check. If omitted, applicability is unconfirmed unless exactly one tool is recognized."
        ]
      },
      "listModels.version": {
        "zh": "翻页时沿用原查询条件和上一页返回的版本。版本失效时从第 1 页重查。",
        "en": "For page 2 onward, keep the same filters and pass the previous page’s version. Restart at page 1 if it expires.",
        "row": [
          "`version`",
          "翻页时沿用原查询条件和上一页返回的版本。版本失效时从第 1 页重查。",
          "For page 2 onward, keep the same filters and pass the previous page’s version. Restart at page 1 if it expires."
        ]
      }
    }
  },
  "5.8.6": {
    "title": "`async_workflow`",
    "tables": [
      {
        "columns": [
          "位置",
          "中文原文",
          "English text"
        ],
        "rows": [
          [
            "描述",
            "仅在用户明确要求工作流或大规模多代理编排时使用。脚本在后台协调子代理，不提供文件系统、网络、定时器或 Node.js API。",
            "Use only when the user explicitly requests a workflow or large-scale multi-agent orchestration. The background script coordinates subagents without filesystem, network, timers, or Node.js APIs."
          ],
          [
            "有 `async_agent`",
            "一两个委托用 `async_agent`。",
            "For one or two delegations, use `async_agent`."
          ],
          [
            "无 `async_agent`",
            "不用工作流代替一两个普通委托。",
            "Don’t use a workflow for one or two ordinary delegations."
          ],
          [
            "脚本接口",
            "`await agent(prompt, opts)` 返回最终文本，指定 `schema` 时返回校验后的对象。`opts` 可省略，只接受 `label`、`phase`、`schema`、`provider`、`model`，后两者可单独指定。",
            "`await agent(prompt, opts)` returns final text or, with `schema`, a validated object. Optional `opts` accepts only `label`, `phase`, `schema`, `provider`, `model`. Either route field may be set independently."
          ],
          [
            "结构化结果",
            "`schema` 须以对象为根，仅支持 `type`、`properties`、`required`、`additionalProperties`、`items`、`enum`、`const`、`oneOf` 及常用注解 `description`、`title`、`default`、`examples`。",
            "Use an object-rooted `schema` with only `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `oneOf` and annotations `description`, `title`, `default`, `examples`."
          ],
          [
            "调度与错误",
            "`await pipeline(items, ...stages)` 按条目独立推进，阶段参数为 `(prev, item, index)`。`await parallel(thunks)` 并发执行零参函数并等全部结束。普通失败对应结果为 `null`，失败条目跳过后续阶段。钩子用法错误或超过总量限制会终止脚本。",
            "`await pipeline(items, ...stages)` advances each item independently; stages receive `(prev, item, index)`. `await parallel(thunks)` runs zero-argument functions concurrently and waits for all. Ordinary failures yield `null`; failed items skip later stages. Invalid hook usage or exceeding total limits stops the script."
          ],
          [
            "进度",
            "用 `phase(title)` 标记阶段，`log(message)` 记录进度。",
            "Mark stages with `phase(title)` and report progress with `log(message)`."
          ],
          [
            "`script`",
            "JavaScript 脚本体，可用顶层 `await`，以 `return` 返回可 JSON 序列化的值。不写 TypeScript 或模块导出。",
            "JavaScript body with top-level `await`. End with `return` of a JSON-serializable value. No TypeScript or module exports."
          ],
          [
            "`meta`",
            "单独传入的工作流信息，不写进脚本。",
            "Workflow metadata passed separately from the script."
          ],
          [
            "`meta.name`",
            "简短的工作流名称，用连字符分词。",
            "Short workflow name in kebab-case."
          ],
          [
            "`meta.description`",
            "一句话说明工作流的目的。",
            "One sentence describing the workflow’s purpose."
          ],
          [
            "`meta.whenToUse`",
            "适用条件。",
            "When to use this workflow."
          ],
          [
            "`meta.phases`",
            "可选阶段列表，不决定执行顺序或路由。",
            "Optional stages. These don’t set execution order or routing."
          ],
          [
            "`meta.phases[].title`",
            "非空标题，与 `phase(title)` 严格一致。",
            "Nonempty title matching `phase(title)` exactly."
          ],
          [
            "`meta.phases[].detail`",
            "阶段说明。",
            "Stage details."
          ],
          [
            "`meta.phases[].provider`",
            "阶段标注的供应商 ID。",
            "Provider ID for the stage label."
          ],
          [
            "`meta.phases[].model`",
            "阶段标注的模型 ID。",
            "Model ID for the stage label."
          ],
          [
            "`args`",
            "脚本通过 `args` 读取的 JSON 对象。数组须放在对象内。",
            "JSON object exposed as `args`. Wrap arrays in an object."
          ]
        ]
      }
    ],
    "named": {
      "workflowTool.args": {
        "zh": "脚本通过 `args` 读取的 JSON 对象。数组须放在对象内。",
        "en": "JSON object exposed as `args`. Wrap arrays in an object.",
        "row": [
          "`args`",
          "脚本通过 `args` 读取的 JSON 对象。数组须放在对象内。",
          "JSON object exposed as `args`. Wrap arrays in an object."
        ]
      },
      "workflowTool.description": {
        "zh": "仅在用户明确要求工作流或大规模多代理编排时使用。脚本在后台协调子代理，不提供文件系统、网络、定时器或 Node.js API。",
        "en": "Use only when the user explicitly requests a workflow or large-scale multi-agent orchestration. The background script coordinates subagents without filesystem, network, timers, or Node.js APIs.",
        "row": [
          "描述",
          "仅在用户明确要求工作流或大规模多代理编排时使用。脚本在后台协调子代理，不提供文件系统、网络、定时器或 Node.js API。",
          "Use only when the user explicitly requests a workflow or large-scale multi-agent orchestration. The background script coordinates subagents without filesystem, network, timers, or Node.js APIs."
        ]
      },
      "workflowTool.meta": {
        "zh": "单独传入的工作流信息，不写进脚本。",
        "en": "Workflow metadata passed separately from the script.",
        "row": [
          "`meta`",
          "单独传入的工作流信息，不写进脚本。",
          "Workflow metadata passed separately from the script."
        ]
      },
      "workflowTool.metaDescription": {
        "zh": "一句话说明工作流的目的。",
        "en": "One sentence describing the workflow’s purpose.",
        "row": [
          "`meta.description`",
          "一句话说明工作流的目的。",
          "One sentence describing the workflow’s purpose."
        ]
      },
      "workflowTool.metaName": {
        "zh": "简短的工作流名称，用连字符分词。",
        "en": "Short workflow name in kebab-case.",
        "row": [
          "`meta.name`",
          "简短的工作流名称，用连字符分词。",
          "Short workflow name in kebab-case."
        ]
      },
      "workflowTool.metaPhases": {
        "zh": "可选阶段列表，不决定执行顺序或路由。",
        "en": "Optional stages. These don’t set execution order or routing.",
        "row": [
          "`meta.phases`",
          "可选阶段列表，不决定执行顺序或路由。",
          "Optional stages. These don’t set execution order or routing."
        ]
      },
      "workflowTool.metaWhenToUse": {
        "zh": "适用条件。",
        "en": "When to use this workflow.",
        "row": [
          "`meta.whenToUse`",
          "适用条件。",
          "When to use this workflow."
        ]
      },
      "workflowTool.noAgent": {
        "zh": "不用工作流代替一两个普通委托。",
        "en": "Don’t use a workflow for one or two ordinary delegations.",
        "row": [
          "无 `async_agent`",
          "不用工作流代替一两个普通委托。",
          "Don’t use a workflow for one or two ordinary delegations."
        ]
      },
      "workflowTool.phaseDetail": {
        "zh": "阶段说明。",
        "en": "Stage details.",
        "row": [
          "`meta.phases[].detail`",
          "阶段说明。",
          "Stage details."
        ]
      },
      "workflowTool.phaseModel": {
        "zh": "阶段标注的模型 ID。",
        "en": "Model ID for the stage label.",
        "row": [
          "`meta.phases[].model`",
          "阶段标注的模型 ID。",
          "Model ID for the stage label."
        ]
      },
      "workflowTool.phaseProvider": {
        "zh": "阶段标注的供应商 ID。",
        "en": "Provider ID for the stage label.",
        "row": [
          "`meta.phases[].provider`",
          "阶段标注的供应商 ID。",
          "Provider ID for the stage label."
        ]
      },
      "workflowTool.phaseTitle": {
        "zh": "非空标题，与 `phase(title)` 严格一致。",
        "en": "Nonempty title matching `phase(title)` exactly.",
        "row": [
          "`meta.phases[].title`",
          "非空标题，与 `phase(title)` 严格一致。",
          "Nonempty title matching `phase(title)` exactly."
        ]
      },
      "workflowTool.progress": {
        "zh": "用 `phase(title)` 标记阶段，`log(message)` 记录进度。",
        "en": "Mark stages with `phase(title)` and report progress with `log(message)`.",
        "row": [
          "进度",
          "用 `phase(title)` 标记阶段，`log(message)` 记录进度。",
          "Mark stages with `phase(title)` and report progress with `log(message)`."
        ]
      },
      "workflowTool.scheduling": {
        "zh": "`await pipeline(items, ...stages)` 按条目独立推进，阶段参数为 `(prev, item, index)`。`await parallel(thunks)` 并发执行零参函数并等全部结束。普通失败对应结果为 `null`，失败条目跳过后续阶段。钩子用法错误或超过总量限制会终止脚本。",
        "en": "`await pipeline(items, ...stages)` advances each item independently; stages receive `(prev, item, index)`. `await parallel(thunks)` runs zero-argument functions concurrently and waits for all. Ordinary failures yield `null`; failed items skip later stages. Invalid hook usage or exceeding total limits stops the script.",
        "row": [
          "调度与错误",
          "`await pipeline(items, ...stages)` 按条目独立推进，阶段参数为 `(prev, item, index)`。`await parallel(thunks)` 并发执行零参函数并等全部结束。普通失败对应结果为 `null`，失败条目跳过后续阶段。钩子用法错误或超过总量限制会终止脚本。",
          "`await pipeline(items, ...stages)` advances each item independently; stages receive `(prev, item, index)`. `await parallel(thunks)` runs zero-argument functions concurrently and waits for all. Ordinary failures yield `null`; failed items skip later stages. Invalid hook usage or exceeding total limits stops the script."
        ]
      },
      "workflowTool.schema": {
        "zh": "`schema` 须以对象为根，仅支持 `type`、`properties`、`required`、`additionalProperties`、`items`、`enum`、`const`、`oneOf` 及常用注解 `description`、`title`、`default`、`examples`。",
        "en": "Use an object-rooted `schema` with only `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `oneOf` and annotations `description`, `title`, `default`, `examples`.",
        "row": [
          "结构化结果",
          "`schema` 须以对象为根，仅支持 `type`、`properties`、`required`、`additionalProperties`、`items`、`enum`、`const`、`oneOf` 及常用注解 `description`、`title`、`default`、`examples`。",
          "Use an object-rooted `schema` with only `type`, `properties`, `required`, `additionalProperties`, `items`, `enum`, `const`, `oneOf` and annotations `description`, `title`, `default`, `examples`."
        ]
      },
      "workflowTool.script": {
        "zh": "JavaScript 脚本体，可用顶层 `await`，以 `return` 返回可 JSON 序列化的值。不写 TypeScript 或模块导出。",
        "en": "JavaScript body with top-level `await`. End with `return` of a JSON-serializable value. No TypeScript or module exports.",
        "row": [
          "`script`",
          "JavaScript 脚本体，可用顶层 `await`，以 `return` 返回可 JSON 序列化的值。不写 TypeScript 或模块导出。",
          "JavaScript body with top-level `await`. End with `return` of a JSON-serializable value. No TypeScript or module exports."
        ]
      },
      "workflowTool.scriptApi": {
        "zh": "`await agent(prompt, opts)` 返回最终文本，指定 `schema` 时返回校验后的对象。`opts` 可省略，只接受 `label`、`phase`、`schema`、`provider`、`model`，后两者可单独指定。",
        "en": "`await agent(prompt, opts)` returns final text or, with `schema`, a validated object. Optional `opts` accepts only `label`, `phase`, `schema`, `provider`, `model`. Either route field may be set independently.",
        "row": [
          "脚本接口",
          "`await agent(prompt, opts)` 返回最终文本，指定 `schema` 时返回校验后的对象。`opts` 可省略，只接受 `label`、`phase`、`schema`、`provider`、`model`，后两者可单独指定。",
          "`await agent(prompt, opts)` returns final text or, with `schema`, a validated object. Optional `opts` accepts only `label`, `phase`, `schema`, `provider`, `model`. Either route field may be set independently."
        ]
      },
      "workflowTool.useAgent": {
        "zh": "一两个委托用 `async_agent`。",
        "en": "For one or two delegations, use `async_agent`.",
        "row": [
          "有 `async_agent`",
          "一两个委托用 `async_agent`。",
          "For one or two delegations, use `async_agent`."
        ]
      }
    }
  },
  "5.8.7": {
    "title": "`async_goal`",
    "tables": [
      {
        "columns": [
          "位置",
          "中文原文",
          "English text"
        ],
        "rows": [
          [
            "描述",
            "仅限本会话的顶层 Agent 直接调用。先用 `get_goal` 确认当前目标已暂停，再继续同一目标。只有宿主确认写入才算成功，结果不明时先查状态，不要重试。",
            "Only the top-level agent in this session may call this directly. Check `get_goal` for a paused goal, then resume that same goal. Only a host-confirmed write counts as success. If uncertain, check the state rather than retrying."
          ],
          [
            "`expected`",
            "原样填写最近一次 `get_goal` 返回的 `id` 和 `revision`。",
            "Copy `id` and `revision` unchanged from the latest `get_goal` result."
          ],
          [
            "3.5 允许保留不可用定义时，替代正常描述，不附调用指引。宿主在同一步重试中原样复用旧清单时不要求改写旧描述",
            "目标继续已关闭，当前不能调用此工具。",
            "Goal continuation is off. This tool is unavailable."
          ]
        ]
      }
    ],
    "named": {
      "goalTool.description": {
        "zh": "仅限本会话的顶层 Agent 直接调用。先用 `get_goal` 确认当前目标已暂停，再继续同一目标。只有宿主确认写入才算成功，结果不明时先查状态，不要重试。",
        "en": "Only the top-level agent in this session may call this directly. Check `get_goal` for a paused goal, then resume that same goal. Only a host-confirmed write counts as success. If uncertain, check the state rather than retrying.",
        "row": [
          "描述",
          "仅限本会话的顶层 Agent 直接调用。先用 `get_goal` 确认当前目标已暂停，再继续同一目标。只有宿主确认写入才算成功，结果不明时先查状态，不要重试。",
          "Only the top-level agent in this session may call this directly. Check `get_goal` for a paused goal, then resume that same goal. Only a host-confirmed write counts as success. If uncertain, check the state rather than retrying."
        ]
      },
      "goalTool.expected": {
        "zh": "原样填写最近一次 `get_goal` 返回的 `id` 和 `revision`。",
        "en": "Copy `id` and `revision` unchanged from the latest `get_goal` result.",
        "row": [
          "`expected`",
          "原样填写最近一次 `get_goal` 返回的 `id` 和 `revision`。",
          "Copy `id` and `revision` unchanged from the latest `get_goal` result."
        ]
      },
      "goalTool.unavailable": {
        "zh": "目标继续已关闭，当前不能调用此工具。",
        "en": "Goal continuation is off. This tool is unavailable.",
        "row": [
          "3.5 允许保留不可用定义时，替代正常描述，不附调用指引。宿主在同一步重试中原样复用旧清单时不要求改写旧描述",
          "目标继续已关闭，当前不能调用此工具。",
          "Goal continuation is off. This tool is unavailable."
        ]
      }
    }
  }
}
