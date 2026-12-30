# 参与与维护

本项目由个人维护，暂不接受外部 PR。欢迎通过 [GitHub Issues](https://github.com/MC5Spear/dsh-async-tools/issues) 反馈问题。请提供插件、DSH 和 Node.js 的版本，以及能重现问题的最短操作步骤。请先删去凭据、私有地址和无关的会话内容。

## 准备开发环境

[需求规格](docs/requirements.md)定义行为，[架构设计](docs/design.md)说明实现。修改文档时请参照[公开文档原则](docs/documentation-principles.md)。本版以 DSH `0.4.0-rc.2` 为测试基线并同步校验 `0.4.0-rc.1`。Node.js 要求见 [package.json](package.json)。

在新克隆的仓库中安装开发依赖和测试宿主。不要跳过宿主的对等依赖（`peerDependencies`），集成测试会用到其中的命令执行和会话服务。在 PowerShell 中运行以下命令。

```powershell
npm.cmd install --ignore-scripts --no-save "@deepseek-ai/dsh@0.4.0-rc.2"
npm.cmd run build
npm.cmd run check
npm.cmd run check:preset
npm.cmd test
```

构建用 esbuild 将 `client/` 中的组件和样式合成 `client.js`。React 与界面控件由 DSH 加载。编辑组件或翻译后，请重新构建并将生成文件与源码一起提交。

`check` 检查源码语法、浏览器模块、服务端入口及中英文占位符。`check:preset` 默认使用项目中安装或链接的 DSH，打印实际版本，并将两个插件预设与对应的官方预设逐项比较。升级测试宿主时，请核对上游预设的变化，保留官方新增功能。

要校验另一份 DSH 发行包，可运行 `npm.cmd run check:preset -- --host "<发行根目录>"`，或将环境变量 `DSH_HOST` 设为该目录。目录下应有 `node_modules/@deepseek-ai/dsh`。

`npm.cmd test` 运行所有单测和宿主集成用例。可用 `npm.cmd run test:host` 单独检查实际进程、子代理和设置热更新。测试会在当前工作树的临时目录中启动短命令，不需要模型密钥。

## 验证安装包

先构建，再用 `npm.cmd pack --ignore-scripts` 生成候选包。请在独立的 DSH Web 测试环境中按[首页](README.md)安装，使用专用工作目录、会话库和空闲的本地端口。

- 在桌面和窄屏切换浅色、深色主题，检查插件图标和设置布局。用多个预设测试异步提问的多选与清空、优化规则的添加与删除。更换预设后核对自选条目，再分别检查放弃和保存后刷新页面的结果。
- 运行一条超过首次等待时间的短命令，核对后台列表、完成卡片和输出。再检查插话、结束等待和显式停止的区别。
- 切换会话内的异步提问开关，验证倒计时、暂停、超时补答。重启同一个测试环境后，核对会话开关仍生效。
- 结束后停止测试服务并确认端口不再监听。只提交源码、构建结果和公开资料，安装包、测试记录、依赖及登录信息留在版本库之外。

发布前核对[常见问题与限制](docs/issues.md)、中英文首页、变更记录及第三方许可。
