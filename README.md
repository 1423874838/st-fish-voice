# 对白配音 · Fish Voice

用于 SillyTavern 和 TauriTavern 的前端扩展。副 API 从当前回复中找出对白、说话人和语气，插件把播放按钮放在原台词后面。按角色配置 Fish Audio 音色，支持自动分析、自动合成和逐句点播。两个自动开关初始均关闭。

## 安装

在 SillyTavern 或 TauriTavern 的 **扩展 → 安装扩展** 中粘贴以下仓库地址，确认安装并刷新页面。

```text
https://github.com/1423874838/st-fish-voice
```

也可以从 GitHub 下载 ZIP 后手动安装。若解压出的目录名带有 `-main` 后缀，先将目录改名为 `st-fish-voice`。

- **SillyTavern**　解压 ZIP，把整个 `st-fish-voice` 文件夹放入 `data/<当前用户>/extensions/`。默认用户的入口文件应为 `data/default-user/extensions/st-fish-voice/manifest.json`。刷新酒馆并确认扩展已启用。[扩展目录说明](https://docs.sillytavern.app/for-contributors/writing-extensions/)
- **TauriTavern**　能访问应用数据目录时，把解压出的文件夹放进当前用户的 `extensions` 目录，再重启应用。移动端优先使用上面的仓库地址安装。[第三方扩展加载说明](https://github.com/Darkatse/TauriTavern/blob/main/docs/FrontendGuide.md)

安装后无需构建或运行服务。点击输入框旁 **魔法棒 → 对白配音**，也可以从扩展设置区打开。

## 第一次使用

1. **副 API**　填写兼容 OpenAI 对话补全的 Base URL 和 Key，例如 `https://api.example.com/v1`。初次填好 Key 并离开输入框会自动获取模型，也可点击“获取模型”。从列表选择模型，或手动填写 ID。插件向该地址追加 `/models` 和 `/chat/completions`，请保留服务所需的路径前缀。使用非流式 JSON 响应。
2. **音频 API**　默认地址为 `https://api.fish.audio`，默认模型为 `s3-pro`。填写至少一条 API Key。可添加多条并选用起始 Key。“查询全部余额”并行查询各条 Key，显示可用额度、套餐和状态，具体字段由服务返回。同一账户下的多个 Key 可能共享额度。余额不会相加。
3. **角色音色**　点击“搜索音色”从公开音色库试听并选择，也可手动填写有权使用的 Fish Audio 音色 ID。可为每位角色添加一条记录，如 `小雨|雨姐`。名称或别名精确匹配，忽略英文大小写。未匹配时使用默认音色，默认 ID 留空时省略 `reference_id`，由服务决定音色。
4. 在角色回复右上角的 **… → 麦克风** 点击“分析对白”。对白后出现三角按钮，悬停可查看说话人和带标签台词。点击生成并播放，再点停止。手机若限制首次异步播放，音频就绪后再点一次。
5. 在 **其他设置** 分别启用“正文自动分析”和“语音自动生成”。前者监听新生成的角色回复，跳过开场白、用户消息和系统消息。后者在每次成功分析后逐句合成，不自动播放，手动分析时也有效。两项都可能产生费用。

## 搜索和试听音色

在默认音色或指定角色下点击“搜索音色”，按名称、描述或标签输入关键词，也可按语言筛选。留空搜索可浏览热门音色。点击“试听”播放样音，再点一次停止。点击“使用”会将音色名称与 ID 保存给当前角色或默认音色。已配置的 ID 也可直接试听。

搜索和读取样音信息使用当前 Fish Audio 地址及 Key，服务须支持 [音色搜索](https://docs.fish.audio/api-reference/endpoint/model/list-models) 和 [单个音色详情](https://docs.fish.audio/api-reference/endpoint/model/get-model)。公开样音通过浏览器直接播放，不向样音地址发送 Key。没有样音或无法读取详情时，插件会先询问是否调用 TTS 合成固定短句，确认后可能消耗额度。

## 超过 500 字符的对白

手动点播和自动生成都会对实际发送的文本计数，包括情绪标签、空格和标点。每段最多 500 个 UTF-16 代码单元，部分表情占多个单位。优先按句末标点、换行切分，单句过长时依次尝试分句标点、空格和字符边界。方括号语气标签保持完整。音频 API 中的“分段长度”是 Fish 模型内部的参数，不会改变此限制。

各段使用同一音色和合成参数，依次请求。浏览器将返回的各段音频解码并按原顺序拼成单条单声道 WAV，正文仍只有一个播放按钮。短对白保留所选格式。若中途失败，重新点击时会优先复用仍在缓存中的成功片段。长对白需要浏览器支持 Web Audio 解码所选格式。

## 预设与正则

在“预设”中切换、新建、复制、删除或导入导出 JSON。更改自动保存。每条指令都能选角色、开关、排序和编辑。导出只包含当前预设。可使用随包的 [默认预设](default-preset.json) 恢复初始指令。每次调用依次发送启用条目，最后附上当前角色名、用户名、已知说话人及过滤后的单层正文。

副 API 应按出现顺序返回如下 JSON。重复台词需逐次列出，无对白返回 `{"lines":[]}`。

```json
{
  "lines": [
    { "quote": "“你回来了。”", "speaker": "小雨", "text": "[轻声]你回来了。" }
  ]
}
```

- `quote` 是可在正文中直接找到的连续原文，建议保留外层引号。不要附带动作、称呼前缀或叙述。
- `speaker` 为角色名或别名。`text` 只在原台词中添加方括号语气标签，不能改写、翻译或扩写。不同模型的标签支持可能不同。
- 正则规则按顺序删除匹配片段，仅作用于分析副本。使用 JavaScript 正则，表达式和标志分开填写，不加首尾斜杠。可在本地预览。例如表达式 `<status\b[^>]*>[\s\S]*?</status>` 配合 `gi` 可排除状态栏。
- 插件通过原文位置映射写入标记，示例为 `“你回来了。”⟦FV1：小雨｜[轻声]你回来了。⟧`。特殊字符会转义。编辑消息或导出聊天时能看到这些标记。正常生成时，扩展通过酒馆生成拦截器移除提示词副本里的标记。其他读取原始消息的扩展仍可能看到标记。
- 再次点楼层麦克风会先从分析输入移除旧标记，验证完成后一次替换当前候选回复中的结果。模型明确返回空数组会清除旧标记。请求失败、格式错误、所有台词都无法匹配或楼层已变动时，不写入新结果。部分匹配时只写入通过校验的台词。若宿主正显示独立译文，按钮会集中到该楼层译文下方。

## 服务、缓存与排错

- 默认直连，检测到 TauriTavern 时首次配置默认启用宿主转发。副 API 与 Fish Audio 可分别开关。直连遇到浏览器跨域限制时，可在支持的宿主上启用“使用酒馆 /proxy 转发”。SillyTavern 需已配置可用的 CORS 代理。TauriTavern 可能首次询问目标来源授权。仅允许可信地址。[TauriTavern 宿主接口说明](https://github.com/Darkatse/TauriTavern/blob/main/docs/FrontendHostContract.md)
- Key 随酒馆扩展设置明文保存，可能出现在设置备份里。更换服务域名时清空相应密钥。不要分享包含密钥的设置或备份。插件不内置第三方转发站。副 API 接收上述分析输入，音频服务接收带语气标签的台词、音色 ID 和合成参数。
- 合成请求为 `POST /v1/tts`。可选 MP3、WAV、Opus、采样率、码率、语速、音量、语言、延迟、分段、温度、Top P、重复惩罚和文本规范化。Free 模型省略语速和音量，低延迟改用均衡。若设备无法播放 Opus，请尝试 MP3。[Fish Audio TTS 文档](https://docs.fish.audio/api-reference/endpoint/openapi-v1/text-to-speech)
- 余额接口使用 `GET /wallet/self/api-credit?check_free_credit=true` 和可选的 `GET /wallet/self/package`。部分中转或密钥权限不支持查询。合成时遇到 HTTP 402 或明确的额度错误，会按顺序尝试其余不同的 Key，并记住成功的 Key。普通限流、认证错误或网络超时不触发轮换。
- 语音按地址、模型、音色、台词及参数复用。支持 Web Crypto 和 IndexedDB 时持久化在本机，最多 160 条、共 100 MB。受限环境退回内存缓存。可在“其他设置”清除本机缓存。缓存不会随聊天文件同步，清除或更换设备后可能需要再次付费生成。
- 如果正文很长导致 JSON 截断，请提高副 API 输出上限或用正则排除无关内容。若只看到标记，检查扩展是否启用、其他正则是否改写标记，以及宿主主题是否保留标准消息正文区域。

## 开发与验证

源码目录下执行 `npm test` 可运行核心测试。浏览器集成测试使用本机 Chrome 和 Playwright，确保 `require('playwright')` 可用后执行 `npm run test:browser`。测试用模拟宿主、模拟 API 和静音 WAV，不请求真实账户。

正文标注与音色路由参考 [ST-iPhonie](https://github.com/hey8v0/ST-iPhonie)，Fish 参数和钱包查询参考 [st-immersive-sound](https://github.com/damoshen123/st-immersive-sound)。
