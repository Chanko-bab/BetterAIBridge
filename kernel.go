package main

import (
	"bytes"
	"context"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"net"
	"net/http"
	"os"
	"path/filepath"
	"strings"
	"sync"
	"time"
)

const (
	kernelEngine  = "go"
	kernelVersion = "0.1.0"

	// The prompt keeps the recent slice of the information hub: a day is
	// enough to know what just happened, and forty lines fit the layer budget.
	hubPromptWindow = 24 * time.Hour
	hubPromptEvents = 40
)

// KernelConfig is deliberately the same shape as the old Python BAB
// llm.json so an existing agent directory keeps working.
type KernelConfig struct {
	APIKey      string `json:"api_key"`
	BaseURL     string `json:"base_url"`
	Model       string `json:"model"`
	SmallModel  string `json:"small_model,omitempty"`
	BodyModel   string `json:"body_model,omitempty"`
	VisionModel string `json:"vision_model,omitempty"`
	EntityName  string `json:"entity_name"`
	// keyObs 只在进程内有效、不写盘：让走内核配置的模型请求把 401/403 或
	// 成功结果回报给内核，见 key_health.go。测试手写的配置字面量可以为 nil。
	keyObs *keyObserver
}

// KernelStatus is shown in the control panel and is safe to expose to the
// renderer: it never includes the API key.
type KernelStatus struct {
	State   string `json:"state"`
	Port    int    `json:"port"`
	Engine  string `json:"engine"`
	Version string `json:"version"`
	Model   string `json:"model"`
	HasKey  bool   `json:"hasKey"`
	Agent   string `json:"agent"`
	Uptime  int    `json:"uptimeSeconds"`
}

// LLMConfigView is safe to return to the renderer: it never includes the key.
type LLMConfigView struct {
	BaseURL     string `json:"baseUrl"`
	Model       string `json:"model"`
	VisionModel string `json:"visionModel"`
	HasKey      bool   `json:"hasKey"`
	KeyHint     string `json:"keyHint"`
}

// ChatReply is the small result the chat page needs.
type ChatReply struct {
	Text      string   `json:"text"`
	Mode      string   `json:"mode"`
	MessageID string   `json:"messageId,omitempty"`
	Segments  []string `json:"segments,omitempty"`
}

// ChatMessage is one persisted turn. It is exported because Wails bindings
// cannot expose unexported model types to the renderer.
type ChatMessage struct {
	Role     string   `json:"role"`
	Content  string   `json:"content"`
	At       string   `json:"at"`
	Segments []string `json:"segments,omitempty"`
}

type Kernel struct {
	dataRoot string
	store    *Store
	agentDir string
	slug     string
	name     string

	mu          sync.Mutex
	config      KernelConfig
	system      string
	history     []ChatMessage
	historyPath string
	started     time.Time
	port        int
	server      *http.Server
	listener    net.Listener
	chatMu      sync.Mutex

	// 鉴权失效状态（key_health.go）：只有真实请求返回 401/403 才落盘，
	// 缺 Key 由 config 直接判断；onKeyChange 由 AppService 接到保姆栏推送。
	keyMu       sync.Mutex
	keyHealth   keyHealthState
	onKeyChange func()

	// 关系网观察器（R3）：智能体脑模型的关系摘要分支回写对象摘要/日记；relationDegraded 记录最近一次失败。
	relationObserver       *relationObserver
	relationObserverModule *relationObserver
	relationDegraded       string

	// 模组房间消息入信息统筹的持久去重表：key = 模组|实例|房间消息ID → 本内核 Hub 行 ID。
	moduleIngestMu     sync.Mutex
	moduleIngestSeen   map[string]string
	moduleIngestOrder  []string
	moduleIngestLoaded bool

	agent Agent
	scene string
	// scenePending is the one-shot [场景] condition waiting for the next Chat
	// turn that actually reaches the model. PromptPreview only peeks. The seq
	// lets a successful in-flight turn clear only the pending it consumed, not
	// a newer scene change that arrived while the model was running.
	scenePending    string
	scenePendingSeq uint64
	emotion         *EmotionEngine
	body            *BodyContext
	bodyMu          sync.Mutex
	bodySnapshot    BodySnapshot
	bodyVocab       BodyVocabulary
	bodyLoaded      bool
	bodyEmitter     func(BodyCommand)
	bodyLastCommand *BodyCommand
	bodyLastReject  string
	bodyDirector    *BodyDirector
	conscious       *ConsciousDirector
	hub             *Hub
	info            *InfoStore
	mem             *MemStore
	memLayers       *MemLayers
	memTimeline     *MemoryTimeline

	// lastUserEvent is the id of the turn's user line, so the reply can cite
	// what it answers instead of floating free on the timeline.
	lastUserEvent string
	drives        *Drives

	// recallGate 缓存「这句话要不要回忆」的小脑判断，避免重复调用。
	recallGate *recallGate
	// braineval：小脑判断这句话让「我」的情绪往哪走。阴影模式先只记账。
	brainEval  *BraEval
	beLatest   int64
	roundMu    sync.Mutex
	round      []string
	roundTimer *time.Timer
	// roundExchanges 数一轮里的「收到→回复」次数；两次成轮。
	roundExchanges int

	// pending holds proactive sentences until the UI asks for them; the model
	// never talks to the renderer directly.
	pending       []ChatMessage
	lastProactive time.Time

	// 分段回复的"已发段"会话。助手行不再在 Chat 里立刻写盘，而是等前端
	// 逐段回执后由 finishReply 落盘：没发出去的段不该出现在历史里。
	replyMu  sync.Mutex
	replies  map[string]*pendingReply
	replySeq int64

	// 打断的"刚刚"提示：最近发生在她身上的事，下一轮提示里用一次就清。
	hintsMu sync.Mutex
	hints   []hintLine

	// 生成阶段的取消句柄。用户在请求返回前就说话时，前端调 AbortChat 取消。
	cancelMu   sync.Mutex
	chatCancel context.CancelFunc

	// presenceMu guards the status-event coalescing below. A state that has
	// just been written is not written again within a minute, so flipping the
	// panel between online and busy does not flood the timeline.
	presenceMu     sync.Mutex
	lastPresence   string
	lastPresenceAt time.Time

	// actMu guards the renderer's live signals (typing, recording, focus,
	// speaking). Proactive speech must not interrupt them.
	actMu    sync.Mutex
	activity map[string]bool

	// 每功能触发与回复（triggers.go / reply_targets.go）。autoTriggers 由真实
	// 应用入口打开；单元测试默认关闭，新触发测试显式启用，避免旧用例被后台
	// 回合干扰。
	autoTriggers bool
	triggers     triggerState
}

// NewKernel loads the agent's llm.json and persona. It does not start a
// listener yet; Start does that so callers can decide when the panel is ready.
func NewKernel(st *Store, slug string) (*Kernel, error) {
	agentDir := st.AgentDir(slug)
	agent := Agent{Slug: slug, Name: slug}
	if a, err := st.Get(slug); err == nil {
		agent = a
	}
	name := agent.Name
	if strings.TrimSpace(name) == "" {
		name = slug
	}
	agent.Scene = LoadScene(agentDir).Current
	emotion, err := NewEmotionEngine(agentDir, agent.Style)
	if err != nil {
		return nil, fmt.Errorf("情绪引擎: %w", err)
	}
	hub := NewHub(agentDir)
	k := &Kernel{
		dataRoot:     st.Root,
		store:        st,
		agentDir:     agentDir,
		slug:         slug,
		name:         name,
		config:       readKernelConfig(agentDir),
		system:       readPersona(agentDir),
		historyPath:  filepath.Join(agentDir, "entity", "state", "chat.jsonl"),
		started:      time.Now(),
		agent:        agent,
		scene:        agent.Scene,
		scenePending: initialPendingScene(agent.Scene),
		emotion:      emotion,
		body:         NewBodyContext(),
		hub:          hub,
		mem:          NewMemStore(agentDir),
		memLayers:    NewMemLayers(agentDir),
		drives:       NewDrives(agentDir),
		brainEval:    NewBraEval(agentDir),
		recallGate:   newRecallGate(),
	}
	k.info = NewInfoStore(agentDir, hub)
	k.memTimeline = newMemoryTimeline(agentDir, agent)
	k.memTimeline.Prime(k.info, k.agent)
	k.bodyDirector = NewBodyDirector(k)
	k.conscious = NewConsciousDirector(k)
	k.loadHistory()
	k.config.keyObs = k.newKeyObserver()
	k.keyHealth = loadKeyHealth(agentDir)
	return k, nil
}

func readKernelConfig(agentDir string) KernelConfig {
	var c KernelConfig
	path := filepath.Join(agentDir, "entity", "config", "llm.json")
	b, err := os.ReadFile(path)
	if err == nil {
		b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
		_ = json.Unmarshal(b, &c)
	}
	// Environment overrides are useful for tests and for a portable build.
	if v := strings.TrimSpace(os.Getenv("BAB_API_KEY")); v != "" {
		c.APIKey = v
	}
	if v := strings.TrimSpace(os.Getenv("BAB_BASE_URL")); v != "" {
		c.BaseURL = v
	}
	if v := strings.TrimSpace(os.Getenv("BAB_MODEL")); v != "" {
		c.Model = v
	}
	if v := strings.TrimSpace(os.Getenv("BAB_SMALL_MODEL")); v != "" {
		c.SmallModel = v
	}
	if v := strings.TrimSpace(os.Getenv("BAB_BODY_MODEL")); v != "" {
		c.BodyModel = v
	}
	if v := strings.TrimSpace(os.Getenv("BAB_VISION_MODEL")); v != "" {
		c.VisionModel = v
	}
	// 这里是通用 OpenAI/第三方读配置路径：地址与模型成对回落 OpenAI 默认值。
	// DeepSeek 新建默认见 defaults.go；不改写已保存配置，也不做旧配置迁移。
	if strings.TrimSpace(c.BaseURL) == "" {
		c.BaseURL = "https://api.openai.com/v1"
	}
	if strings.TrimSpace(c.Model) == "" {
		c.Model = "gpt-4o-mini"
	}
	return c
}

func readPersona(agentDir string) string {
	path := filepath.Join(agentDir, "entity", "persona", "persona.md")
	b, err := os.ReadFile(path)
	if err != nil {
		return ""
	}
	s := strings.TrimSpace(string(b))
	if len([]rune(s)) > 4000 {
		s = string([]rune(s)[:4000])
	}
	return s
}

func (k *Kernel) loadHistory() {
	b, err := os.ReadFile(k.historyPath)
	if err != nil {
		return
	}
	for _, line := range strings.Split(string(b), "\n") {
		line = strings.TrimSpace(line)
		if line == "" {
			continue
		}
		var m ChatMessage
		if json.Unmarshal([]byte(line), &m) == nil && strings.TrimSpace(m.Content) != "" {
			k.history = append(k.history, m)
		}
	}
	if len(k.history) > 80 {
		k.history = append([]ChatMessage(nil), k.history[len(k.history)-80:]...)
	}
	// 旧 chat.jsonl 的普通聊天助手行没有保存 segments；按当初生成时的同一个
	// splitReply 规则补回分段，聊天页刷新后才能恢复成原来的多个气泡。
	for i := range k.history {
		if k.history[i].Role == "assistant" && len(k.history[i].Segments) == 0 {
			k.history[i].Segments = splitReply(k.history[i].Content)
		}
	}
}

func (k *Kernel) persistMessage(m ChatMessage) {
	if m.At == "" {
		m.At = time.Now().Format(time.RFC3339)
	}
	if err := os.MkdirAll(filepath.Dir(k.historyPath), 0o755); err != nil {
		return
	}
	f, err := os.OpenFile(k.historyPath, os.O_CREATE|os.O_APPEND|os.O_WRONLY, 0o644)
	if err != nil {
		return
	}
	defer f.Close()
	b, err := json.Marshal(m)
	if err != nil {
		return
	}
	_, _ = f.Write(append(b, '\n'))
}

// History returns a copy of the recent turns for the chat page.
func (k *Kernel) History() []ChatMessage {
	k.mu.Lock()
	defer k.mu.Unlock()
	return append([]ChatMessage(nil), k.history...)
}

func (k *Kernel) Start() error {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.server != nil {
		return nil
	}
	ln, err := net.Listen("tcp", "127.0.0.1:0")
	if err != nil {
		return fmt.Errorf("内核监听失败: %w", err)
	}
	k.listener = ln
	k.port = ln.Addr().(*net.TCPAddr).Port
	mux := http.NewServeMux()
	mux.HandleFunc("/health", k.handleHealth)
	mux.HandleFunc("/state", k.handleState)
	mux.HandleFunc("/chat", k.handleChat)
	mux.HandleFunc("/history", k.handleHistory)
	mux.HandleFunc("/emotion", k.handleEmotion)
	mux.HandleFunc("/prompt", k.handlePrompt)
	mux.HandleFunc("/background", k.handleBackground)
	mux.HandleFunc("/body/report", k.handleBodyReport)
	mux.HandleFunc("/body/state", k.handleBodyState)
	// P3：模组事件（由 BAB回调网关校验后转发；内核只负责写 hub）。
	mux.HandleFunc("/v1/modules/event", k.handleModuleEvent)
	mux.HandleFunc("/v1/modules/ingest", k.handleModuleIngest)
	mux.HandleFunc("/v1/modules/reply", k.handleModuleReply)
	k.server = &http.Server{Handler: mux, ReadHeaderTimeout: 5 * time.Second}
	go func() {
		_ = k.server.Serve(ln)
	}()
	// Proactive speech runs on its own slow clock; the first tick is half a
	// minute away, by which time the kernel lock is free again.
	go k.proactiveLoop()
	return nil
}

func (k *Kernel) Stop() {
	k.mu.Lock()
	srv := k.server
	k.server = nil
	k.port = 0
	k.mu.Unlock()
	if srv == nil {
		return
	}
	ctx, cancel := context.WithTimeout(context.Background(), 2*time.Second)
	defer cancel()
	_ = srv.Shutdown(ctx)
}

func (k *Kernel) Port() int {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.port
}

// URL 返回内核自己的 loopback 地址（没启动时返回空字符串）。
func (k *Kernel) URL() string {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.port == 0 {
		return ""
	}
	return fmt.Sprintf("http://127.0.0.1:%d", k.port)
}

func (k *Kernel) Status() KernelStatus {
	k.mu.Lock()
	defer k.mu.Unlock()
	state := "online"
	if strings.TrimSpace(k.config.APIKey) == "" {
		state = "no_key"
	}
	model := k.config.Model
	return KernelStatus{
		State:   state,
		Port:    k.port,
		Engine:  kernelEngine,
		Version: kernelVersion,
		Model:   model,
		HasKey:  strings.TrimSpace(k.config.APIKey) != "",
		Agent:   k.slug,
		Uptime:  int(time.Since(k.started).Seconds()),
	}
}

// ConfigView exposes the current model settings without the secret.
func (k *Kernel) ConfigView() LLMConfigView {
	k.mu.Lock()
	defer k.mu.Unlock()
	hint := ""
	if len(k.config.APIKey) > 4 {
		hint = "…" + k.config.APIKey[len(k.config.APIKey)-4:]
	}
	return LLMConfigView{
		BaseURL:     k.config.BaseURL,
		Model:       k.config.Model,
		VisionModel: visionModelForConfig(k.config),
		HasKey:      strings.TrimSpace(k.config.APIKey) != "",
		KeyHint:     hint,
	}
}

// SaveConfig writes llm.json for this agent and applies it to the running
// kernel without restarting the process. An empty apiKey keeps the old key.
func (k *Kernel) SaveConfig(apiKey, baseURL, model string, visionModel ...string) (LLMConfigView, error) {
	baseURL = strings.TrimSpace(baseURL)
	model = strings.TrimSpace(model)
	// 空 Base URL 走 OpenAI 路径，因此空模型也回落到 OpenAI 的 gpt-4o-mini。
	// 这是通用 OpenAI/第三方路径的默认，不随 DeepSeek 新建默认改动。
	if baseURL == "" {
		baseURL = "https://api.openai.com/v1"
	}
	if model == "" {
		model = "gpt-4o-mini"
	}
	path := filepath.Join(k.agentDir, "entity", "config", "llm.json")
	current := KernelConfig{}
	if b, err := os.ReadFile(path); err == nil {
		b = bytes.TrimPrefix(b, []byte{0xEF, 0xBB, 0xBF})
		_ = json.Unmarshal(b, &current)
	}
	if strings.TrimSpace(apiKey) == "" {
		apiKey = current.APIKey
	}
	cfg := KernelConfig{
		APIKey:      strings.TrimSpace(apiKey),
		BaseURL:     baseURL,
		Model:       model,
		SmallModel:  current.SmallModel,
		BodyModel:   current.BodyModel,
		VisionModel: current.VisionModel,
		EntityName:  current.EntityName,
	}
	if len(visionModel) > 0 {
		// 显式传入（含空串=恢复默认解析）会写回 llm.json。
		cfg.VisionModel = strings.TrimSpace(visionModel[0])
	}
	cfg.keyObs = k.newKeyObserver()
	if err := os.MkdirAll(filepath.Dir(path), 0o755); err != nil {
		return LLMConfigView{}, err
	}
	b, err := json.MarshalIndent(cfg, "", "  ")
	if err != nil {
		return LLMConfigView{}, err
	}
	if err := os.WriteFile(path, append(b, '\n'), 0o600); err != nil {
		return LLMConfigView{}, err
	}
	k.mu.Lock()
	k.config = cfg
	k.system = readPersona(k.agentDir)
	k.mu.Unlock()
	// 保存即视为重新校验：先清掉旧的「Key 失效」，下一次发送若仍被
	// 401/403 拒绝会重新记录；Key 修好后保姆栏提示随之消失。
	k.resetKeyHealth()
	return k.ConfigView(), nil
}

// ReloadConfig re-reads llm.json and persona.md from disk.
func (k *Kernel) ReloadConfig() (LLMConfigView, error) {
	cfg := readKernelConfig(k.agentDir)
	cfg.keyObs = k.newKeyObserver()
	k.mu.Lock()
	changed := k.config.APIKey != cfg.APIKey || k.config.BaseURL != cfg.BaseURL || k.config.Model != cfg.Model
	k.config = cfg
	k.system = readPersona(k.agentDir)
	k.mu.Unlock()
	if changed {
		k.resetKeyHealth()
	}
	return k.ConfigView(), nil
}

// chatWindowTarget selects the [功能] window a turn belongs to. Local chat is
// just the builtin 对话 window; module conversations are their own windows.
// PersistLocal keeps local Chat history out of module windows; DirectReply
// records the answer immediately in that window instead of using the local
// segmented-chat acknowledgement flow.
type chatWindowTarget struct {
	Project      string
	Function     string
	Source       string
	PersistLocal bool
	DirectReply  bool
}

// Chat serializes one turn at a time. The kernel is intentionally small in
// L4: history is in memory; durable memory/session storage comes later.
func (k *Kernel) Chat(ctx context.Context, text string) (ChatReply, error) {
	return k.chatInWindow(ctx, chatWindowTarget{Function: FuncChat, Source: "chat", PersistLocal: true}, text)
}

// ChatInWindow runs a user message received in a non-local [功能] window (for
// example one accessible module conversation). Its input and reply are recorded
// under that window, not under local [对话], while the model still sees the one
// unified information-hub context.
func (k *Kernel) ChatInWindow(ctx context.Context, project, window, source, text string) (ChatReply, error) {
	return k.chatInWindow(ctx, chatWindowTarget{Project: project, Function: window, Source: source, DirectReply: true}, text)
}

func (k *Kernel) chatInWindow(ctx context.Context, target chatWindowTarget, text string) (ChatReply, error) {
	text = strings.TrimSpace(text)
	if text == "" {
		return ChatReply{}, errors.New("消息为空")
	}
	if len([]rune(text)) > 8000 {
		return ChatReply{}, errors.New("消息太长")
	}
	k.chatMu.Lock()
	defer k.chatMu.Unlock()
	// 本地 [对话] 是同步触发的第 0 跳；它产生的查询/回忆结果再按触发链推进。
	k.setTriggerDepth(0)
	defer k.setTriggerDepth(0)
	// 新的一轮用户对话让上一轮“选择沉默”提示过期。
	k.ClearReplySilence()

	// 生成阶段的取消：用户在请求返回前就说话时，前端调 AbortChat。
	ctx, cancel := context.WithCancel(ctx)
	k.cancelMu.Lock()
	k.chatCancel = cancel
	k.cancelMu.Unlock()
	defer func() {
		cancel()
		k.cancelMu.Lock()
		k.chatCancel = nil
		k.cancelMu.Unlock()
	}()

	now := time.Now()
	userMessage := ChatMessage{Role: "user", Content: text, At: now.Format(time.RFC3339)}
	k.mu.Lock()
	if target.PersistLocal {
		k.history = append(k.history, userMessage)
	}
	cfg := k.config
	agent := k.agent
	persona := k.system
	k.mu.Unlock()

	// Event bus and hidden emotion modulation are outside k.mu: both own
	// their own file writes and must not block the chat history lock.
	k.ensureMeeting(now)
	// The gap since the last conversation is a hub event now (see
	// NotePanelOpen); the clock layer only carries the wall clock.
	var timeExtra []string
	lastSeen := lastSeenAt(k.agentDir)
	touchSeen(k.agentDir, now)
	// Chat no longer inspects the prose or auto-injects old raw/mine memory.
	// Older memories and the notebook are queried through the recall tool.
	label := ""
	// One gate for both hub and memory: a chat turn is always memory material,
	// the text is copied verbatim. The id is kept so the reply can cite it.
	userEventID, _, _ := k.recordRef(HubEvent{
		At: now.Format("2006-01-02 15:04"), Project: target.Project, Function: target.Function, Actor: ActorUser,
		Text: text, Knowledge: KnowledgeTold, Importance: 2, Memory: MemoryWrite, Source: target.Source,
	})
	turn := agentTurnContext{
		LocalChat:       !target.DirectReply,
		CurrentTargetID: replyTargetChat,
		Causes: []turnTrigger{{
			TargetID: replyTargetChat, Label: localTargetLabel(FuncChat), Kind: triggerKindDialogue,
			EventID: userEventID, Text: text, Actor: ActorUser, At: now,
		}},
	}
	if target.DirectReply {
		// ChatInWindow 是模组会话窗口的旧直接入口：把该模组窗口作为当前窗口，
		// 让通用 reply 也能把正文交回外层按模组窗口记录/回传。
		turn.CurrentTargetID = ""
		turn.Causes = nil
		for _, mt := range k.moduleWindowTargets() {
			if mt.ModuleName == target.Project && mt.Window == target.Function {
				turn.CurrentTargetID = moduleReplyTargetID(mt.ModuleID, mt.InstanceID)
				turn.Causes = []turnTrigger{{
					TargetID: turn.CurrentTargetID, Label: moduleTargetLabel(mt), Kind: triggerKindModule,
					EventID: userEventID, Text: text, Actor: ActorUser, At: now,
				}}
				break
			}
		}
	}
	k.mu.Lock()
	k.lastUserEvent = userEventID
	k.mu.Unlock()
	k.emotion.NoteMessage(text, true)
	if k.conscious != nil {
		k.conscious.ObserveUserText(text)
	}
	k.proactiveOnUser(now)
	// 小脑裁判（阴影模式）：判断这句话对她的影响。后台跑，不阻塞本回合。
	k.noteBrainRound(text)
	// The prompt is rebuilt every turn so the clock and the emotion line are
	// current; persona/relation stay stable and only change on disk.
	mood := k.emotion.PromptBlock()
	for _, cue := range k.emotion.TakeBodyCues() {
		if k.bodyDirector != nil {
			k.bodyDirector.HandleEmotionCue(cue)
		}
	}
	k.drainNotices()
	if k.conscious != nil {
		k.conscious.HandleEmotionEvents(k.emotion.TakeBehaviorEvents())
	}
	hints := k.takeHints()
	metAt := k.metAtTime()
	live := k.liveContext(agent, now)
	summary := ""
	if k.memTimeline != nil {
		summary = k.memTimeline.PromptBlock(now)
	}
	// 身体事件现在和别的功能一样进入信息统筹活动集合（默认最多 2 条）。
	// BodyContext 只保留给状态快照/调试，不再单独注入第二份身体层。
	bodyContext := ""
	// 用户不是关系网对象，不再从关系卡注入 user:owner 对象层；用户关系由
	// 创建时人格/关系提示词（relationBlock）承担。
	objectLayer := ""
	prompt := BuildPromptWithObjectAndBody(agent, persona, "", mood, "", "", "", hints, live, summary, "", metAt, timeExtra, "", objectLayer, bodyContext, now)
	// The drive hint is consumed at most once every ten minutes and only when
	// the urge is strong; when it fires it also lands in the event stream.
	emoIn, subIn := k.emotion.DriveInputs(now)
	if hint, driveID := k.drives.TakeHint(now, emoIn, subIn, lastSeen); hint != "" {
		prompt = BuildPromptWithObjectAndBody(agent, persona, "", mood, "", "", hint, hints, live, summary, "", metAt, timeExtra, "", objectLayer, bodyContext, now)
		k.record(HubEvent{
			At: now.Format("2006-01-02 15:04"), Function: FuncEmotion, Actor: ActorAgent, Intent: IntentHint,
			Text: hint, Knowledge: KnowledgeInteroception, Importance: 1,
			Memory: MemorySkip, Cooldown: "drive:" + driveID, Source: "drives",
		})
	}
	// One exchange marks the drive clock; there is no energy budget any more.
	k.drives.Turn(now)
	// [场景] 只作条件提示：取 pending 快照插到收束句前（此处不消费）；主动机
	// 再按 helper 注入 [身体] 条件并解除自述禁令。不恢复每轮常驻层。
	sceneCondition, sceneConditionSeq := k.peekSceneCondition()
	k.applySceneConditionToPrompt(&prompt, sceneCondition)
	k.applyBodyConditionToPrompt(&prompt)
	replyFunc := target.Function
	if target.DirectReply {
		prompt.System += "\n\n你现在在「" + target.Project + "」的「" + target.Function + "」里说话。"
	}
	if target.PersistLocal {
		k.persistMessage(userMessage)
	}
	// 动态的本轮可回复窗口清单（含优先级/触发历史）只在这里注入，不写进静态系统提示词。
	prompt.System += k.replyRosterBlock(now, turn)

	if strings.TrimSpace(cfg.APIKey) == "" {
		// 没配 API Key：不生成、不落任何智能体回复（没有气泡、没有语音、
		// 不写 hub/chat），只在保姆栏提示。用户这句照常留在本机历史里。
		return ChatReply{}, nil
	}

	// 用户侧聊天历史（k.history / chat.jsonl）只给聊天页看，绝不作为 messages
	// 送给模型；模型只读 system（人格 + 信息统筹 active + 条件）和一个不含
	// 旧历史的极简触发 user。工具调用由本层执行，完成后不自动二次召唤模型。
	result, err := callChatCompletionWithTools(ctx, cfg, prompt.System, k.agentToolDefsForTurn(now, turn))
	if err != nil {
		// 被她自己取消（用户先说话）时记一条"我还没开口"：这不是错误气泡，
		// 而是下一轮她该知道的事。
		if ctx.Err() != nil {
			k.noteInterrupted(true)
			return ChatReply{}, fmt.Errorf("已打断")
		}
		// 401/403：Key 失效。只记状态、交给保姆栏提示；这里静默成功返回空
		// 回复，前端不显示错误气泡，也不写任何智能体行。网络/超时/5xx 仍
		// 原样返回错误，不当成 Key 问题。
		if k.noteModelAuthFailure(err) {
			return ChatReply{}, nil
		}
		if errors.Is(err, errEmptyChatResponse) {
			// 模型回了个空回合：不算报错，也不编一句空回复；按“本轮 [对话]
			// 触发但没有 [对话] 回复”处理，只留保姆栏选择沉默提示。
			k.NoteReplySilence(userEventID, now)
			return ChatReply{}, nil
		}
		return ChatReply{}, err
	}
	// 本轮 system 已成功送到模型，才消费这份 [场景] pending。本地回退、调用
	// 失败会保留；请求期间用户又切场景时 seq 已变化，新的 pending 留给下一轮。
	if sceneCondition != "" {
		k.consumeSceneCondition(sceneConditionSeq)
	}
	toolOutcome, toolErr := k.runAgentToolCallsForTurn(turn, result.ToolCalls, now)
	replyTexts := make([]string, 0, 2)
	if target.DirectReply {
		replyTexts = append(replyTexts, toolOutcome.ModuleReplies...)
	} else {
		replyTexts = append(replyTexts, toolOutcome.ChatReplies...)
	}
	if len(replyTexts) == 0 {
		// 旧 content 只作没有显式 reply 时的当前窗口兼容回退。
		if content := strings.TrimSpace(result.Content); content != "" {
			replyTexts = append(replyTexts, content)
		}
	}
	if len(replyTexts) == 0 {
		if toolErr != nil && toolOutcome.executed() == 0 {
			return ChatReply{}, toolErr
		}
		if target.DirectReply {
			// 模组窗口当前没有回复是允许的（可能只回了别的功能或选择不回）。
			return ChatReply{Mode: toolOutcome.replyMode()}, nil
		}
		if toolOutcome.ChatCalls > 0 {
			// 旧的 chat 工具仍算向 [对话] 出了声（已进待显示队列）；不要
			// 一边有这句话、一边又报“选择沉默”。
			return ChatReply{Mode: toolOutcome.replyMode()}, nil
		}
		// 本轮 [对话] 触发，却没有向 [对话] 发任何回复 = 选择沉默：
		// 不重试、不写空回复、不报错，只在保姆栏留一次性提示。
		k.NoteReplySilence(userEventID, now)
		return ChatReply{Mode: toolOutcome.replyMode()}, nil
	}

	// 对每条当前窗口回复依次处理动作标记/分段；[对话] 多条即多段气泡。
	var segments []string
	var plain []string
	for _, raw := range replyTexts {
		t := strings.TrimSpace(raw)
		if target.DirectReply {
			t = strings.TrimSpace(strings.Trim(t, "「」\"'"))
		}
		if t == "" {
			continue
		}
		t, actionIDs := parseReplyActions(t)
		if len(actionIDs) > 0 {
			if specs := pickActionPool(resolveActions(loadActionSpecs(k.actionsRoot()), actionIDs)); len(specs) > 0 {
				queuePendingActions(k.agent.Slug, specs)
			}
		}
		t = strings.TrimSpace(t)
		if t == "" {
			continue
		}
		segments = append(segments, splitReply(t)...)
		plain = append(plain, t)
	}
	if len(plain) == 0 {
		if target.DirectReply {
			return ChatReply{Mode: toolOutcome.replyMode()}, nil
		}
		if toolOutcome.ChatCalls > 0 {
			return ChatReply{Mode: toolOutcome.replyMode()}, nil
		}
		k.NoteReplySilence(userEventID, now)
		return ChatReply{Mode: toolOutcome.replyMode()}, nil
	}
	reply := strings.Join(plain, "")
	if target.DirectReply {
		reply = strings.Join(plain, "\n")
		// A module conversation window has no local chat acknowledgement loop:
		// record the agent's spoken answer immediately under that window.
		id, ok := k.recordAgentOutbound(HubEvent{
			Project: target.Project, Function: target.Function, Text: reply,
			Intent: IntentReply, Knowledge: KnowledgeObserved, Importance: 1,
			Memory: MemorySkip, Source: target.Source, References: []string{userEventID},
		}, now)
		if !ok {
			return ChatReply{}, errors.New("写信息统筹失败")
		}
		return ChatReply{Text: reply, Mode: "llm", MessageID: id}, nil
	}
	// 说话才满足“表达”，不是只在心里觉得。
	k.drives.Satisfy("share", now)
	id := k.startReply(segments, replyFunc, label, now)
	k.maybeDigest()
	// 关系网观察器在后台攒批；不阻塞回复，失败只降级不打扰用户。
	if !target.DirectReply {
		go func(text, reply string) {
			observeCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
			defer cancel()
			k.observeRelationTurn(observeCtx, cfg, text, reply, time.Now())
		}(text, reply)
	}
	return ChatReply{Text: reply, Mode: "llm", MessageID: id, Segments: segments}, nil
}

// classifyRecall 是第二层闸门：只有规则拿不准时，才请小脑判断这句是不是
// 在问过去的事、问的是哪件事。两秒超时；失败就按规则的原判断走。
func (k *Kernel) classifyRecall(ctx context.Context, text string, plan RecallPlan) RecallPlan {
	if k.recallGate != nil {
		if p, ok := k.recallGate.get(text); ok {
			return p
		}
	}
	k.mu.Lock()
	cfg := k.config
	k.mu.Unlock()
	if strings.TrimSpace(cfg.APIKey) == "" {
		return plan
	}
	model := strings.TrimSpace(cfg.SmallModel)
	if model == "" {
		model = cfg.Model
	}
	recent := k.liveContext(k.agent, time.Now())
	input := "最近的对话：\n" + recent + "\n\n这一句：" + text
	cctx, cancel := context.WithTimeout(ctx, 2500*time.Millisecond)
	defer cancel()
	raw, _, err := callSmallModel(cctx, cfg, model, recallGateSystem, input)
	if err != nil {
		if k.recallGate != nil {
			k.recallGate.put(text, plan)
		}
		return plan
	}
	out := parseRecallGate(raw, plan)
	if k.recallGate != nil {
		k.recallGate.put(text, out)
	}
	// 直觉：模型改写了规则判断时，记一条“我当时隐约觉得……”。
	if out.From == "model" && out.Kind != plan.Kind {
		line := "我觉出她在问过去的事。"
		if out.Kind == "skip" {
			line = "我觉出她不是真的在问过去。"
		}
		k.record(HubEvent{
			At: time.Now().Format("2006-01-02 15:04"), Function: FuncSmallBrain, Actor: ActorAgent,
			Text: line, Intent: IntentHint, Memory: MemorySkip,
			Cooldown: "intuition:recall", Source: "intuition",
		})
	}
	return out
}

// record is the single entry point into the hub and the memory gate. The hub
// write comes first; only events the gate marks as memory material are copied
// into entity/memory. Neither failure may break a chat turn.
func (k *Kernel) record(e HubEvent) (hubOK bool, memOK bool) {
	_, hubOK, memOK = k.recordRef(e)
	return hubOK, memOK
}

// recordRef is record plus the event id, so callers that need to cite the line
// (a reply pointing at the message it answers) can keep the reference.
func (k *Kernel) recordRef(e HubEvent) (id string, hubOK bool, memOK bool) {
	if k.hub == nil {
		return "", false, false
	}
	// The first slot of a local event is the scene current when it is written:
	// BAB by default, otherwise its scene name. Existing rows are never renamed.
	if p := strings.TrimSpace(e.Project); p == "" || p == ProjectBAB || p == "本地" {
		e.Project = k.sceneName()
	}
	if e.Format < InfoFormatV2 {
		e.Format = InfoFormatV2
	}
	ok, err := k.hub.EmitRef(&e)
	if err != nil || !ok {
		return "", false, false
	}
	if k.info != nil {
		k.info.Admit(e)
	}
	if k.bodyDirector != nil && e.Function != FuncBody {
		go k.bodyDirector.HandleHubEvent(e)
	}
	// 每功能触发：外部事件（状态/心情/查询结果/回忆结果等）可能叫起下一轮
	// 模型调用；直接 [对话] 只记触发历史，由同步的 Chat 回合自己处理。
	k.observeTriggerEvent(e, e.ID)
	// The info-hub grey log is now the only memory input. memOK reports the
	// existing write eligibility gate (used by module memory metrics); it no
	// longer means a second copy was appended to the old memory file.
	return e.ID, true, MemoryWorthy(e)
}

// sceneName is the current scene, with the product default BAB as fallback.
func (k *Kernel) sceneName() string {
	if s := strings.TrimSpace(k.agent.Scene); s != "" {
		return s
	}
	return ProjectBAB
}

// NotePresence writes the objective status fact to the information hub. It is
// the only producer of [BAB][状态] lines: the panel owns the switch and this
// event only records what the user's state was changed to. It carries no
// behavioural instruction; state is a soft prompt, never a scheduling gate.
// Only user-initiated switches pass record=true (source: panel/tray/settings);
// automatic lifecycle changes pass record=false and never impersonate the
// user. The hub row keeps Source="presence" for existing log filters.
// Repeating the same state inside a minute is merged into the previous line
// instead of appending noise.
func (k *Kernel) NotePresence(state, source string, record bool) bool {
	if k == nil || !record {
		return false
	}
	text := presenceFactText(state)
	if text == "" {
		return false
	}
	now := time.Now()
	k.presenceMu.Lock()
	if state == k.lastPresence && now.Sub(k.lastPresenceAt) < time.Minute {
		k.lastPresenceAt = now
		k.presenceMu.Unlock()
		return false
	}
	k.lastPresence = state
	k.lastPresenceAt = now
	k.presenceMu.Unlock()

	// Store the role word, not the nickname: every reader renders the name
	// through actorName, so renaming the user does not split the timeline.
	k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Project: k.sceneName(),
		Function: FuncPresence, Actor: ActorUser, Text: text,
		Knowledge: KnowledgeObserved, Importance: 1,
		Visibility: VisibilityAgent, Memory: MemorySkip,
		Cooldown: "presence:" + state, Source: "presence",
	})
	_ = source // initiator (panel/tray/settings) is decided before this call
	return true
}

// initialPendingScene arms the first [场景] condition only when the persisted
// scene is a real (non-default) one. A default BAB start gets no condition.
func initialPendingScene(scene string) string {
	scene = strings.TrimSpace(scene)
	if scene == "" || scene == sceneDefault {
		return ""
	}
	return scene
}

// peekSceneCondition returns the pending [场景] condition without consuming it.
// PromptPreview uses this; Chat snapshots it and consumes after a successful
// model response.
func (k *Kernel) peekSceneCondition() (string, uint64) {
	k.mu.Lock()
	defer k.mu.Unlock()
	return k.scenePending, k.scenePendingSeq
}

// consumeSceneCondition clears the pending condition only if it is still the
// same generation that this turn showed the model. A scene change made while
// the request was in flight keeps its newer pending condition for the next turn.
func (k *Kernel) consumeSceneCondition(seq uint64) {
	k.mu.Lock()
	defer k.mu.Unlock()
	if k.scenePendingSeq == seq {
		k.scenePending = ""
	}
}

// applySceneConditionToPrompt inserts the one-shot [场景] condition before the
// closing sentence via the prompt layer helper. It never restores the old
// resident "# 所在场景" layer.
func (k *Kernel) applySceneConditionToPrompt(p *Prompt, scene string) {
	if p == nil || strings.TrimSpace(scene) == "" {
		return
	}
	*p = p.WithSceneCondition(scene)
}

// NoteSceneChange records the new scene and arms one pending [场景] condition.
// [现场] is retired: this writes no FuncSystem hub event. A real scene change
// (including returning to BAB) arms the condition; an unchanged scene does not.
func (k *Kernel) NoteSceneChange(from, to string) {
	from = strings.TrimSpace(from)
	to = strings.TrimSpace(to)
	if to == "" {
		to = sceneDefault
	}
	k.mu.Lock()
	defer k.mu.Unlock()
	k.scene = to
	k.agent.Scene = to
	if from != to {
		k.scenePending = to
		k.scenePendingSeq++
	}
}

// drainNotices turns hidden engine shifts into hub events. Emotion and reason
// notices are agent-visible and digested; substrate notices are debug-only.
func (k *Kernel) drainNotices() {
	if k.emotion == nil {
		return
	}
	for _, n := range k.emotion.TakeNotices() {
		if n.EmotionPrompt == "clear" {
			if k.info != nil {
				k.info.ClearEmotionPrompt(GrayReasonEmotionExit)
			}
			continue
		}
		autoGrayAt := int64(0)
		if n.AutoGray > 0 {
			autoGrayAt = time.Now().Add(n.AutoGray).Unix()
		}
		k.record(HubEvent{
			Function: noticeFunction(n), Actor: ActorAgent, Text: n.Text,
			Knowledge: n.Knowledge, Importance: n.Importance,
			Visibility: n.Visibility, Memory: n.Memory,
			Cooldown: n.Cooldown, Source: "emotion",
			Cool: n.Cool, AutoGrayAt: autoGrayAt,
			EmotionPrompt: n.EmotionPrompt,
		})
	}
}

// noticeFunction routes a body notice to the function that owns it: emotion
// and drive belong to 心情, reason/insight to 思考, substrate readings to the
// debug-only 仪表 channel. Empty Kind keeps the old behaviour (思考).
func noticeFunction(n EngineNotice) string {
	switch n.Kind {
	case "emotion", "drive":
		return FuncEmotion
	case "substrate":
		return FuncDebug
	case "reason", "insight":
		return FuncBrain
	}
	return FuncBrain
}

// StartMemory starts the single timeline ticker. The tick only captures newly
// greyed write events and checks layer capacities/ages; it is not a second
// trigger beside the capacity rule.
func (k *Kernel) StartMemory() {
	if k.memTimeline == nil {
		return
	}
	go func() {
		t := time.NewTicker(memoryTick)
		defer t.Stop()
		_, _ = k.tickMemory(time.Now())
		for range t.C {
			_, _ = k.tickMemory(time.Now())
		}
	}()
}

// StartInfoExpiry ticks the information store so time-limited [心情] spike
// notices auto-gray after their minute even when no turn is running.
func (k *Kernel) StartInfoExpiry() {
	if k == nil || k.info == nil {
		return
	}
	go func() {
		t := time.NewTicker(time.Second)
		defer t.Stop()
		for range t.C {
			k.info.Expire(time.Now())
		}
	}()
}

func (k *Kernel) tickMemory(now time.Time) (int, error) {
	if k.memTimeline == nil || k.info == nil {
		return 0, nil
	}
	k.memTimeline.Capture(k.info, k.agent, now)
	ctx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
	defer cancel()
	return k.memTimeline.Reconcile(ctx, now)
}

// MemoryOverview exposes the simple timeline state for settings/diagnostics.
func (k *Kernel) MemoryOverview() map[string]any {
	if k.memTimeline != nil {
		return k.memTimeline.Stats()
	}
	return map[string]any{}
}

// MemoryLayers 给设置页看的三层统计。
func (k *Kernel) MemoryLayers() map[string]any {
	out := k.MemoryOverview()
	if k.memLayers != nil {
		attempts, hits, rule, model, clarify := k.memLayers.RecallUsage()
		out["recallAttempts"] = attempts
		out["recallHits"] = hits
		out["recallRule"] = rule
		out["recallModel"] = model
		out["recallClarify"] = clarify
	}
	return out
}

// SplitMineMemory 把历史大块拆成单条，启动后后台慢慢跑。
func (k *Kernel) SplitMineMemory(limit int) (int, error) {
	if k.memLayers == nil {
		return 0, nil
	}
	return k.memLayers.SplitMineBackfill(time.Now(), limit)
}

// MineMarkdown is the export text of all timeline layers.
func (k *Kernel) MineMarkdown() string {
	if k.memTimeline == nil {
		return memoryExportTitle(k.name) + "\n\n（还没有可导出的内容。）\n"
	}
	return k.memTimeline.Markdown(k.name)
}

// FoldMemoryNow captures new grey write events and runs the single
// capacity/age check now.
func (k *Kernel) FoldMemoryNow() (int, error) {
	if k.memTimeline == nil {
		return 0, fmt.Errorf("记忆管线还没启动")
	}
	return k.tickMemory(time.Now())
}

// DigestMemory is the manual CLI entry for the same timeline tick. It captures
// new grey write events and runs the single capacity/age check.
func (k *Kernel) DigestMemory(ctx context.Context) (SmallBrainResult, error) {
	n, err := k.tickMemory(time.Now())
	if err != nil {
		return SmallBrainResult{}, err
	}
	if n == 0 {
		return SmallBrainResult{Skipped: true, Reason: "还没有到容量的记忆"}, nil
	}
	return SmallBrainResult{Digest: fmt.Sprintf("已处理 %d 条", n), Bytes: int64(n), Files: []string{"timeline"}}, nil
}

// Old 450k SmallBrain daily digest is retired. Time layers are compressed only
// by MemoryTimeline.Reconcile; call sites stay harmless.
func (k *Kernel) maybeDigest() {
	_ = k
}

func (k *Kernel) appendAssistant(text string) {
	k.appendAssistantWith(FuncChat, text, "")
}

// appendAssistantWith records the reply under the function that produced it:
// 聊天 for a normal turn, 回忆 when the turn came out of remembering. A recall
// reply is written as a one-line summary of the episode, never as the original
// wording, so the memory does not end up with the same conversation twice.
func (k *Kernel) appendAssistantWith(function, text, recallLabel string, segments ...string) {
	now := time.Now()
	m := ChatMessage{Role: "assistant", Content: text, At: now.Format(time.RFC3339)}
	if len(segments) > 0 {
		m.Segments = append([]string(nil), segments...)
	}
	body := text
	knowledge := KnowledgeObserved
	if function == FuncRecall {
		body = recallMemoryLine(text, recallLabel)
		knowledge = KnowledgeInteroception
	}
	k.mu.Lock()
	refs := k.lastUserEvent
	k.mu.Unlock()
	reply := HubEvent{
		Function: function,
		Text:     body, Knowledge: knowledge, Importance: 2, Memory: MemoryWrite, Source: "chat",
	}
	if refs != "" {
		reply.References = []string{refs}
	}
	k.recordAgentOutbound(reply, now)
	// 每轮结束看一眼时间层：只接收新灰的写入记忆事件，到量才压。
	if k.memTimeline != nil {
		go func() { _, _ = k.tickMemory(time.Now()) }()
	}
	// 回复说完也算一次判断：她对自己刚说的话是什么感受。
	k.finishBrainRound(body)
	k.drainNotices()
	k.mu.Lock()
	k.history = append(k.history, m)
	// Keep the in-memory window bounded; the JSONL file keeps the full log.
	if len(k.history) > 40 {
		k.history = append([]ChatMessage(nil), k.history[len(k.history)-40:]...)
	}
	k.mu.Unlock()
	k.persistMessage(m)
}

// recordAgentOutbound is the single recording seam for an agent functional
// reply once the caller has routed it. It owns the fields the model must never
// supply — actor 我, event time, Format 2 — and sends the event through the
// same admission as every other information-hub event. Capability-specific
// fields (function, memory, references, query round) stay with the caller.
// Query results are capability results, not agent replies, and use recordRef.
func (k *Kernel) recordAgentOutbound(e HubEvent, now time.Time) (string, bool) {
	if now.IsZero() {
		now = time.Now()
	}
	e.Actor = ActorAgent
	e.At = now.Format("2006-01-02 15:04")
	e.Format = InfoFormatV2
	if e.Function == FuncChat {
		// 智能体向 [对话] 出了声：之前“对方选择沉默”的提示应随时间消失。
		k.ClearReplySilence()
	}
	if strings.TrimSpace(e.Text) == "" {
		return "", false
	}
	id, ok, _ := k.recordRef(e)
	return id, ok
}

// recallMemoryLine turns a recall reply into one compact memory line: drop the
// opening "我想起来了", drop action brackets, keep the first sentence, cap it.
func recallMemoryLine(reply, label string) string {
	s := strings.TrimSpace(reply)
	var clean strings.Builder
	for _, r := range s {
		switch r {
		case '〖', '【':
			continue
		case '〗', '】':
			continue
		}
		clean.WriteRune(r)
	}
	s = strings.TrimSpace(clean.String())
	s = strings.TrimLeft(s, "，,。.、 ")
	for _, prefix := range []string{"我想起来了", "我想起来", "我想起了", "我记得", "嗯，"} {
		s = strings.TrimSpace(strings.TrimPrefix(s, prefix))
	}
	if i := strings.IndexAny(s, "。！？!?"); i > 0 {
		s = s[:i]
	}
	s = strings.Join(strings.Fields(s), " ")
	r := []rune(s)
	if len(r) > 60 {
		r = append(r[:60], '…')
	}
	out := string(r)
	if strings.TrimSpace(out) == "" {
		return "我又想起了一阵，但没抓住细节。"
	}
	if label != "" {
		return "关于" + label + "：" + out
	}
	return out
}

// lifecycleState is the one-time "we met" marker. It lives next to chat.jsonl
// and is written once; the memory line is the human-readable copy.
type lifecycleState struct {
	MetAt string `json:"metAt,omitempty"`
}

func (k *Kernel) lifecyclePath() string {
	return filepath.Join(k.agentDir, "entity", "state", "lifecycle.json")
}

// metAtTime reads the "we met" marker for the 初见 layer. A missing or broken
// file returns the zero time, which drops the layer instead of blocking chat.
func (k *Kernel) metAtTime() time.Time {
	b, err := os.ReadFile(k.lifecyclePath())
	if err != nil {
		return time.Time{}
	}
	var lc lifecycleState
	if err := json.Unmarshal(b, &lc); err != nil {
		return time.Time{}
	}
	at, err := time.Parse(time.RFC3339, strings.TrimSpace(lc.MetAt))
	if err != nil {
		return time.Time{}
	}
	return at
}

// ensureMeeting writes the meeting line exactly once, the first time this agent
// is talked to. It is a small-brain memory line: first person, no hub event, no
// cooldown logic. metAt in lifecycle.json is the guard, so the line survives a
// long gap between creation and the first chat.
func (k *Kernel) ensureMeeting(now time.Time) {
	path := k.lifecyclePath()
	var lc lifecycleState
	if b, err := os.ReadFile(path); err == nil {
		_ = json.Unmarshal(b, &lc)
	}
	if strings.TrimSpace(lc.MetAt) != "" {
		return
	}
	who := strings.TrimSpace(k.agent.UserNickname)
	if who == "" {
		who = strings.TrimSpace(firstUserTitle(k.agent.UserTitle))
	}
	if who == "" {
		who = ActorUser
	}
	line := "我认识了对方，" + who
	if rel := strings.TrimSpace(k.agent.Relation); rel != "" {
		line = "我认识了我的" + rel + "，" + who
	}
	// One write: the normal information-hub event path. If it becomes grey it
	// enters today through the timeline like every other write-memory event.
	if _, ok := k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Project: k.sceneName(), Function: FuncBrain, Actor: ActorAgent,
		Text: line, Knowledge: KnowledgeInteroception, Importance: 2,
		Memory: MemoryWrite, Cooldown: "meet", Source: "lifecycle",
	}); !ok {
		return
	}
	lc.MetAt = now.Format(time.RFC3339)
	if b, err := json.MarshalIndent(lc, "", "  "); err == nil {
		_ = os.MkdirAll(filepath.Dir(path), 0o755)
		_ = os.WriteFile(path, append(b, '\n'), 0o644)
	}
}

func callChatCompletion(ctx context.Context, cfg KernelConfig, system string, history []ChatMessage) (string, error) {
	msgs := make([]ChatMessage, 0, len(history)+1)
	if strings.TrimSpace(system) != "" {
		msgs = append(msgs, ChatMessage{Role: "system", Content: system})
	}
	msgs = append(msgs, history...)
	// Do not send the local "at" timestamp to model providers.
	apiMessages := make([]map[string]string, 0, len(msgs))
	for _, m := range msgs {
		apiMessages = append(apiMessages, map[string]string{"role": m.Role, "content": m.Content})
	}
	payload := map[string]any{
		"model":    cfg.Model,
		"messages": apiMessages,
		"stream":   false,
	}
	body, err := json.Marshal(payload)
	if err != nil {
		return "", err
	}
	base := strings.TrimRight(strings.TrimSpace(cfg.BaseURL), "/")
	url := base + "/chat/completions"
	if strings.HasSuffix(base, "/chat/completions") {
		url = base
	}
	req, err := http.NewRequestWithContext(ctx, http.MethodPost, url, bytes.NewReader(body))
	if err != nil {
		return "", err
	}
	req.Header.Set("Content-Type", "application/json")
	req.Header.Set("Authorization", "Bearer "+cfg.APIKey)
	client := &http.Client{Timeout: 60 * time.Second}
	resp, err := client.Do(req)
	if err != nil {
		code := genCodeNetwork
		var ne net.Error
		if errors.Is(err, context.DeadlineExceeded) || (errors.As(err, &ne) && ne.Timeout()) {
			code = genCodeTimeout
		}
		return "", &modelError{Code: code, Snippet: truncateRunes(err.Error(), 200), Err: err}
	}
	defer resp.Body.Close()
	raw, _ := io.ReadAll(io.LimitReader(resp.Body, 2<<20))
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		me := &modelError{
			Code:    classifyStatus(resp.StatusCode),
			Status:  resp.StatusCode,
			Snippet: truncateRunes(string(raw), 200),
		}
		// 走内核配置的请求自动上报鉴权结果（401/403 才落状态）。
		cfg.keyObs.failed(me)
		return "", me
	}
	cfg.keyObs.ok()
	var parsed struct {
		Choices []struct {
			Message struct {
				Content string `json:"content"`
			} `json:"message"`
		} `json:"choices"`
	}
	if err := json.Unmarshal(raw, &parsed); err != nil {
		return "", fmt.Errorf("模型响应格式不对: %w", err)
	}
	if len(parsed.Choices) == 0 || strings.TrimSpace(parsed.Choices[0].Message.Content) == "" {
		return "", errors.New("模型返回了空回复")
	}
	return strings.TrimSpace(parsed.Choices[0].Message.Content), nil
}

func (k *Kernel) handleHealth(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": k.Status()})
}

func (k *Kernel) handleState(w http.ResponseWriter, r *http.Request) {
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "status": k.Status()})
}

func (k *Kernel) handleHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "只支持 GET"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "messages": k.History()})
}

func (k *Kernel) EmotionState() map[string]any {
	if k.emotion == nil {
		return map[string]any{"started": false}
	}
	out := k.emotion.StateView()
	if k.brainEval != nil {
		seq, changes := k.brainEval.AppliedState()
		out["brainEval"] = map[string]any{"seq": seq, "changes": changes}
	}
	return out
}

// LockEmotionOnLeave freezes emotion and substrates when the agent process exits.
func (k *Kernel) LockEmotionOnLeave() error {
	if k.emotion == nil {
		return nil
	}
	return k.emotion.LockOnLeave()
}

// EmotionDebug returns the read-only debug snapshot (params + recent history).
func (k *Kernel) EmotionDebug() emotionDebug {
	if k.emotion == nil {
		return emotionDebug{}
	}
	d := k.emotion.Debug()
	if k.brainEval != nil {
		d.BrainEval = k.brainEval.DebugView()
	}
	return d
}

// BrainState proxies the substrate diagnostics to the app service without
// exposing the engine itself.
func (k *Kernel) BrainState() map[string]any {
	if k.emotion == nil {
		return map[string]any{"started": false}
	}
	return k.emotion.BrainState()
}

// DrivesState is the read-only "现在想干什么" view for the detail panel. It
// advances the battery to now but never starts an action.
func (k *Kernel) DrivesState() DriveSnapshot {
	now := time.Now()
	var emo, sub map[string]float64
	if k.emotion != nil {
		emo, sub = k.emotion.DriveInputs(now)
	}
	return k.drives.Snapshot(now, emo, sub, lastSeenAt(k.agentDir))
}

func (k *Kernel) handleEmotion(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "只支持 GET"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "emotion": k.EmotionState()})
}

// hubPromptText renders the recent timeline for the prompt. The information hub
// is the agent's only window on what happened outside the chat, so the lines go
// in verbatim and in order: no scoring, no filtering, only the tail budget.
// NotePanelOpen is the launcher telling the agent "the panel was just opened".
// When the last real conversation is far enough back and this particular gap
// has not been announced yet, it becomes one hub line so the agent notices the
// silence on its own. It never writes memory: an absence is not an event in the
// relationship, it is a fact about the clock.
func (k *Kernel) NotePanelOpen(now time.Time) bool {
	// The first time the panel opens is the first time we meet, even before
	// the first message. ensureMeeting is guarded by lifecycle.metAt.
	k.ensureMeeting(now)
	gap, ok := panelOpenGap(k.agentDir, now)
	if !ok {
		return false
	}
	text := fmt.Sprintf("已经 %s没和对方说上话了。", formatGapCN(gap))
	k.record(HubEvent{
		At: now.Format("2006-01-02 15:04"), Function: FuncBrain, Actor: ActorAgent,
		Text: text, Knowledge: KnowledgeObserved, Importance: 1,
		Memory: MemorySkip, Visibility: VisibilityAgent, Source: "time",
	})
	markPanelOpenNoticed(k.agentDir, now)
	return true
}
func (k *Kernel) hubPromptText(now time.Time) string {
	if k.hub == nil {
		return ""
	}
	events := k.hub.RecentSince(hubPromptEvents, now.Add(-hubPromptWindow))
	if len(events) == 0 {
		return ""
	}
	lines := make([]string, 0, len(events))
	for _, e := range events {
		// Debug rows are instrument readings; a person cannot feel their own
		// substrate levels, so they must never reach the agent's eyes.
		if e.Visibility == VisibilityDebug {
			continue
		}
		lines = append(lines, e.LineWith(k.agent))
	}
	if len(lines) == 0 {
		return ""
	}
	return strings.Join(lines, "\n")
}

// PromptPreview returns the resident prompt as it would be sent right now.
// It never mutates emotion state (no prompt bookkeeping, no save), so the
// docs/CLI preview cannot swallow a real "此刻" line.
func (k *Kernel) PromptPreview() Prompt {
	k.mu.Lock()
	agent, persona := k.agent, k.system
	k.mu.Unlock()
	mood := ""
	if k.emotion != nil {
		mood = k.emotion.PromptPreview()
	}
	now := time.Now()
	live := k.liveContext(agent, now)
	summary := ""
	if k.memTimeline != nil {
		summary = k.memTimeline.PromptBlock(now)
	}
	// 用户不是关系网对象；预览与真实回合一致，不从关系卡拉 user:owner。
	objectLayer := ""
	p := BuildPromptWithObjectAndBody(agent, persona, "", mood, "", "", "", nil, live, summary, "", k.metAtTime(), nil, "", objectLayer, "", now)
	// 预览 pending 的 [场景] 条件但不消费；Chat 成功送达模型后才消费。
	sceneCondition, _ := k.peekSceneCondition()
	k.applySceneConditionToPrompt(&p, sceneCondition)
	k.applyBodyConditionToPrompt(&p)
	return p
}

// liveContext chooses the information-hub view for this turn. Once any
// Format-2 event exists, only InfoStore's active set is read (per-function
// rules, no legacy whitelist/round/character caps). Before that, old rows keep
// their legacy LiveWindow so existing agents do not lose context on upgrade.
func (k *Kernel) liveContext(agent Agent, now time.Time) string {
	if k.info != nil && k.info.Managed() {
		live, _ := k.info.ContextText(agent)
		return live
	}
	if k.memLayers == nil || k.hub == nil {
		return ""
	}
	live, _ := k.memLayers.LiveWindow(k.hub.Recent(400), agent, now)
	return live
}

func (k *Kernel) handlePrompt(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "只支持 GET"})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "prompt": k.PromptPreview()})
}

func (k *Kernel) handleChat(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"ok": false, "error": "只支持 POST"})
		return
	}
	var req struct {
		Text string `json:"text"`
	}
	if err := json.NewDecoder(io.LimitReader(r.Body, 64<<10)).Decode(&req); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"ok": false, "error": "请求格式不对"})
		return
	}
	reply, err := k.Chat(r.Context(), req.Text)
	if err != nil {
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": reply})
}

// moduleEventBody 是 BAB转发进来的模组事件（P3）。
type moduleEventBody struct {
	Project      string   `json:"project"`
	Function     string   `json:"function"`
	FunctionKind string   `json:"functionKind,omitempty"`
	Actor        string   `json:"actor"`
	Text         string   `json:"text"`
	Intent       string   `json:"intent,omitempty"`
	References   []string `json:"references,omitempty"`
	Visibility   string   `json:"visibility,omitempty"`
	Importance   int      `json:"importance,omitempty"`
	Summary      string   `json:"summary,omitempty"`
	Source       string   `json:"source,omitempty"`
	// P7 B1：网关按实例权限带进来；false 时只进 hub，不写记忆、不动情绪。
	Memory  bool `json:"memory,omitempty"`
	Emotion bool `json:"emotion,omitempty"`
	// Object is the person in the conversation window ([对象]); it belongs to
	// that [功能] window and must not be flattened into a generic role label.
	Object        string `json:"object,omitempty"`
	Member        string `json:"member,omitempty"`
	ObjectDisplay string `json:"objectDisplay,omitempty"`
	ObjectRole    string `json:"objectRole,omitempty"`
}

// handleModuleEvent 写一条来自 PBAB 的事件。鉴权与准入在 BAB网关做过了，
// 这里只做字段兜底：hub 的唯一写者仍然是内核。
func (k *Kernel) handleModuleEvent(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	var body moduleEventBody
	if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 256<<10)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求体不是 JSON"})
		return
	}
	text := strings.TrimSpace(body.Text)
	if text == "" {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "text 不能为空"})
		return
	}
	actor := strings.TrimSpace(body.Actor)
	if actor == "" {
		actor = ActorUser
	}
	switch actor {
	case ActorUser, ActorAgent, ActorGuest:
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "actor 只能是 用户/智能体/第三方"})
		return
	}
	visibility := strings.ToLower(strings.TrimSpace(body.Visibility))
	if visibility == "" {
		visibility = VisibilityAgent
	}
	switch visibility {
	case VisibilityAgent, VisibilityDebug:
	default:
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "visibility 只能是 agent/debug"})
		return
	}
	project := strings.TrimSpace(body.Project)
	if project == "" {
		project = "PBAB"
	}
	function := strings.TrimSpace(body.Function)
	if function == "" {
		function = "event"
	}
	object := strings.TrimSpace(body.Object)
	actorLabel := actor
	if strings.TrimSpace(body.ObjectDisplay) != "" && actor != ActorAgent && actor != ActorResult {
		actorLabel = strings.TrimSpace(body.ObjectDisplay)
	} else if object != "" && actor != ActorAgent && actor != ActorResult {
		actorLabel = object
	}
	importance := body.Importance
	if importance <= 0 {
		importance = 1
	}
	source := strings.TrimSpace(body.Source)
	if source == "" {
		source = "pbab"
	}
	memory := MemorySkip
	if body.Memory {
		memory = MemoryWrite
	}
	id, hubOK, memOK := k.recordRef(HubEvent{
		At:         time.Now().Format("2006-01-02 15:04"),
		Project:    project,
		Function:   function,
		Actor:      actorLabel,
		Text:       text,
		Intent:     strings.TrimSpace(body.Intent),
		References: body.References,
		Knowledge:  KnowledgeObserved,
		Importance: importance,
		Visibility: visibility,
		Memory:     memory,
		Summary:    strings.TrimSpace(body.Summary),
		Source:     source,
		ObjectID:   object,
		ObjectRole: strings.TrimSpace(body.ObjectRole),
	})
	if !hubOK {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"error": "写信息统筹失败"})
		return
	}
	memoryReason := ""
	if !memOK {
		if !body.Memory {
			memoryReason = "权限未开"
		} else {
			memoryReason = "不值得记"
		}
	}
	emotionDone := false
	if body.Emotion && k.emotion != nil {
		k.emotion.NoteMessage(text, actor == ActorUser)
		emotionDone = true
	}
	emotionReason := ""
	if !emotionDone {
		if !body.Emotion {
			emotionReason = "权限未开"
		} else {
			emotionReason = "情绪引擎不可用"
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{
		"ok": true, "id": id,
		"memory": memOK, "memoryReason": memoryReason,
		"emotion": emotionDone, "emotionReason": emotionReason,
	})
}

// moduleReplyEvent 是 BAB聚合后送进来的一条事件（P4）。
type moduleReplyEvent struct {
	ID    string `json:"id"`
	Actor string `json:"actor"`
	Text  string `json:"text"`
	// Kind/Slug/Name 让宿主把模组房间消息按“用户 / 其他成员”写进自己的
	// 信息统筹；旧模组不传时按 Actor 兜底推断（用户或成员名）。
	Kind string `json:"kind,omitempty"` // user | member
	Slug string `json:"slug,omitempty"`
	Name string `json:"name,omitempty"`
	At   string `json:"at,omitempty"`
	// Object 是模组声明的对象 ID（可选）；缺省时用 kind/slug 把发言者映射成
	// user:owner / agent:<slug>。ObjectDisplay/HostRef 仅用于未在实例 objects
	// 里声明、但由模组直接带来的对象。
	Object        string `json:"object,omitempty"`
	ObjectDisplay string `json:"objectDisplay,omitempty"`
	HostRef       string `json:"hostRef,omitempty"`
}

// moduleReplyBody 是 /v1/modules/reply 的请求：一批事件 + 功能说明/提示词。
type moduleReplyBody struct {
	Project        string              `json:"project"`
	Function       string              `json:"function"`
	Window         string              `json:"window,omitempty"`
	Capabilities   []string            `json:"capabilities,omitempty"`
	Instance       string              `json:"instance"`
	Member         string              `json:"member,omitempty"`         // P4-2：这一批的收件成员（共用/共处）
	Overview       string              `json:"overview,omitempty"`       // 桥模型唯一模组概览句（模组ID/功能/名字）
	ObjectRelation string              `json:"objectRelation,omitempty"` // 本批遇到的模组对象的关系网位置片（仅在已有历史时注入）
	Objects        []moduleReplyObject `json:"objects,omitempty"`        // 宿主映射后的对象身份；回复成功后异步交给关系观察器
	ModulePrompt   string              `json:"modulePrompt,omitempty"`   // 只在回复本模组功能时注入的模组级说明
	Description    string              `json:"description,omitempty"`
	Prompt         string              `json:"prompt,omitempty"`
	// Identity 是模组注册对象生成的身份/角色层（自己、管理号、当前对象等）；
	// 只进模组回复的 system，不属于宿主关系卡。
	Identity string             `json:"identity,omitempty"`
	Source   string             `json:"source,omitempty"`
	Events   []moduleReplyEvent `json:"events"`
	// IngestEvents 由宿主在 agent-reply 转发时设置：先把这一批事件写进本内核
	// 的 Hub/InfoStore，再生成回复；房间 room-round 路径则预先用 /v1/modules/ingest 入账。
	IngestEvents bool `json:"ingestEvents,omitempty"`
}

// moduleReplySystem 把「你正在哪个窗口、这里刚收到什么」拼进系统提示。
// 纯函数，方便单测；不改 k.system 本身。
func moduleReplySystem(base, project, window, description, prompt string, events []moduleReplyEvent) string {
	var b strings.Builder
	b.WriteString(strings.TrimSpace(base))
	fmt.Fprintf(&b, "\n\n# 你正在「%s」的「%s」里说话\n", project, window)
	if description != "" {
		b.WriteString("这个功能是：" + description + "\n")
	}
	if prompt != "" {
		b.WriteString("功能给你定的说法：" + prompt + "\n")
	}
	b.WriteString("\n优先用 reply 工具回复本轮的可回复功能窗口；本窗口的回话要把这件事答完，也可以选择不回。不要复述编号或时间；不要解释你在做什么；不要写角色名或方括号。\n")
	return b.String()
}

// moduleReplySystemForBridge 是 protocol 2 的回复规则/概览句；本批房间记录
// 已写入信息统筹，由 InfoStore.ContextText 提供，这里不再拼第二份 events 正文。
func moduleReplySystemForBridge(base, overview, window, objectRelation string, events []moduleReplyEvent) string {
	var b strings.Builder
	b.WriteString(strings.TrimSpace(base))
	b.WriteString("\n\n" + strings.TrimSpace(overview) + "\n")
	if window != "" {
		fmt.Fprintf(&b, "\n当前回复的[功能]是「%s」。\n", window)
	}
	if relation := strings.TrimSpace(objectRelation); relation != "" {
		b.WriteString("\n" + objectBlock(relation) + "\n")
	}
	b.WriteString("\n优先用 reply 工具回复本轮的可回复功能窗口；本窗口的回话要把这件事答完，也可以选择不回。不要复述编号或时间；不要解释你在做什么；不要写角色名或方括号。\n")
	return b.String()
}

// handleModuleReply：一批事件 → 一句回复，并把回复写成一条 hub 行（引用本批事件）。
func (k *Kernel) handleModuleReply(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		w.Header().Set("Allow", http.MethodPost)
		writeJSON(w, http.StatusMethodNotAllowed, map[string]any{"error": "只接受 POST"})
		return
	}
	var body moduleReplyBody
	if err := json.NewDecoder(io.LimitReader(r.Body, 256<<10)).Decode(&body); err != nil {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "请求格式不对"})
		return
	}
	if len(body.Events) == 0 {
		writeJSON(w, http.StatusBadRequest, map[string]any{"error": "这一批没有事件"})
		return
	}
	project := strings.TrimSpace(body.Project)
	if project == "" {
		project = "PBAB"
	}
	function := strings.TrimSpace(body.Function)
	if function == "" {
		function = "event"
	}
	window := strings.TrimSpace(body.Window)
	if window == "" {
		window = strings.TrimSpace(body.Instance)
	}
	if window == "" {
		window = function
	}
	// agent-reply 兼容路径：先把模组房间事件写入本内核信息统筹，再只从
	// 信息统筹读上下文。入库后把事件 id 换成 Hub 行 id，供回复引用。
	if body.IngestEvents {
		ingestProject := strings.TrimSpace(body.Project)
		if ingestProject == "" || ingestProject == "PBAB" {
			ingestProject = strings.TrimPrefix(strings.TrimSpace(body.Source), "pbab:")
		}
		mapping, ingestErr := k.ingestModuleEvents(ingestProject, window, body.Instance, body.Source, body.Member, body.Events)
		if ingestErr != nil {
			writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "写入信息统筹失败：" + ingestErr.Error()})
			return
		}
		for i := range body.Events {
			if hubID := mapping[strings.TrimSpace(body.Events[i].ID)]; hubID != "" {
				body.Events[i].ID = hubID
			}
		}
	}
	if len(body.Capabilities) > 0 {
		allowed := false
		for _, c := range body.Capabilities {
			if c == CapReplyable {
				allowed = true
				break
			}
		}
		if !allowed {
			writeJSON(w, http.StatusForbidden, map[string]any{"ok": false, "error": "这个功能不可回复"})
			return
		}
	}

	k.chatMu.Lock()
	defer k.chatMu.Unlock()
	k.setTriggerDepth(0)
	defer k.setTriggerDepth(0)

	k.mu.Lock()
	cfg := k.config
	agent := k.agent
	persona := k.system
	k.mu.Unlock()
	refs := make([]string, 0, len(body.Events))
	for _, e := range body.Events {
		refs = append(refs, e.ID)
	}
	if strings.TrimSpace(cfg.APIKey) == "" {
		// 没配 Key：不调用模型、不写智能体回复行、不回传模组（skipped 不是
		// 错误）；只在保姆栏提示。
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": "", "id": "", "refs": len(refs), "skipped": true})
		return
	}
	// 当前模组窗口是这一轮的触发源（最高优先级），并把触发历史记入统一表。
	currentTargetID := moduleReplyTargetID(body.Source, body.Instance)
	causeLabel := "模组「" + project + "」的「" + window + "」"
	for _, mt := range k.moduleWindowTargets() {
		if mt.ModuleID == strings.TrimSpace(body.Source) && mt.InstanceID == strings.TrimSpace(body.Instance) {
			currentTargetID = moduleReplyTargetID(mt.ModuleID, mt.InstanceID)
			causeLabel = moduleTargetLabel(mt)
			break
		}
	}
	now := time.Now()
	cause := turnTrigger{
		TargetID: currentTargetID, Label: causeLabel, Kind: triggerKindModule,
		EventID: refs[0], Text: firstModuleReplyText(body.Events), Source: "pbab:" + strings.TrimSpace(body.Source), At: now, Depth: 1,
	}
	if !k.noteTriggerHistory(cause, 1, false) {
		// 同一窗口自动触发超频：不叫模型、不回传模块（防跨智能体往复循环）。
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": "", "id": "", "refs": len(refs), "skipped": true})
		return
	}
	turn := agentTurnContext{CurrentTargetID: currentTargetID, Causes: []turnTrigger{cause}}
	baseSystem := agentSystemBase(persona)
	// 关系提示词：创建智能体时就有的用户关系（名字/用户昵称/关系/称呼）。
	// 用户不是关系网功能对象；模块回复不再从关系网拉 user:owner。
	if rb := strings.TrimSpace(relationBlock(agent)); rb != "" {
		baseSystem += "\n\n" + rb
	}
	system := ""
	if overview := strings.TrimSpace(body.Overview); overview != "" {
		system = moduleReplySystemForBridge(baseSystem, overview, window, body.ObjectRelation, body.Events)
	} else {
		system = moduleReplySystem(baseSystem, project, window, body.Description, body.Prompt, body.Events)
		if modulePrompt := strings.TrimSpace(body.ModulePrompt); modulePrompt != "" {
			system += "\n\n# 关于这个模组\n" + modulePrompt
		}
		if identity := strings.TrimSpace(body.Identity); identity != "" {
			system += "\n\n# 你在模组里的身份\n" + identity
		}
	}
	if k.info != nil {
		if contextText, n := k.info.ContextText(agent); n > 0 && strings.TrimSpace(contextText) != "" {
			system += "\n\n# 你的感知\n" + contextText
		}
	}
	// 模块回复不拉取 user:owner 关系网对象：用户已在系统/人格/模组概览与
	// 关系提示词里；功能对象提示词只由非用户对象生成（body.ObjectRelation）。
	system += k.replyRosterBlock(now, turn)

	// 模块回复只看 system（人格 + 本批事件与功能说明）和一个极简触发 user；
	// 用户侧聊天历史（k.history / chat.jsonl）不是上下文，不送模型。
	ctx, cancel := context.WithTimeout(context.Background(), 60*time.Second)
	defer cancel()
	result, err := callChatCompletionWithToolsAndTrigger(ctx, cfg, system, k.agentToolDefsForTurn(now, turn), moduleReplyUserTrigger)
	if err != nil {
		if errors.Is(err, errEmptyChatResponse) {
			// Keeping silent in the current window is allowed.
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": "", "id": "", "refs": len(refs), "skipped": true})
			return
		}
		// 401/403：Key 失效。记状态并静默 skip（不写回复、不回传模组）；
		// 网络/超时/5xx 仍按原来的错误路径返回。
		if k.noteModelAuthFailure(err) {
			writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": "", "id": "", "refs": len(refs), "skipped": true})
			return
		}
		writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": err.Error()})
		return
	}
	doneAt := time.Now()
	toolOutcome, toolErr := k.runAgentToolCallsForTurn(turn, result.ToolCalls, doneAt)
	moduleTexts := append([]string(nil), toolOutcome.ModuleReplies...)
	if len(moduleTexts) == 0 {
		if content := strings.TrimSpace(strings.Trim(result.Content, "「」\"'")); content != "" {
			moduleTexts = append(moduleTexts, content)
		}
	}
	var cleaned []string
	for _, raw := range moduleTexts {
		if t := strings.TrimSpace(strings.Trim(raw, "「」\"'")); t != "" {
			cleaned = append(cleaned, t)
		}
	}
	reply := strings.Join(cleaned, "\n")
	if reply == "" {
		if toolErr != nil && toolOutcome.executed() == 0 {
			writeJSON(w, http.StatusBadGateway, map[string]any{"ok": false, "error": toolErr.Error()})
			return
		}
		// Current-window reply is optional: the agent may have spoken in another
		// window through its tool, or chosen not to speak this time.
		writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": "", "id": "", "refs": len(refs), "skipped": true})
		return
	}
	id, hubOK := k.recordAgentOutbound(HubEvent{
		Project:    project,
		Function:   window,
		Text:       reply,
		Intent:     "reply",
		References: refs,
		Knowledge:  KnowledgeObserved,
		Importance: 1,
		Visibility: VisibilityAgent,
		Source:     "pbab:" + strings.TrimSpace(body.Source),
	}, doneAt)
	if !hubOK {
		writeJSON(w, http.StatusInternalServerError, map[string]any{"ok": false, "error": "写信息统筹失败"})
		return
	}
	// protocol 2：回复成功写 hub 之后才异步整理模组对象的位置片；不阻塞、不影响回复结果。
	if strings.TrimSpace(body.Overview) != "" && len(body.Objects) > 0 {
		moduleID := strings.TrimSpace(body.Project)
		if moduleID == "" {
			moduleID = strings.TrimPrefix(strings.TrimSpace(body.Source), "pbab:")
		}
		incoming := moduleReplyObservationText(body.Events)
		seenObjects := map[string]bool{}
		for _, o := range body.Objects {
			id := strings.TrimSpace(o.ID)
			if id == "" || seenObjects[id] || !validObjectKind(id) {
				continue
			}
			seenObjects[id] = true
			display := strings.TrimSpace(o.Display)
			go func(objectID, display string) {
				obsCtx, cancel := context.WithTimeout(context.Background(), 30*time.Second)
				defer cancel()
				k.observeModuleRelationTurn(obsCtx, cfg, moduleID, body.Instance, window, objectID, display, incoming, reply, time.Now())
			}(id, display)
		}
	}
	writeJSON(w, http.StatusOK, map[string]any{"ok": true, "reply": reply, "id": id, "refs": len(refs)})
}

func moduleReplyObservationText(events []moduleReplyEvent) string {
	start := 0
	if len(events) > 4 {
		start = len(events) - 4
	}
	var b strings.Builder
	for _, e := range events[start:] {
		if t := strings.TrimSpace(e.Text); t != "" {
			fmt.Fprintf(&b, "[%s] %s\n", strings.TrimSpace(e.Actor), t)
		}
	}
	return strings.TrimSpace(b.String())
}

func firstModuleReplyText(events []moduleReplyEvent) string {
	if len(events) == 0 {
		return ""
	}
	return strings.TrimSpace(events[0].Text)
}

func writeJSON(w http.ResponseWriter, status int, value any) {
	w.Header().Set("Content-Type", "application/json; charset=utf-8")
	w.WriteHeader(status)
	_ = json.NewEncoder(w).Encode(value)
}
