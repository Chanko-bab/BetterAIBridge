live2dcubismcore.min.js
=======================

来源：Live2D Cubism SDK for Web 的 Core/live2dcubismcore.min.js（带 Memory 适配层）
获取方式：取自本机已有的 Python 版 BAB 产物
        E:\MyPrograme\BetterAIBridge-Python版\BAB-build\vendor\live2dcubismcore.min.js
        （2026-12-05 核对，与 jingyu-live2d-agent-main\web\vendor\ 下同名文件哈希一致）
sha256：25AE938CB4FE282CE189B357BCC97E603D1E1F7EC78BF04150D401C23CDC792F
大小：207,155 B

为什么不用 npm 的 live2dcubismcore@1.0.2：那份（150,388 B，sha 29b32715…）没有
Live2DCubismCore.Memory.initializeAmountOfMemory，Cubism 框架 initialize 时会抛
「Cannot read properties of undefined (reading 'initializeAmountOfMemory')」，
表现为「Failed to start up Cubism framework.」。必须用这份完整 Core。

用途：给 PixiJS 的 Live2D 引擎提供 Live2DCubismCore 全局对象。启动器不内置模型，
只内置这一份运行时。

许可：Live2D Cubism Core 归 Live2D Inc. 所有，按 Cubism SDK Release License 使用；
个人与年营收低于 1000 万日元的经营者免许可费。分发应用时需保留版权声明，
具体条款见 https://www.live2d.com/eula/live2d-proprietary-software-license-agreement_cn.html

注意：不要把这个文件放进 frontend/public/live2d/，那个前缀被数据根的模型文件服务接管。
