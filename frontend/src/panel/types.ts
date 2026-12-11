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
    age?: string;
    height?: string;
    weight?: string;
    isNew: boolean;
    lastUsed?: string;
    running: boolean;
    dataRoot?: string;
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

// 保姆栏的一行事实：由 Go 侧根据启动器状态生成，前端只负责摆出来。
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
    description?: string;
    kind?: string;
    entry?: string;
    port?: number;
    bindingMode?: string;
    mode: string;
    dir: string;
    boundTo?: string;
    boundName?: string;
    boundToMe?: boolean;
    enabled?: boolean;
    app?: string;
    appRequired?: string;
    appOk?: boolean;
    running: boolean;
    pid?: number;
    // author / registration / page / views 是 P0 起支持的新字段。
    author?: { name?: string; avatar?: string };
    registration?: "auto" | "approval";
    page?: { slot: string; key?: string }[];
    views?: { key: string; title: string; kind?: string }[];
    // functions 是 PBAB 声明的功能表（新协议）；旧包没有就是“只有概览”。
    functions?: ModuleFunctionDecl[];
    // 最近一条信息统筹事件的时间（RFC3339），菜单栏状态点用。
    lastEventAt?: string;
};

export type ModuleFunctionDecl = {
    key: string;
    name: string;
    description?: string;
    endpoint?: string;
    agentPrompt?: string;
    capabilities?: string[];
    aggregate?: { windowMs?: number; maxBatch?: number };
};

export type FunctionPermission = { context: boolean; memory: boolean; emotion: boolean };

export type ModuleFunctionRow = {
    id: string;
    kind: string;
    local: string;
    name: string;
    status: "pending" | "active" | "rejected" | "removed" | string;
    registeredAt?: string;
    updatedAt?: string;
    reason?: string;
    permissions: FunctionPermission;
    declared: ModuleFunctionDecl;
};

export type ModuleFunctionsView = { enabled: boolean; instances: ModuleFunctionRow[] | null };

/** P2「测试调用」的一步结果（health/detail/run）。 */
export type ModuleCallResult = {
    verb: string;
    ok: boolean;
    latencyMs: number;
    result?: Record<string, unknown>;
    error?: string;
};

export type ModuleCheckView = {
    id?: string;
    name?: string;
    version?: string;
    mode?: string;
    ok: boolean;
    issues?: Array<{ module?: string; field?: string; message: string }>;
    warnings?: string[];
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
export type ChatMessage = { who: "agent" | "user"; text: string; pending?: boolean; fresh?: boolean };
export type HistoryTurn = { role: string; content: string; at: string };
export type ChatReply = { text: string; mode: string; messageId?: string; segments?: string[] };
export type LLMConfig = { baseUrl: string; model: string; hasKey: boolean; keyHint: string };

export type PageKey = "chat" | "services" | "mods" | "settings" | "live2d" | "appearance" | "logs";

// 页面目标：固定页，或某个已绑定 PBAB 的模组页（动态页，标题=模组名）。
export type ModuleTarget = { module: string };
export type NavTarget = PageKey | ModuleTarget;
