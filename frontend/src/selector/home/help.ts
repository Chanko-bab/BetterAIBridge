// #BAB主页 · #主页
/**
 * BAB主页「说明」帷幕的正文。
 *
 * 这是用户第一次点开 BAB主页 的「说明」时看到的上手说明，不是开发者文档。
 * 每块是一个独立命名的内容模块，按 HELP_MODULES 的顺序渲染成一个滚动页。
 */

export type HelpModuleId =
    | "about"
    | "start"
    | "home"
    | "panel"
    | "chat-voice"
    | "live2d"
    | "pbab"
    | "data-privacy"
    | "faq";

export type HelpModule = {
    id: HelpModuleId;
    title: string;
    body: string;
};

export const HELP_MODULES: readonly HelpModule[] = [
    {
        id: "about",
        title: "认识 BAB",
        body: `
            <p><b>BAB</b>（全名 BetterAIBridge）是 Windows 上的本地优先 AI 陪伴程序。每个智能体有自己的资料、模型连接和独立运行进程，能聊天、拥有记忆和情绪、挂上 Live2D 立绘，也能用 PBAB 模组扩展本事。</p>
            <p>人格、记忆、情绪、关系和立绘等数据保存在本机；聊天内容会发往你为该智能体选择的模型服务，选择 Edge 在线朗读时，待朗读的文字也会交给在线语音服务。</p>
            <p>它可以当日常陪伴和角色创作的小天地。遇到医疗、心理、法律或金融问题，请找有资质的专业人士。</p>
            <h3>开源致谢</h3>
            <p>BAB 的桌面、渲染与声音，也借了不少开源朋友的光。随程序使用的开源项目包括：</p>
            <ul>
                <li><b>桌面与系统：</b>Go 标准库与运行时（BSD-3-Clause）、Wails v3.1.0（MIT；内含 go-common-file-dialog，MIT；webview2/webviewloader，ISC）、go-ole v1.3.0（MIT）、google/uuid v1.6.0（BSD-3-Clause）、gorilla/websocket v1.5.3（BSD-2-Clause）、golang.org/x/sys v0.48.0（BSD-3-Clause）。</li>
                <li><b>语音：</b>edge-tts-go v0.0.3（许可证文件为 LGPL-3.0）。</li>
                <li><b>前端与舞台：</b>@wailsio/runtime 3.1.0、pixi.js 8.23.0、untitled-pixi-live2d-engine 1.5.1、@pixi/sound 6.0.3、@xmldom/xmldom 0.8.15、colord 2.14.1、eventemitter3 5.0.4、gifuct-js 2.1.2、ismobilejs 1.1.1、js-binary-schema-parser 2.0.3、parse-svg-path 0.2.0，均为 MIT；earcut 3.2.4（ISC）；tiny-lru 11.4.7（BSD-3-Clause）。</li>
                <li><b>字体：</b>Inter（SIL OFL 1.1）。</li>
            </ul>
            <p>开发与构建还使用了 TypeScript、Vite、Vitest、Playwright、Rolldown 等开源工具。感谢这些项目的作者与贡献者；各项目的版权归原作者所有，使用遵循各自的许可证。</p>
            <p>完整的组件版本、版权声明与许可证原文，见随程序附带的 <code>THIRD-PARTY-NOTICES.md</code>。</p>
        `,
    },
    {
        id: "start",
        title: "从这里开始",
        body: `
            <ol>
                <li>在 <b>BAB主页</b> 点「新建智能体」，跟着向导完成身份确认、两页生成、档案确认和场景确认。模型连接、用户与角色资料都在这里填。</li>
                <li>回到 BAB主页，点新朋友的卡片进入它的<b>控制面板</b>。</li>
                <li>先到「设置 → 模型」核对 API 地址、模型和 API Key，再点保存；语音在同页的「语音」区按需设置。</li>
                <li>转到「聊天」，输入想说的话：Enter 发送，Shift+Enter 换行。</li>
            </ol>
            <p class="help-note">新建向导默认使用 DeepSeek 的 <code>https://api.deepseek.com/v1</code> 与 <code>deepseek-flash</code> 模型；在「设置 → 模型」里也可以改用其他 OpenAI 兼容服务。创建前，记得在「智能体档案」页确认人格和身份——向导提示它们创建后就固定啦，模型连接和场景还能再调。</p>
        `,
    },
    {
        id: "home",
        title: "BAB主页",
        body: `
            <p>卡片会自己刷新运行状态，点一下就能进门。</p>
            <ul>
                <li>在卡片上点右键，可以找到<b>详情</b>、<b>打开控制面板</b>、<b>状态</b>（在线 / 忙碌）、<b>打开数据目录</b>、<b>存档</b>、<b>删除</b>和<b>退出</b>。</li>
                <li>「存档」导出当前智能体的 <code>.babpak</code> 文件；页面底部的「导入存档」负责把它带回来，导入前会先检查存档内容。</li>
                <li>「检查更新」会读取最新版本信息；发现新版本时打开下载页，由你决定要不要下载。</li>
                <li>底部的「设置」是 BAB 整机设置，当前包含「开机自启 BAB」；单个智能体的资料、模型、语音和外观，在它自己的控制面板里管理。</li>
            </ul>
        `,
    },
    {
        id: "panel",
        title: "控制面板",
        body: `
            <p>控制面板有九个固定入口，像一排抽屉，各管一件事：</p>
            <ul>
                <li><b>聊天</b>：对话、文件与语音；右侧的<b>保姆栏</b>展示运行情况。</li>
                <li><b>关系网</b>：只读查看对不同对象的印象、感觉和已知事实。</li>
                <li><b>记事本</b>：只读查看「重要记忆」。关系网和记事本负责记，你负责看。</li>
                <li><b>文件夹</b>：管理这个智能体的文件；删除的文件会进入程序内回收站，可以还原。</li>
                <li><b>立绘</b>：导入模型、标定接线、调整显示与背景，也可以打开独立立绘窗。</li>
                <li><b>PBAB</b>：安装、卸载、绑定与换选模组。</li>
                <li><b>设置</b>：资料、场景、自启、状态、模型、情绪底色、语音、记忆与归档、桥权限、运行时。</li>
                <li><b>外观界面</b>：主题、字体与字号、背景图册、窗口档位。</li>
                <li><b>日志</b>：控制面板日志、信息统筹上下文与日志、模组审计。</li>
            </ul>
            <p>中间一栏留给模组：绑定、选中它，或把它选为门使用者后，入口就会出现；点进去是这条模组自己的页面。</p>
            <p class="help-note">关掉控制面板主窗，只是把它收进托盘，智能体继续上班；想让它下班，请在托盘菜单里点「退出」。小贴士：Alt+1 至 Alt+9 可以按顺序切换九个固定入口。</p>
        `,
    },
    {
        id: "chat-voice",
        title: "聊天与语音",
        body: `
            <p>在<b>聊天</b>页可以发文字，也可以点「文件」把本机图片、视频或文档一起带上。草稿和待发附件按智能体保存，切到别的页面再回来，它们还在原地等你。</p>
            <ul>
                <li><b>按住说话</b>：按住按钮录音，由识别引擎把语音转成文字。</li>
                <li><b>朗读</b>：打开后，回复会尝试用选定的朗读引擎播放。</li>
                <li><b>保姆栏</b>：在聊天页右侧，展示运行事实，方便你确认模型、语音、记忆和模组的状态。</li>
            </ul>
            <p>在「设置 → 语音」可以选朗读和识别引擎，设置音色、语速，打开「朗读回复」「声音波动」，再点「试听一句」。</p>
            <p><b>朗读</b>可选 Windows 系统自带、Edge 在线（需要联网）、OpenAI 兼容接口，或离线 TTS 包。离线朗读包要先下载或导入，当前的 piper 中文离线包约 80 MB。</p>
            <p><b>识别</b>可选 Windows 系统自带或 OpenAI 兼容接口。本地离线识别目前是占位能力，可以先用 Windows 系统识别，或者接上 OpenAI 兼容接口。</p>
        `,
    },
    {
        id: "live2d",
        title: "立绘",
        body: `
            <p>想让新朋友站到屏幕里？到<b>立绘</b>页导入包含完整资源的 Live2D 模型 ZIP，就能查看模型信息，也可以替换或移除模型。</p>
            <ul>
                <li>模型、贴图、动作和素材的授权由使用者确认；BAB 提供运行库，角色模型来自你的导入。</li>
                <li>模型显示后，如果动作或表情和预期不一样：先核对模型本身有没有这个参数或动作，再用「自动接线」，或打开「手动接线」逐项设定参数与方向。</li>
                <li>标定和模型绑定；换了新模型，记得重新接一次线。所谓“立绘不动，先查线路；表情不对，先问模型会不会”。</li>
                <li>在立绘页可以调整机体、档位、视图、表情与动作相关设置，以及舞台背景。</li>
                <li>想把角色放到桌面时，在「窗口设置」里点「打开独立窗口」；它展示主立绘页的最终画面。</li>
            </ul>
        `,
    },
    {
        id: "pbab",
        title: "PBAB、模组与门",
        body: `
            <p><b>PBAB</b> 页负责给模组办入住和分房间：安装、卸载、绑定与换选 <code>.pbab</code>。安装前会检查版本、依赖与冲突，通过后装进数据目录；卸载时可以按提示保留备份。</p>
            <ul>
                <li><b>绑定类</b>：绑定给一个智能体使用。</li>
                <li><b>共用 / 共处类</b>：通过「选中 / 换选」确定一起使用它的智能体。</li>
                <li><b>门类</b>：门是 BAB 的能力接口，比如语音朗读；被选为「门使用者」的智能体，会使用这条模组提供的门实现。</li>
            </ul>
            <p>装好后，中栏里暂时没有入口？先到 PBAB 页把模组绑定给当前智能体，或把当前智能体选中；门类还要把当前智能体选为门使用者。入口出现后，进到模组自己的页面，在右上角点「启用 / 停用」。启用会同时拉起模组进程，停用会停止进程并关闭。</p>
            <p>模组的功能、上下文、配置、日志、会话、动作、审计和「测试调用」，都住在它自己的页面里；PBAB 页负责装卸与绑选。</p>
            <p>门模组只对选中的门使用者生效，其他智能体走 BAB 的默认槽位。BAB 自带的门实现目前只有 <code>tts</code>；其他门在没有可用模组时，可能提示尚未实现或不可用。装模组像请新室友进门：先看来源，再认版本，相处更安心。</p>
        `,
    },
    {
        id: "data-privacy",
        title: "数据与隐私",
        body: `
            <p>数据默认住在 <code>%LOCALAPPDATA%\\BetterAIBridgeNext</code>。启动前设置环境变量 <code>BAB_DATA_ROOT</code>，或用 <code>--data &lt;目录&gt;</code>，就能把它安顿到别的可写目录。智能体索引、人格、配置、聊天记录、记忆、情绪、立绘和模组等数据都在这个数据根里。</p>
            <p>本地优先不代表全程离线：对话和所选附件会发送给你为该智能体配置的模型服务；选择 Edge 在线朗读时，待朗读的文字也会交给在线语音服务；检查更新会访问项目发布页。</p>
            <p>API Key 保存在本机配置文件中，用来访问你选择的模型或语音服务。导出存档时默认不带 API Key；勾选「包含 API Key」后，拿到存档的人也能用这份额度，记得把它当密码保管。</p>
            <p>备份这件事，平时容易忘，想起来时常常已经晚了：在 BAB主页右键卡片选「存档」可以备份一个智能体；整机备份时，先退出所有 BAB 进程，再复制整个数据根。</p>
            <p>删除智能体前请先备份。删除会把原目录移进数据根的 <code>.trash</code> 文件夹——那是程序自己的回收位置，和 Windows 回收站分属两个次元。</p>
        `,
    },
    {
        id: "faq",
        title: "常见问题",
        body: `
            <dl>
                <dt>它没回你？先去「设置 → 模型」看看钥匙有没有插上。</dt>
                <dd>检查 API 地址、模型和 API Key 是否填写并保存。未配置 Key 时，智能体不会回复；接口走不通或凭据无效时，按界面报错和日志排查。</dd>
                <dt>模组装好了，中栏里怎么找不到它？</dt>
                <dd>先到 PBAB 页把它绑定给当前智能体，或选中当前智能体；门类还要把它设为门使用者。入口出现后，到该模组自己的页面点「启用」。</dd>
                <dt>窗口边角为什么拖不动？</dt>
                <dd>0.7.0 使用四档窗口布局。到「外观界面 → 窗口」选择紧凑、标准、宽屏或全屏，也可以把窗口拖到屏幕顶部最大化；标题栏仍然可以拖动窗口。</dd>
                <dt>语音怎么没声音，或者说了没识别？</dt>
                <dd>到「设置 → 语音」检查「启用语音」「朗读回复」、引擎状态和系统设备，再点「试听一句」。Edge 在线需要联网；离线朗读要先下载或导入离线 TTS 包；本地离线识别尚未完成，可先用 Windows 系统识别或 OpenAI 兼容识别。</dd>
            </dl>
        `,
    },
];

function renderHelpModule(module: HelpModule): string {
    return `<section data-help-module="${module.id}">
            <h2>${module.title}</h2>
            ${module.body.trim()}
        </section>`;
}

export function helpDocMarkup(): string {
    return `<article class="help-doc" data-testid="help-doc">
        <header class="help-doc-head">
            <h1>BAB 使用说明</h1>
            <p class="help-lead">欢迎来到 BAB！来认识一位有记忆、有脾气、也有自己小世界的新朋友。</p>
        </header>

        ${HELP_MODULES.map(renderHelpModule).join("\n\n        ")}

        <footer class="help-foot">版本 0.7.0 · 读完了，去「聊天」和它打个招呼吧。</footer>
    </article>`;
}
