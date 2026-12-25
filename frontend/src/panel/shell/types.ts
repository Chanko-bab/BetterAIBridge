// #控制面板 · #外壳
export type AgentView = {
    slug: string;
    name: string;
    avatar?: string;
    avatarData?: string;
    personality?: string;
    style?: string;
    relation?: string;
    gender?: string;
    race?: string;
    identity?: string;
    speechFeature?: string;
    age?: string;
    height?: string;
    weight?: string;
    isNew: boolean;
    lastUsed?: string;
    running: boolean;
    presence?: string;
    persona?: string;
    autoStart?: boolean;
    dataRoot?: string;
    needsSetup?: boolean;
    setupFields?: string[];
    mandatory?: boolean;
};

export type ArchiveChatStat = {lines: number; first_at?: string; last_at?: string};
export type ArchiveMemoryStat = {lines: number; days: number; digests: number};
export type ArchiveInfo = {
    path: string;
    format: string;
    name: string;
    appVersion?: string;
    created?: string;
    files: number;
    bytes: number;
    unpacked: number;
    hasKey: boolean;
    hasAvatar?: boolean;
    legacy: boolean;
    chat?: ArchiveChatStat;
    memory?: ArchiveMemoryStat;
    warning?: string;
    template?: boolean;
    blank?: string[];
    needsSetup?: boolean;
    mandatory?: boolean;
    missing?: string[];
};
export type ImportReport = {
    at: string;
    format: string;
    name: string;
    slug: string;
    legacy: boolean;
    persona: boolean;
    chatLines: number;
    chatSession?: string;
    memoryLines: number;
    memoryDays: number;
    digests: number;
    missing?: string[];
    needsSetup?: boolean;
    mandatory?: boolean;
    setupFields?: string[];
    doors?: Record<string, number>;
    skipped?: Record<string, number>;
    warnings?: string[];
};
export type ImportResult = {agent: AgentView; report: ImportReport};
export type ArchiveProgress = {phase: string; done: number; total: number; files: number; note?: string};
export type PackProgressView = {id: string; phase: string; done: number; total: number; speed: number; err: string};
export type PackRow = {
    id: string; kind: string; name: string; version: string; page: string; note: string;
    bytes: number; unpackedBytes?: number; homepage?: string; license?: string;
    installed: boolean; status: string; label: string; unpinned?: boolean; progress?: PackProgressView;
};

// 保姆栏的一行事实：由 Go 侧根据BAB状态生成，前端只负责摆出来。
export type NannyFact = {id: string; level: "ok" | "warn" | "bad"; title: string; note?: string};

export type CustomStyleProfile = {
    version: number;
    source?: string;
    generatedAt?: string;
    model?: string;
    summary?: string;
    logic?: string;
    rationale?: string;
    seeds: Record<string, number>;
    reasonHome: number;
    delta: Record<string, number>;
    half_life: Record<string, number>;
};


export type RuntimeInfo = {
    pid: number;
    mode: string;
    dataRoot: string;
    agentRoot?: string;
    version: string;
    goVersion: string;
    kernelPort?: number;
    kernelState?: string;
    kernelModel?: string;
    kernelHasKey?: boolean;
};


export type ModuleView = {
    id: string;
    name: string;
    version: string;
    protocol?: number;
    agentPrompt?: string;
    sources?: { key: string; name: string; description?: string; agentPrompt?: string }[];
    description?: string;
    kind?: string;
    entry?: string;
    port?: number;
    bindingMode?: string;
    mode: string;
    // class 是四类判别（bound / shared-common / shared-coexist / unbound）。
    class?: string;
    // isGate 表示声明了门；普通 unbound 不再被当门。gateUse 表示当前智能体使用该门模组；
    // gateViews 仅门模组填充，供模组页第一栏展示门详情。
    isGate?: boolean;
    gateUse?: boolean;
    gateViews?: GateView[];
    dir: string;
    boundTo?: string;
    boundName?: string;
    boundToMe?: boolean;
    enabled?: boolean;
    // members 是共用/共处类的成员名单；presence 是共处类此刻的在场名单。
    members?: string[];
    presence?: string[];
    app?: string;
    appRequired?: string;
    appOk?: boolean;
    running: boolean;
    pid?: number;
    // author / registration / page / views 是 P0 起支持的新字段。
    author?: { name?: string; avatar?: string };
    authorAvatarData?: string;
    registration?: "auto" | "approval";
    page?: { slot: string; key?: string; hidden?: boolean }[];
    views?: { key: string; title: string; kind?: string; height?: "compact" | "tall" | "fill" | string }[];
    // functions 是 PBAB 声明的功能表（新协议）；旧包没有就是“只有概览”。
    functions?: ModuleFunctionDecl[];
    // 最近一条信息统筹事件的时间（RFC3339），菜单栏状态点用。
    lastEventAt?: string;
};

// GateView 是一扇门的视图（G2：门模组换选与 PBAB badge）。
export type ModuleSlotView = { id: string; title: string };
export type GateView = {
    name: string;
    kind: "single" | "multi" | string;
    slot: "system" | "placeholder" | string;
    version: number;
    verb: string;
    implemented: boolean;
    description?: string;
    occupied: boolean;
    owner?: string;
    ownerRunning: boolean;
    adopted: string[];
    adoptersText?: string;
    // declared 是除当前占有人外，仍声明这扇门的已安装模组（展示名）。
    declared?: string[];
};

export type ModuleFunctionDecl = {    key: string;
    name: string;
    description?: string;
    endpoint?: string;
    agentPrompt?: string;
    capabilities?: string[];
    aggregate?: { windowMs?: number; maxBatch?: number };
};

/** P5-1：菜单里的一行 = 一个功能层（functions[].key），不是模组。 */
export type VisibleFunctionView = {
    moduleId: string;
    moduleName: string;
    path: string;
    name: string;
    description?: string;
    class: string;
    slot: string;
    running: boolean;
    lastEventAt?: string;
};

export type FunctionPermission = { context: boolean; memory: boolean; emotion: boolean; actions?: boolean };

export type ModuleFunctionRow = {
    id: string;
    kind: string;
    local: string;
    name: string;
    origin?: "fixed" | "source" | "runtime" | string;
    source?: string;
    description?: string;
    agentPrompt?: string;
    decision?: string;
    status: "pending" | "active" | "rejected" | "removed" | string;
    registeredAt?: string;
    updatedAt?: string;
    reason?: string;
    /** P6：连续被拒次数（三振后要手动重置）。 */
    rejectCount?: number;
    /** P6：冷却截止时间（RFC3339）。 */
    retryAfter?: string;
    permissions: FunctionPermission;
    declared: ModuleFunctionDecl;
    // 功能实例下注册的对象（初始 + 后补）；显示名/角色/宿主身份由模组声明。
    objects?: { id: string; display?: string; kind?: string; role?: string; hostRef?: string; attrs?: Record<string, unknown>; manages?: string[] }[];
};

export type ModuleIdentitiesView = {
    id: string;
    nickname: string;
    hostRef: string;
    hostName?: string;
    hostKind?: string;
    hostDisplay?: string;
    avatar?: string;
};

export type ModuleFunctionsView = {
    enabled: boolean;
    instances: ModuleFunctionRow[] | null;
    identities?: ModuleIdentitiesView[] | null;
};

/** P2「测试调用」的一步结果（health/detail/run）。 */
export type ModuleCallResult = {
    verb: string;
    ok: boolean;
    latencyMs: number;
    result?: Record<string, unknown>;
    error?: string;
};

/** P3：一次主动 run 的回执（ok 带模组响应，失败带一句话，不写 hub 正文）。 */
export type ProactiveActionResult = {
    ok: boolean;
    action: string;
    message?: string;
    result?: Record<string, unknown>;
};

/** P6 审计：本次运行指标（重启清零）。 */
export type ModuleMetrics = {
    moduleId: string;
    moduleName: string;
    events: number;
    rejected: number;
    eligible: number;
    batches: number;
    replies: number;
    replyFails: number;
    refs: number;
    refComplete: number;
    hitRate: number;
    refCompleteRate: number;
    rejectRate: number;
    avgReplyMs: number;
    avgRpcMs: number;
    rpcCalls: number;
    rpcFails: number;
    // P6 硬化：历史/本次会话口径 + 按原因的拒绝拆解。
    scope?: string;
    since?: string;
    rejectByReason?: Record<string, number>;
    // P7 B1：记忆与情绪消费。
    memWrites?: number;
    memSkips?: number;
    memSkipByReason?: Record<string, number>;
    emotionBumps?: number;
    emotionSkips?: number;
    emotionSkipByReason?: Record<string, number>;
    eventsThisMinute?: number;
    eventLimit?: number;
    rpcThisMinute?: number;
    rpcLimit?: number;
    // P7 B2：主动动作（按「实例|动作」限流，60/分钟）。
    actionCalls?: number;
    actionFails?: number;
    actionFailReason?: Record<string, number>;
    actionThisMinute?: number;
    actionLimit?: number;
    lastEventAt?: string;
    lastReplyAt?: string;
    lastError?: string;
};

/** W6：一天的历史指标（日文件）。 */
export type MetricsDay = {
    date: string;
    events: number;
    rejected: number;
    eligible: number;
    refs: number;
    replies: number;
    hitRate: number;
    rejectRate: number;
    memWrites: number;
    memSkips: number;
    emotionBumps: number;
    emotionSkips: number;
    actionCalls: number;
    actionFails: number;
};

/** W6：阈值提示（本机提示，不是 SLA；同模组同类 10 分钟一次）。 */
export type MetricAlert = {
    moduleId: string;
    moduleName: string;
    kind: "reject_rate" | "ref_complete_rate" | "rpc_fail_rate" | string;
    message: string;
    at: string;
};

/** P6 审计：module_rpc.log 的尾部视图。 */export type ModuleAuditView = {
    moduleId: string;
    path: string;
    exists: boolean;
    size: number;
    updatedAt?: string;
    lines: string[] | null;
    ok: number;
    reject: number;
    fails: number;
    truncated: boolean;
};

/** P7 B3：会话 = 模组实例的事件聚合视图（内核没有独立会话对象）。 */
export type ModuleConversation = {
    instance: string;
    module: string;
    title: string;
    lastText: string;
    lastAt: string;
    lines: number;
};

export type ModuleConversationLine = {
    at: string;
    actor: string;
    text: string;
    module?: string;
    visibility?: string;
};

export type ModuleChatReply = {
    text: string;
    mode: string;
    messageId?: string;
    segments?: string[];
};

export type ModuleDepStatus = {
    source: string;
    status: string; // cached / download / error
    cached: boolean;
    bytes?: number;
    sha256?: string;
    size?: number;
    target?: string;
    license?: string;
    error?: string;
};

export type ModuleGateConflict = {
    gate: string;
    kind: string; // single / multi
    wanted?: string[];
    holder: string;
    holderName?: string;
    multi: boolean;
};

export type ModuleCheckView = {
    id?: string;
    name?: string;
    version?: string;
    installed?: boolean;
    installedVersion?: string;
    mode?: string;
    class?: string;
    ok: boolean;
    issues?: Array<{ module?: string; field?: string; message: string }>;
    warnings?: string[];
    deps?: ModuleDepStatus[];
    // gateConflicts：安装预检时这些门已被别的模组占用（v1 仍允许安装，启用时才拦）。
    gateConflicts?: ModuleGateConflict[];
    requirements?: Array<{
        kind: string;
        name: string;
        need?: string;
        have?: string;
        ok: boolean;
        blocking: boolean;
        message?: string;
        hint?: string;
    }>;
};
export type ChatFileKind = "image" | "video" | "document";

/** 选中的待发附件（Go 侧 PickChatFiles 返回；ref 是不透明短期句柄，不是本机路径）。 */
export type ChatFileDraft = {
    ref: string;
    name: string;
    kind: ChatFileKind;
    ext: string;
    size: number;
    previewDataUrl?: string;
    note?: string;
};

/** 被文件选择器拒掉的文件及人话原因。 */
export type ChatFileReject = { name: string; reason: string };
export type ChatFilePickResult = { files: ChatFileDraft[]; rejected: ChatFileReject[] };

/** 一条消息上的附件：本轮由草稿 + 后端回显合成；重开面板时从 chat.jsonl 的清单还原。 */
export type ChatAttachmentView = {
    name: string;
    kind: ChatFileKind;
    size: number;
    status?: "vision" | "text" | "stored" | string;
    note?: string;
    truncated?: boolean;
    previewDataUrl?: string;
};

/** 后端聊天附件限额（ChatFilePolicy）——前端只展示，不自行拍脑袋。 */
export type ChatFilePolicy = {
    maxFiles: number;
    maxImageBytes: number;
    maxVideoBytes: number;
    maxDocBytes: number;
    maxTotalBytes: number;
    maxVisionImages: number;
    visionMaxBytes: number;
    imageExtensions: string[];
    videoExtensions: string[];
    documentExtensions: string[];
};

export type ChatMessage = {
    who: "agent" | "user";
    text: string;
    pending?: boolean;
    fresh?: boolean;
    attachments?: ChatAttachmentView[];
    warnings?: string[];
};
export type ChatFileReply = {
    text: string;
    mode: string;
    messageId?: string;
    segments?: string[];
    attachments?: ChatAttachmentView[];
    warnings?: string[];
};
export type HistoryTurn = { role: string; content: string; at: string; segments?: string[] };
export type ChatReply = { text: string; mode: string; messageId?: string; segments?: string[] };
export type LLMConfig = { baseUrl: string; model: string; visionModel: string; hasKey: boolean; keyHint: string };

export type PageKey = "chat" | "relations" | "notes" | "folder" | "mods" | "live2d" | "settings" | "appearance" | "logs";

// 页面目标：固定页，或某个已绑定 PBAB 的模组页（动态页，标题=模组名）。
export type ModuleTarget = { module: string };
export type RelationFactView = {k: string; v?: string; at?: string; source?: string};
export type RelationCardView = {
    id: string;
    display: string;
    kind: string;
    relation?: string;
    feel?: string;
    facts?: RelationFactView[];
    lastSeenAt?: string;
    locked?: boolean;
};
export type DiaryEntryView = {id: string; at: string; title?: string; text: string; importance: number};

export type FolderEntry = {name: string; dir: boolean; size: number; updatedAt: string};

export type NavTarget = PageKey | ModuleTarget;
