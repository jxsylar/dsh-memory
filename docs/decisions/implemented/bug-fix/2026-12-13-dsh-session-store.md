# Desktop 0.3.0-rc.1 的 Session 与 RPC 兼容性

## Problem

DSH 将 `foldSurface` 从 `dsh-session` 移至 `dsh-session-store`，旧的 ESM 具名导入使整个 Host 入口失效。手写声明和测试替身仍提供旧导出。恢复启动后，v4 持久化还会拒绝 `kind: plugin` 的 worker 消息，旧的冷会话标题缓存方法也已移除。

两个基线版本的通用 RPC 都只接收 channel 和 handler。传入第三个 `authority` 参数无法限制调用来源。

## Decision

检查 Session 模块命名空间，旧版有折叠函数时直接使用，否则加载新版公开入口。交给宿主应用已注册的消息投影和替换区间校验。按 DSH 对第三方消息的 v4 迁移规则写入 `plugin:dsh-memory`，回放时同时识别旧插件来源。标题只查询宿主的实时投影或持久化缓存。

Host 仅在回环监听且不接受远程可信主机时挂载 Memory RPC，拒绝非 owner 的 Peer。保留[旧版 Connection 补丁](2026-10-18-desktop-connection-webstartup.md)。

## Alternatives considered

- 只静态导入新包会使尚未拆包的旧宿主无法启动。
- 自行重放替换、忽略折叠错误会绕开宿主校验，可能重复引入已被摘要替换的消息。
- Browser 的回环判断只影响界面，不能保护直接 RPC 调用。

## Consequences

启用远程监听或远程可信主机的部署不注册记忆管理接口。Headless 的 Prompt 和 Tool 保持独立。构建后需用真实模块验证导入，并在隔离目录内验证 worker 落盘与回放，见[开发指南](../../../development.md)。
