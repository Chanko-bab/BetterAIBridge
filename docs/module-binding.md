# 模组绑定与使用者（0.7.0 当前口径）

> 本文替代早期 `exclusive / shared / service` 三态文档。**旧版三态已作废**，当前以四类框架为准；完整协议见 [module-protocol.md](module-protocol.md) §4.7、§4.14 与 [术语表.md](术语表.md)。

## 1. 四类框架

| 类（`framework.type`） | 界面叫法 | 使用者怎么定 | PBAB 行操作 |
|---|---|---|---|
| `bound`（含缺 framework 的旧包） | 绑定模组 | 绑定一个使用者 | 绑定 / 解绑 / 卸载 |
| `shared-common` | 共用模组 | 选中多个使用者 | 选中 / 换选 / 卸载 |
| `shared-coexist` | 共处模组 | 选中多个使用者（含在场、成员互知） | 选中 / 换选 / 卸载 |
| `unbound`（别名 `gate`） | 门模组 | 门声明的使用者（所有门统一按选中的使用者路由） | 换选 / 卸载 |

- 统一叫**使用者**；“采用者 / 主人 / 全员”是旧称，不再出现在界面与新文案里。
- 绑定、选中、换选只决定“谁使用这个模组”，决定菜单入口与门路由；**不再要求额外启用**。
- 模组页的「启用 / 停用」是唯一开关：启用会同时开启模组并拉起进程；停用会停止进程并关闭。PBAB 不再放启用/启动按钮。
- 门模组有自己的模组页（信息/配置/日志）；门的详情在模组页第一栏，PBAB 下方保留只读门总览。门的采用者都是「选中的使用者」，未选中的走默认槽位（占位门没有系统实现）。

## 2. 存在哪

- `<数据根>/bindings.json`：保存每个模组的启用、绑定使用者/成员等绑定态（字段名 `enabled`、`boundTo`、`members` 等为兼容旧数据保留）。
- `<数据根>/gates.json`：保存各门选中的使用者（`adopters`）。
- `<数据根>/modules/<id>/`：模组本体与目录级配置；数据根下所有智能体共享同一份已安装列表，区别只在使用者名单。

## 3. 接口（沿用字段名，不改旧数据）

- `AppService.ListModules()`：返回 `boundTo` / `boundName` / `boundToMe`、`members`、`enabled`、`gateViews` 等视图字段。
- `AppService.BindModule(id)` / `UnbindModule(id)`：只对绑定类生效，把当前智能体绑定/解绑为唯一使用者；非绑定类拒绝并提示用「选中/换选」。
- `AppService.SetModuleMembers(id, slugs)`：共用/共处类的使用者名单（`members`）。
- `AppService.SetGateAdopters(gate, slugs)`：门使用者（所有门类型统一；占位门也可选）。
- `AppService.SetModuleEnabled(id, bool)`：模组页启停；启用后拉起进程由前端再调 `StartModule`，停用会停进程。`StartModule` 后端仍要求已启用。

## 4. 当前不做 / 注意

- 旧 `exclusive/shared/service` 类型兼容仅用于读旧包/旧数据，不再作为新模组分类。
- 存档导入不带模组绑定快照（绑定/选中在 PBAB 页手工设）；旧文档里“预留”的说法不再适用当前功能列表。
- 模组页显示的使用者名单只读；修改在 PBAB 页「绑定/选中/换选」。

## 5. 测试

`module_test.go`、`module_select_test.go`、`module_install_binding_test.go`、`gate_store_test.go`、`gate_route_test.go`、`framework_packages_test.go`、`framework_protocol_test.go`：绑定/解绑、选中/换选、门路由、启用/停用与启动、卸载清理。
