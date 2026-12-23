# 安装前依赖检查（requires）

模组在 `module.json` 里声明它需要什么，BAB在**安装之前**检查这台机器，缺东西就不装。

## 1. 声明

```json
"requires": {
  "python": ">=3.10",
  "node": ">=18",
  "executables": ["ffmpeg", "yt-dlp"],
  "ports": [8765],
  "files": ["data/model.bin"]
}
```

全部可选，不写就是不检查。

## 2. 检查规则

| 类型 | 怎么查 | 缺了算 |
| --- | --- | --- |
| `python` | `python --version`，比较版本 | 阻塞 |
| `node` | `node --version`，比较版本 | 阻塞 |
| `executables` | PATH 里找（`exec.LookPath`） | 阻塞 |
| `ports` | 在 `127.0.0.1` 上试监听，能监听就是空闲 | 只警告 |
| `files` | 包内相对路径是否存在 | 只警告 |

- 入口是 `.py` / `.js` / `.ps1` / `.sh` 时，即使没写 `requires` 也会推断出解释器并检查。
- 版本写法接受 `>=3.10`、`3.10`、`3.10.0`；缺的段按 0 比。
- 端口忙、文件还没生成，都不拦安装：模组可能自己创建文件，也可能换个端口重试。

## 3. 两个时机

1. **安装前**：`CheckModuleFile(path)` 解包到临时目录检查，**不写 modules/**；界面列出每一条（✓ / ✗ / !），有阻塞项时「安装」按钮禁用。
2. **启动前**：`StartModule` 再检查一遍目录，缺依赖直接报中文错误，不会拉起一个必崩的进程。

## 4. 返回结构

```json
{
  "ok": false,
  "issues": [{"field": "requires.exe", "message": "找不到可执行文件 ffmpeg"}],
  "warnings": ["端口 8765 已经被占用，模组可能起不来"],
  "requirements": [
    {"kind": "python", "name": "python", "need": ">=3.10", "have": "Python 3.12.1", "ok": true, "blocking": true},
    {"kind": "exe", "name": "ffmpeg", "ok": false, "blocking": true, "message": "找不到可执行文件 ffmpeg", "hint": "安装它并把它加进 PATH，或改用包内自带的副本"}
  ]
}
```

## 5. 边界

- 只读检查，绝不自动安装 Python / Node / 可执行文件。
- 版本探测执行一次并缓存（一次检查内），失败不抛异常，按「找不到」处理。
- BAB不解析 PATH 之外的私有目录；要自带二进制就放进包内、入口直接指过去。

## 6. 测试

`module_requires_test.go` 10 例：版本比较、入口推断、缺可执行文件、python 存在/隐式推断、端口占用只警告、端口空闲、缺文件只警告、目录级阻塞、目录级端口不阻塞。