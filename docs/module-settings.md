# 模组设置（config_schema）

启动器不猜字段名。模组自己在包里声明设置，启动器只负责渲染、校验、落盘。

## 1. schema 文件

按顺序取第一个存在的：

1. `settings.schema.json`
2. `config_schema.json`
3. `schema.json`

顶层可以写成 `{"title": "...", "fields": [...]}`，也可以直接写数组。字段：

| 键 | 类型 | 说明 |
| --- | --- | --- |
| `key` | string | 必填，写进 config.json 的键 |
| `label` | string | 人看的名字，空则回退 key |
| `type` | string | `string` / `text` / `password` / `number` / `boolean` / `select`，未知类型按 string |
| `help` | string | 字段下方的浅色说明 |
| `default` | any | 首次打开时显示的值 |
| `options` | array | select 用，`[{value,label}]` 或字符串数组 |
| `required` | bool | 空值不允许保存 |
| `secret` | bool | 不回传、不回显；password 默认按 secret 处理 |
| `min` / `max` | number | number 的范围 |

## 2. config.json

- 位置：`<data>/modules/<id>/config.json`。
- 权限：0600（Unix）；Windows 走 ACL 继承。
- 写入：临时文件 + rename，避免写一半断电留下坏文件。
- 模组自己写进去的未知键会被保留，启动器只覆盖它认识的键。

## 3. 密码字段

- 读：`ModuleSettings` 不返回密码明文，只返回 `secretSet[key] = true`。
- 写：提交空字符串 = 不修改，保留旧值；提交非空 = 覆盖。
- 前端把密码框渲染成空值 + 占位符「已保存，留空则不修改」。

## 4. 校验

- `required` 且空 → 报错。
- `select` 的提交值必须在 options 里。
- `number` 必须能解析成数字，且在 `min`/`max` 内。
- 多条错误合并成一句中文，弹 toast，不关闭表单。

## 5. 没有 schema 的模组

`HasSchema=false`，表单里写明「这个模组没有声明设置」，保存按钮不出现。旧模组不会因此坏掉。

## 6. 测试

`module_settings_test.go` 7 例：secret 遮蔽与 SecretSet、空 secret 保留旧值 + 未知键保留 + 字符串转数字 + 无 .tmp 残留、number 范围 / 非数字 / 必填、select 选项校验、无 schema 如实说明且拒绝保存、未安装 / 非法 id、schema 字段键。

## 7. 边界

- 只读写 `config.json`，不碰模块的 `data/`。
- 不启动模组、不联网；保存后模组自己决定何时重读。