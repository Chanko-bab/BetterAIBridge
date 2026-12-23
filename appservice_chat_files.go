package main

// 聊天附件（图片 / 视频 / 文档）的后端入口。
//
// 这条链路刻意不碰 kernel.go / function_calling.go：
//   - PickChatFiles 打开本机多选对话框，校验后把待发文件登记为短期句柄；
//   - SendChatWithFiles 把句柄对应文件落盘到
//     <智能体>/entity/state/chat_attachments/<turn>/，提取文档正文、按需用
//     视觉模型读图，然后把「附件清单 + 正文摘录 / 图片描述」并入用户消息，
//     交给内核原有的 Chat 回合；
//   - 清单里嵌一个 <!--bab-attachments:{...}--> JSON 注释，聊天页可据此把
//     chat.jsonl 里的用户消息还原成「原文 + 附件气泡」，模型则能从既有的
//     信息统筹上下文（系统提示）里直接读到附件信息；
//   - ChatFilePolicy 把限额与支持的扩展名交给前端展示，前后端只有这一份真值来源。
//
// 图片：优先用 cfg.VisionModel（没配则用主模型）调既有的
// callChatCompletionVision 做一次多模态读图，把描述带进本轮上下文；不支持看图、
// 超时、鉴权失败、格式/大小不支持时一律把状态标为「仅保存」并给出明确提示，
// 绝不静默假装看过。视频只保存原文件并明确告知模型与用户「看不到画面」。

import (
	"archive/zip"
	"bytes"
	"context"
	"crypto/rand"
	"encoding/base64"
	"encoding/hex"
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"image"
	"image/color"
	_ "image/gif"
	"image/jpeg"
	_ "image/png"
	"io"
	"math"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"sync"
	"time"
	"unicode"
	"unicode/utf16"
	"unicode/utf8"

	"github.com/wailsapp/wails/v3/pkg/application"
)

const (
	chatFileMaxCount    = 6
	chatFileMaxImage    = int64(8 << 20)   // 单张图片 8 MB
	chatFileMaxVideo    = int64(100 << 20) // 单个视频 100 MB
	chatFileMaxDoc      = int64(16 << 20)  // 单个文档 16 MB
	chatFileMaxTotal    = int64(160 << 20) // 一条消息合计 160 MB
	chatFileMaxVision   = 4                // 一条消息最多读 4 张图
	chatFileVisionMax   = int64(5 << 20)   // 超过 5 MB 的图不送视觉模型
	chatFileVisionRunes = 500              // 图片描述最多带入 500 字
	chatFileDocRunes    = 1500             // 每篇文档摘录最多带入 1500 字

	// 与 kernel.chatInWindow 的 8000 字上限保持一致：清单和摘录都算在内。
	chatFileMessageRuneLimit = 8000

	chatFilePickTTL      = 2 * time.Hour
	chatFilePickMaxItems = 300
	chatFileVisionLimit  = 90 * time.Second // 一轮所有图片共用的视觉预算
	chatFileChatTimeout  = 70 * time.Second

	chatDocReadBytes    = 1 << 20 // 文本类只读开头 1 MB 供摘录
	chatDocExtractRunes = 4000    // 单篇文档最多抽出 4000 字
	chatZipXMLReadBytes = 2 << 20 // 单个 Office XML 最多读 2 MB

	chatKindImage    = "image"
	chatKindVideo    = "video"
	chatKindDocument = "document"

	chatAttachVision = "vision" // 图片已由视觉模型读取
	chatAttachText   = "text"   // 文档已提取正文
	chatAttachStored = "stored" // 只保存原文件，明示未读取内容
)

// ChatFilePolicy 是聊天附件的一份限额 / 扩展名说明，前端直接拿来展示。
type ChatFilePolicy struct {
	MaxFiles           int      `json:"maxFiles"`
	MaxImageBytes      int64    `json:"maxImageBytes"`
	MaxVideoBytes      int64    `json:"maxVideoBytes"`
	MaxDocBytes        int64    `json:"maxDocBytes"`
	MaxTotalBytes      int64    `json:"maxTotalBytes"`
	MaxVisionImages    int      `json:"maxVisionImages"`
	VisionMaxBytes     int64    `json:"visionMaxBytes"`
	ImageExtensions    []string `json:"imageExtensions"`
	VideoExtensions    []string `json:"videoExtensions"`
	DocumentExtensions []string `json:"documentExtensions"`
}

// ChatFileDraft 是已经选中、还在输入区托盘里等待发送的文件。
// Ref 是短期不透明句柄：渲染层拿不到也回传不了本机路径。
type ChatFileDraft struct {
	Ref            string `json:"ref"`
	Name           string `json:"name"`
	Kind           string `json:"kind"` // image | video | document
	Ext            string `json:"ext"`
	Size           int64  `json:"size"`
	PreviewDataURL string `json:"previewDataUrl,omitempty"`
	Note           string `json:"note,omitempty"`
}

// ChatFileReject 是被选择器拒掉的文件及人话原因（不打断其余文件的加入）。
type ChatFileReject struct {
	Name   string `json:"name"`
	Reason string `json:"reason"`
}

type ChatFilePickResult struct {
	Files    []ChatFileDraft  `json:"files"`
	Rejected []ChatFileReject `json:"rejected"`
}

// ChatFileItem 是随消息回显、也随消息写进 chat.jsonl 清单的附件信息。
type ChatFileItem struct {
	Name      string `json:"name"`
	Kind      string `json:"kind"`
	Size      int64  `json:"size"`
	Status    string `json:"status,omitempty"` // vision | text | stored
	Note      string `json:"note,omitempty"`   // 为什么没读到 / 读到的限制
	Truncated bool   `json:"truncated,omitempty"`
}

// ChatFileReply 是 SendChatWithFiles 的结果：ChatReply 的全部字段 + 附件回显
// + 本轮需要明确告知用户的降级 / 截断提示。
type ChatFileReply struct {
	Text        string         `json:"text"`
	Mode        string         `json:"mode"`
	MessageID   string         `json:"messageId,omitempty"`
	Segments    []string       `json:"segments,omitempty"`
	Attachments []ChatFileItem `json:"attachments,omitempty"`
	Warnings    []string       `json:"warnings,omitempty"`
}

var (
	chatImageExts     = chatExtSet("png jpg jpeg webp gif bmp")
	chatVideoExts     = chatExtSet("mp4 webm mov m4v mkv avi")
	chatTextDocExts   = chatExtSet("txt md markdown csv tsv json jsonl log xml yaml yml ini toml html htm css js ts tsx jsx py go java c cpp h hpp cs rs sh bat ps1 sql srt vtt")
	chatZipDocExts    = chatExtSet("docx pptx")
	chatOpaqueDocExts = chatExtSet("pdf doc xls xlsx ppt rtf")
	chatDocumentExts  = func() map[string]bool {
		out := map[string]bool{}
		for k := range chatTextDocExts {
			out[k] = true
		}
		for k := range chatZipDocExts {
			out[k] = true
		}
		for k := range chatOpaqueDocExts {
			out[k] = true
		}
		return out
	}()
	chatAllExts = func() map[string]bool {
		out := map[string]bool{}
		for _, set := range []map[string]bool{chatImageExts, chatVideoExts, chatDocumentExts} {
			for k := range set {
				out[k] = true
			}
		}
		return out
	}()
)

func chatExtSet(list string) map[string]bool {
	out := map[string]bool{}
	for _, e := range strings.Fields(list) {
		out[strings.ToLower(e)] = true
	}
	return out
}

func chatExtList(set map[string]bool) []string {
	out := make([]string, 0, len(set))
	for e := range set {
		out = append(out, e)
	}
	sort.Strings(out)
	return out
}

func chatExtPattern(set map[string]bool) string {
	exts := chatExtList(set)
	parts := make([]string, 0, len(exts))
	for _, e := range exts {
		parts = append(parts, "*."+e)
	}
	return strings.Join(parts, ";")
}

func chatFileKind(ext string) string {
	switch {
	case chatImageExts[ext]:
		return chatKindImage
	case chatVideoExts[ext]:
		return chatKindVideo
	case chatDocumentExts[ext]:
		return chatKindDocument
	}
	return ""
}

func chatKindLabel(kind string) string {
	switch kind {
	case chatKindImage:
		return "图片"
	case chatKindVideo:
		return "视频"
	case chatKindDocument:
		return "文档"
	}
	return "文件"
}

func chatFileLimitForKind(kind string) int64 {
	switch kind {
	case chatKindImage:
		return chatFileMaxImage
	case chatKindVideo:
		return chatFileMaxVideo
	default:
		return chatFileMaxDoc
	}
}

// chatSizeText 是清单和错误提示里统一用的人话体积。
func chatSizeText(n int64) string {
	switch {
	case n >= 1<<20:
		return fmt.Sprintf("%.1f MB", float64(n)/(1<<20))
	case n >= 1<<10:
		return fmt.Sprintf("%.0f KB", float64(n)/(1<<10))
	default:
		return fmt.Sprintf("%d B", n)
	}
}

// ChatFilePolicy 返回当前的限额与扩展名清单（唯一真值来源）。
func (s *AppService) ChatFilePolicy() ChatFilePolicy {
	return ChatFilePolicy{
		MaxFiles:           chatFileMaxCount,
		MaxImageBytes:      chatFileMaxImage,
		MaxVideoBytes:      chatFileMaxVideo,
		MaxDocBytes:        chatFileMaxDoc,
		MaxTotalBytes:      chatFileMaxTotal,
		MaxVisionImages:    chatFileMaxVision,
		VisionMaxBytes:     chatFileVisionMax,
		ImageExtensions:    chatExtList(chatImageExts),
		VideoExtensions:    chatExtList(chatVideoExts),
		DocumentExtensions: chatExtList(chatDocumentExts),
	}
}

// ---------------------------------------------------------------------------
// 选中文件的短期句柄表
// ---------------------------------------------------------------------------

type chatPickedFile struct {
	path string
	name string
	kind string
	ext  string
	size int64
	at   time.Time
}

var chatPickStore = struct {
	mu    sync.Mutex
	items map[string]chatPickedFile
}{items: map[string]chatPickedFile{}}

func chatRandomHex(n int) string {
	b := make([]byte, n)
	if _, err := rand.Read(b); err != nil {
		return fmt.Sprintf("%d", time.Now().UnixNano())
	}
	return hex.EncodeToString(b)
}

func newChatFileRef() string {
	return chatRandomHex(12)
}

// pruneChatPicksLocked 清掉过期的句柄，并在总量过多时丢掉最老的。
func pruneChatPicksLocked(now time.Time) {
	for ref, p := range chatPickStore.items {
		if now.Sub(p.at) > chatFilePickTTL {
			delete(chatPickStore.items, ref)
		}
	}
	if len(chatPickStore.items) <= chatFilePickMaxItems {
		return
	}
	type pair struct {
		ref string
		at  time.Time
	}
	rows := make([]pair, 0, len(chatPickStore.items))
	for ref, p := range chatPickStore.items {
		rows = append(rows, pair{ref, p.at})
	}
	sort.Slice(rows, func(i, j int) bool { return rows[i].at.Before(rows[j].at) })
	for _, r := range rows[:len(rows)-chatFilePickMaxItems] {
		delete(chatPickStore.items, r.ref)
	}
}

// chatFilePickPaths 是包级变量：测试替换它来模拟本机文件选择器，不弹真窗口。
var chatFilePickPaths = defaultChatFilePickPaths

// defaultChatFilePickPaths 走 Wails 的原生多选文件对话框（和文件夹页同一类
// 本机选择器）；Wails 还没起来时返回人话错误，不静默。
func defaultChatFilePickPaths() ([]string, error) {
	app := application.Get()
	if app == nil {
		return nil, errors.New("窗口还没准备好，暂时打不开文件选择器")
	}
	dialog := app.Dialog.OpenFile()
	dialog.AddFilter("全部支持的文件", chatExtPattern(chatAllExts))
	dialog.AddFilter(fmt.Sprintf("图片（≤%s）", chatSizeText(chatFileMaxImage)), chatExtPattern(chatImageExts))
	dialog.AddFilter(fmt.Sprintf("视频（≤%s）", chatSizeText(chatFileMaxVideo)), chatExtPattern(chatVideoExts))
	dialog.AddFilter(fmt.Sprintf("文档（≤%s）", chatSizeText(chatFileMaxDoc)), chatExtPattern(chatDocumentExts))
	dialog.SetTitle(fmt.Sprintf("选择要发送的文件（可多选，最多 %d 个）", chatFileMaxCount))
	return dialog.PromptForMultipleSelection()
}

// chatSafeDisplayName 保留原名给界面和清单用，只清掉控制字符 / 尖括号（避免
// 破坏清单注释）并限制长度。
func chatSafeDisplayName(name string) string {
	name = strings.TrimSpace(filepath.Base(name))
	name = strings.Map(func(r rune) rune {
		switch {
		case r == '\n' || r == '\r' || r == '\t':
			return ' '
		case r < 0x20 || r == 0x7f:
			return -1
		case r == '<' || r == '>':
			return '_'
		}
		return r
	}, name)
	name = strings.TrimSpace(name)
	rs := []rune(name)
	if len(rs) > 120 {
		rs = rs[:120]
		name = strings.TrimSpace(string(rs))
	}
	if name == "" || name == "." || name == ".." {
		return "未命名文件"
	}
	return name
}

// chatStoredName 是落盘时的文件名：序号前缀保证同轮重名不覆盖；只留安全字符。
func chatStoredName(index int, name, ext string) string {
	base := strings.TrimSuffix(name, filepath.Ext(name))
	base = strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) || r == '-' || r == '_' || r == ' ' || r == '.' {
			return r
		}
		return '_'
	}, base)
	base = strings.Trim(base, " .")
	if rs := []rune(base); len(rs) > 60 {
		base = strings.TrimSpace(string(rs[:60]))
	}
	if base == "" {
		base = "file"
	}
	return fmt.Sprintf("%02d-%s.%s", index+1, base, ext)
}

// PickChatFiles 打开本机文件选择器（可多选）。校验通过的文件以草稿+句柄返回，
// 被拒的文件连同原因放在 Rejected 里，一次选择不会因为其中一个不合规而整批作废。
func (s *AppService) PickChatFiles() (ChatFilePickResult, error) {
	result := ChatFilePickResult{Files: []ChatFileDraft{}, Rejected: []ChatFileReject{}}
	if s == nil || s.store == nil || strings.TrimSpace(s.slug) == "" {
		return result, errors.New("没有当前智能体")
	}
	paths, err := chatFilePickPaths()
	if err != nil {
		return result, err
	}
	now := time.Now()
	chatPickStore.mu.Lock()
	pruneChatPicksLocked(now)
	chatPickStore.mu.Unlock()

	var total int64
	seen := map[string]bool{}
	reject := func(name, reason string) {
		result.Rejected = append(result.Rejected, ChatFileReject{Name: name, Reason: reason})
	}
	for _, raw := range paths {
		raw = strings.TrimSpace(raw)
		if raw == "" {
			continue
		}
		path := raw
		if abs, aerr := filepath.Abs(raw); aerr == nil {
			path = abs
		}
		key := strings.ToLower(path)
		if seen[key] {
			continue
		}
		seen[key] = true
		name := chatSafeDisplayName(filepath.Base(path))
		info, serr := os.Stat(path)
		if serr != nil {
			reject(name, "读不到这个文件（可能已被移动或删除）")
			continue
		}
		if info.IsDir() {
			reject(name, "这是文件夹；这里只能选择文件")
			continue
		}
		ext := strings.ToLower(strings.TrimPrefix(filepath.Ext(name), "."))
		kind := chatFileKind(ext)
		if kind == "" {
			if ext == "" {
				reject(name, "不支持的文件类型（没有扩展名）；可发送图片、视频、文本 / Office / PDF 文档")
			} else {
				reject(name, fmt.Sprintf("不支持的文件类型（.%s）；可发送图片、视频、文本 / Office / PDF 文档", ext))
			}
			continue
		}
		limit := chatFileLimitForKind(kind)
		if info.Size() > limit {
			reject(name, fmt.Sprintf("%s「%s」超过单个文件上限 %s（实际 %s）", chatKindLabel(kind), name, chatSizeText(limit), chatSizeText(info.Size())))
			continue
		}
		if len(result.Files) >= chatFileMaxCount {
			reject(name, fmt.Sprintf("一条消息最多 %d 个文件，这个没有加入", chatFileMaxCount))
			continue
		}
		if total+info.Size() > chatFileMaxTotal {
			reject(name, fmt.Sprintf("这些附件合计会超过 %s 上限，这个没有加入", chatSizeText(chatFileMaxTotal)))
			continue
		}
		draft := ChatFileDraft{
			Ref:  newChatFileRef(),
			Name: name,
			Kind: kind,
			Ext:  ext,
			Size: info.Size(),
		}
		switch kind {
		case chatKindVideo:
			draft.Note = "视频只保存原文件，模型看不到画面，只收到文件名和大小。"
		case chatKindDocument:
			if chatOpaqueDocExts[ext] {
				draft.Note = "当前版本不提取该类型文档的正文，模型只收到文件名和大小。"
			}
		case chatKindImage:
			preview, perr := chatImagePreviewDataURL(path, ext)
			if perr != nil {
				draft.Note = "未能生成预览：" + perr.Error()
			} else {
				draft.PreviewDataURL = preview
			}
		}
		chatPickStore.mu.Lock()
		chatPickStore.items[draft.Ref] = chatPickedFile{path: path, name: name, kind: kind, ext: ext, size: info.Size(), at: now}
		chatPickStore.mu.Unlock()
		result.Files = append(result.Files, draft)
		total += info.Size()
	}
	return result, nil
}

func chatCleanRefs(refs []string) []string {
	out := make([]string, 0, len(refs))
	seen := map[string]bool{}
	for _, r := range refs {
		r = strings.TrimSpace(r)
		if r == "" || seen[r] {
			continue
		}
		seen[r] = true
		out = append(out, r)
	}
	return out
}

func peekChatPicks(refs []string) ([]chatPickedFile, error) {
	chatPickStore.mu.Lock()
	defer chatPickStore.mu.Unlock()
	pruneChatPicksLocked(time.Now())
	out := make([]chatPickedFile, 0, len(refs))
	for _, ref := range refs {
		p, ok := chatPickStore.items[ref]
		if !ok {
			return nil, errors.New("附件选择已过期，请重新点「文件」选择")
		}
		out = append(out, p)
	}
	return out, nil
}

func consumeChatPicks(refs []string) {
	chatPickStore.mu.Lock()
	defer chatPickStore.mu.Unlock()
	for _, ref := range refs {
		delete(chatPickStore.items, ref)
	}
}

// ---------------------------------------------------------------------------
// 落盘
// ---------------------------------------------------------------------------

func (s *AppService) chatAttachmentRoot() string {
	return filepath.Join(s.store.AgentDir(s.slug), "entity", "state", "chat_attachments")
}

// copyChatPickedToStore 把选中的文件复制进本轮专属目录，返回相对智能体目录
// 的路径。失败会清掉本轮目录，不留下半截附件。
func (s *AppService) copyChatPickedToStore(picked []chatPickedFile, now time.Time) (relDir, absDir string, err error) {
	turn := now.Format("20060102-150405") + "-" + chatRandomHex(6)
	absDir = filepath.Join(s.chatAttachmentRoot(), turn)
	relDir = "entity/state/chat_attachments/" + turn
	if mkErr := os.MkdirAll(absDir, 0o755); mkErr != nil {
		return "", "", fmt.Errorf("创建附件目录失败：%w", mkErr)
	}
	for i, p := range picked {
		dst := filepath.Join(absDir, chatStoredName(i, p.name, p.ext))
		if cpErr := chatCopyFileBounded(p.path, dst, chatFileLimitForKind(p.kind)); cpErr != nil {
			_ = os.RemoveAll(absDir)
			return "", "", fmt.Errorf("保存附件「%s」失败：%w", p.name, cpErr)
		}
	}
	return relDir, absDir, nil
}

func chatCopyFileBounded(src, dst string, limit int64) error {
	in, err := os.Open(src)
	if err != nil {
		return err
	}
	defer in.Close()
	info, err := in.Stat()
	if err != nil {
		return err
	}
	if info.IsDir() {
		return errors.New("不是文件")
	}
	if info.Size() > limit {
		return fmt.Errorf("超过单个文件上限 %s", chatSizeText(limit))
	}
	out, err := os.OpenFile(dst, os.O_CREATE|os.O_EXCL|os.O_WRONLY, 0o644)
	if err != nil {
		return err
	}
	n, copyErr := io.Copy(out, io.LimitReader(in, limit+1))
	closeErr := out.Close()
	if copyErr != nil {
		_ = os.Remove(dst)
		return copyErr
	}
	if closeErr != nil {
		_ = os.Remove(dst)
		return closeErr
	}
	if n > limit {
		_ = os.Remove(dst)
		return fmt.Errorf("超过单个文件上限 %s", chatSizeText(limit))
	}
	return nil
}

// chatConfigSnapshot 只读 kernel 配置（配置由 kernel 的 mu 保护）。
func (s *AppService) chatConfigSnapshot() KernelConfig {
	if s.kernel == nil {
		return KernelConfig{}
	}
	s.kernel.mu.Lock()
	defer s.kernel.mu.Unlock()
	return s.kernel.config
}

// ---------------------------------------------------------------------------
// 文档正文提取
// ---------------------------------------------------------------------------

type chatDocExtract struct {
	Text      string
	Stored    bool // true = 没读到正文（或本来就读不了）
	Note      string
	Truncated bool // 读到的是开头部分
}

func chatSanitizeText(s string) string {
	s = strings.ReplaceAll(s, "\r\n", "\n")
	s = strings.ReplaceAll(s, "\r", "\n")
	var b strings.Builder
	for _, r := range s {
		switch {
		case r == '\n' || r == '\t':
			b.WriteRune(r)
		case r == '\uFEFF':
			continue
		case r < 0x20 || r == 0x7f:
			continue
		default:
			b.WriteRune(r)
		}
	}
	out := b.String()
	for strings.Contains(out, "\n\n\n") {
		out = strings.ReplaceAll(out, "\n\n\n", "\n\n")
	}
	return strings.TrimSpace(out)
}

func chatDecodeUTF16(raw []byte, littleEndian bool) string {
	u := make([]uint16, 0, len(raw)/2)
	for i := 0; i+1 < len(raw); i += 2 {
		if littleEndian {
			u = append(u, uint16(raw[i])|uint16(raw[i+1])<<8)
		} else {
			u = append(u, uint16(raw[i])<<8|uint16(raw[i+1]))
		}
	}
	return string(utf16.Decode(u))
}

// chatReadTextDoc 读纯文本类文档开头一段，只接受可判定为 UTF-8 / 带 BOM 的
// UTF-16；其他编码明确降级为「仅保存」，不猜正文。
func chatReadTextDoc(abs string) chatDocExtract {
	f, err := os.Open(abs)
	if err != nil {
		return chatDocExtract{Stored: true, Note: "读取文档失败，未提取正文（原文件已保存）。"}
	}
	defer f.Close()
	raw, err := io.ReadAll(io.LimitReader(f, chatDocReadBytes+1))
	if err != nil {
		return chatDocExtract{Stored: true, Note: "读取文档失败，未提取正文（原文件已保存）。"}
	}
	truncated := len(raw) > chatDocReadBytes
	if truncated {
		raw = raw[:chatDocReadBytes]
	}
	raw = bytes.TrimPrefix(raw, []byte{0xEF, 0xBB, 0xBF})
	var text string
	switch {
	case len(raw) >= 2 && raw[0] == 0xFF && raw[1] == 0xFE:
		text = chatDecodeUTF16(raw[2:], true)
	case len(raw) >= 2 && raw[0] == 0xFE && raw[1] == 0xFF:
		text = chatDecodeUTF16(raw[2:], false)
	default:
		// 截断可能切在 UTF-8 多字节字符中间：先尝试退掉末尾 1–3 个字节。
		raw = chatTrimUTF8Tail(raw)
		if !utf8.Valid(raw) {
			return chatDocExtract{Stored: true, Note: "不是 UTF-8 文本，未提取正文（原文件已保存）。"}
		}
		text = string(raw)
	}
	text = chatSanitizeText(text)
	if text == "" {
		return chatDocExtract{Stored: true, Note: "文档是空的，没有可读取的文字（原文件已保存）。"}
	}
	if truncated {
		if clipped, cut := chatClipRunes(text, chatDocExtractRunes); cut {
			text = clipped
		}
		return chatDocExtract{Text: text, Truncated: true}
	}
	return chatDocExtract{Text: text}
}

func chatTrimUTF8Tail(raw []byte) []byte {
	for k := 0; k <= 3 && len(raw)-k > 0; k++ {
		if utf8.Valid(raw[:len(raw)-k]) {
			return raw[:len(raw)-k]
		}
	}
	return raw
}

// chatXMLText 从 Office 的 WordprocessingML / DrawingML 里抽正文：只收 <t> 内
// 的字符，<p>/<br>/<tr> 换行、<tab> 制表。最多取 maxRunes 字。
func chatXMLText(raw []byte, maxRunes int) (string, bool) {
	dec := xml.NewDecoder(bytes.NewReader(raw))
	dec.Strict = false
	var b strings.Builder
	inText := 0
	runes := 0
	truncated := false
	push := func(s string) {
		if truncated {
			return
		}
		for _, r := range s {
			if runes >= maxRunes {
				truncated = true
				return
			}
			b.WriteRune(r)
			runes++
		}
	}
	for {
		tok, err := dec.Token()
		if err == io.EOF {
			break
		}
		if err != nil {
			break
		}
		switch t := tok.(type) {
		case xml.StartElement:
			switch t.Name.Local {
			case "t":
				inText++
			case "p", "br", "tr":
				push("\n")
			case "tab":
				push("\t")
			}
		case xml.EndElement:
			if t.Name.Local == "t" && inText > 0 {
				inText--
			}
		case xml.CharData:
			if inText > 0 {
				push(string(t))
			}
		}
	}
	return b.String(), truncated
}

func chatZipReadEntry(f *zip.File, maxBytes int64) ([]byte, error) {
	if f.UncompressedSize64 > uint64(maxBytes) {
		return nil, fmt.Errorf("内部条目过大")
	}
	rc, err := f.Open()
	if err != nil {
		return nil, err
	}
	defer rc.Close()
	return io.ReadAll(io.LimitReader(rc, maxBytes+1))
}

func chatReadDocx(abs string) chatDocExtract {
	zr, err := zip.OpenReader(abs)
	if err != nil {
		return chatDocExtract{Stored: true, Note: "这个 DOCX 打不开，未提取正文（原文件已保存）。"}
	}
	defer zr.Close()
	for _, f := range zr.File {
		if f.Name != "word/document.xml" {
			continue
		}
		raw, rerr := chatZipReadEntry(f, chatZipXMLReadBytes)
		if rerr != nil {
			return chatDocExtract{Stored: true, Note: "DOCX 正文读取失败（原文件已保存）。"}
		}
		text, truncated := chatXMLText(raw, chatDocExtractRunes)
		text = chatSanitizeText(text)
		if text == "" {
			return chatDocExtract{Stored: true, Note: "DOCX 里没有可读取的文字（原文件已保存）。"}
		}
		return chatDocExtract{Text: text, Truncated: truncated}
	}
	return chatDocExtract{Stored: true, Note: "DOCX 里没有找到正文（原文件已保存）。"}
}

func chatSlideNo(name string) int {
	base := strings.TrimSuffix(filepath.Base(name), ".xml")
	n := 0
	for _, r := range base {
		if r < '0' || r > '9' {
			n = 0
			continue
		}
		n = n*10 + int(r-'0')
	}
	return n
}

func chatReadPptx(abs string) chatDocExtract {
	zr, err := zip.OpenReader(abs)
	if err != nil {
		return chatDocExtract{Stored: true, Note: "这个 PPTX 打不开，未提取正文（原文件已保存）。"}
	}
	defer zr.Close()
	var slides []*zip.File
	for _, f := range zr.File {
		if strings.HasPrefix(f.Name, "ppt/slides/slide") && strings.HasSuffix(f.Name, ".xml") {
			slides = append(slides, f)
		}
	}
	sort.SliceStable(slides, func(i, j int) bool { return chatSlideNo(slides[i].Name) < chatSlideNo(slides[j].Name) })
	if len(slides) == 0 {
		return chatDocExtract{Stored: true, Note: "PPTX 里没有找到幻灯片正文（原文件已保存）。"}
	}
	var b strings.Builder
	used := 0
	truncated := false
	for i, f := range slides {
		if used >= chatDocExtractRunes {
			truncated = true
			break
		}
		raw, rerr := chatZipReadEntry(f, chatZipXMLReadBytes)
		if rerr != nil {
			continue
		}
		text, cut := chatXMLText(raw, chatDocExtractRunes-used)
		text = chatSanitizeText(text)
		if text == "" {
			continue
		}
		if b.Len() > 0 {
			b.WriteString("\n\n")
		}
		fmt.Fprintf(&b, "[第 %d 页]\n%s", i+1, text)
		used += runeLen(text)
		if cut {
			truncated = true
		}
	}
	out := chatSanitizeText(b.String())
	if out == "" {
		return chatDocExtract{Stored: true, Note: "PPTX 里没有可读取的文字（原文件已保存）。"}
	}
	return chatDocExtract{Text: out, Truncated: truncated}
}

func chatExtractDocument(abs, ext string) chatDocExtract {
	switch {
	case chatTextDocExts[ext]:
		return chatReadTextDoc(abs)
	case ext == "docx":
		return chatReadDocx(abs)
	case ext == "pptx":
		return chatReadPptx(abs)
	default:
		return chatDocExtract{Stored: true, Note: "当前版本不提取该类型文档的正文，模型只收到文件名和大小。"}
	}
}

// ---------------------------------------------------------------------------
// 图片缩略图（预览）
// ---------------------------------------------------------------------------

const chatPreviewMaxSide = 360

// chatImagePreviewDataURL 为图片生成小 JPEG 缩略图（data URL）；不把原始大图
// 整个塞进渲染层。webp / bmp 等标准库解不了的格式，小图直接回原图 data URL。
func chatImagePreviewDataURL(path, ext string) (string, error) {
	f, err := os.Open(path)
	if err != nil {
		return "", errors.New("读不到图片")
	}
	defer f.Close()
	cfg, _, derr := image.DecodeConfig(f)
	if derr != nil {
		if ext == "webp" || ext == "bmp" {
			if info, serr := f.Stat(); serr == nil && info.Size() <= 1536*1024 {
				raw, rerr := os.ReadFile(path)
				if rerr == nil {
					mime := "image/webp"
					if ext == "bmp" {
						mime = "image/bmp"
					}
					return "data:" + mime + ";base64," + base64.StdEncoding.EncodeToString(raw), nil
				}
			}
		}
		return "", errors.New("这种图片格式画不出缩略图")
	}
	if cfg.Width <= 0 || cfg.Height <= 0 {
		return "", errors.New("图片尺寸不对")
	}
	if int64(cfg.Width)*int64(cfg.Height) > 48_000_000 {
		return "", errors.New("图片像素太大，没有生成缩略图")
	}
	if _, err := f.Seek(0, io.SeekStart); err != nil {
		return "", errors.New("读不到图片")
	}
	img, _, derr := image.Decode(f)
	if derr != nil {
		return "", errors.New("图片解码失败")
	}
	thumb, jerr := chatThumbnailJPEG(img, chatPreviewMaxSide)
	if jerr != nil {
		return "", jerr
	}
	return "data:image/jpeg;base64," + base64.StdEncoding.EncodeToString(thumb), nil
}

func chatClampInt(v, lo, hi int) int {
	if v < lo {
		return lo
	}
	if v > hi {
		return hi
	}
	return v
}

// chatThumbnailJPEG 用双线性采样把图缩到最长边 maxSide 并编码成 JPEG（透明处
// 合成到白底）。只依赖标准库，不引入新模块。
func chatThumbnailJPEG(img image.Image, maxSide int) ([]byte, error) {
	bounds := img.Bounds()
	sw, sh := bounds.Dx(), bounds.Dy()
	if sw <= 0 || sh <= 0 {
		return nil, errors.New("图片是空的")
	}
	dw, dh := sw, sh
	if sw > maxSide || sh > maxSide {
		if sw >= sh {
			dw = maxSide
			dh = int(math.Round(float64(sh) * float64(maxSide) / float64(sw)))
		} else {
			dh = maxSide
			dw = int(math.Round(float64(sw) * float64(maxSide) / float64(sh)))
		}
	}
	if dw < 1 {
		dw = 1
	}
	if dh < 1 {
		dh = 1
	}
	dst := image.NewRGBA(image.Rect(0, 0, dw, dh))
	for y := 0; y < dh; y++ {
		fy := (float64(y)+0.5)*float64(sh)/float64(dh) - 0.5
		y0 := int(math.Floor(fy))
		ty := fy - float64(y0)
		y1 := chatClampInt(y0+1, 0, sh-1)
		y0 = chatClampInt(y0, 0, sh-1)
		for x := 0; x < dw; x++ {
			fx := (float64(x)+0.5)*float64(sw)/float64(dw) - 0.5
			x0 := int(math.Floor(fx))
			tx := fx - float64(x0)
			x1 := chatClampInt(x0+1, 0, sw-1)
			x0 = chatClampInt(x0, 0, sw-1)
			r00, g00, b00, a00 := img.At(bounds.Min.X+x0, bounds.Min.Y+y0).RGBA()
			r10, g10, b10, a10 := img.At(bounds.Min.X+x1, bounds.Min.Y+y0).RGBA()
			r01, g01, b01, a01 := img.At(bounds.Min.X+x0, bounds.Min.Y+y1).RGBA()
			r11, g11, b11, a11 := img.At(bounds.Min.X+x1, bounds.Min.Y+y1).RGBA()
			w00 := (1 - tx) * (1 - ty)
			w10 := tx * (1 - ty)
			w01 := (1 - tx) * ty
			w11 := tx * ty
			// At().RGBA() 返回预乘 alpha 的 16 位分量；这里再合成到白底。
			r := float64(r00)*w00 + float64(r10)*w10 + float64(r01)*w01 + float64(r11)*w11
			g := float64(g00)*w00 + float64(g10)*w10 + float64(g01)*w01 + float64(g11)*w11
			bl := float64(b00)*w00 + float64(b10)*w10 + float64(b01)*w01 + float64(b11)*w11
			a := float64(a00)*w00 + float64(a10)*w10 + float64(a01)*w01 + float64(a11)*w11
			an := a / 65535.0
			rr := uint8(math.Max(0, math.Min(255, r/257.0+255*(1-an))))
			gg := uint8(math.Max(0, math.Min(255, g/257.0+255*(1-an))))
			bb := uint8(math.Max(0, math.Min(255, bl/257.0+255*(1-an))))
			dst.SetRGBA(x, y, color.RGBA{R: rr, G: gg, B: bb, A: 255})
		}
	}
	var buf bytes.Buffer
	if err := jpeg.Encode(&buf, dst, &jpeg.Options{Quality: 80}); err != nil {
		return nil, errors.New("缩略图编码失败")
	}
	return buf.Bytes(), nil
}

// ---------------------------------------------------------------------------
// 图片视觉读取
// ---------------------------------------------------------------------------

const chatImageSystemPrompt = "你是看图助手。请客观描述用户发来的图片，供一个只能读文字的对话伙伴理解。要求：1) 先用一两句话概括画面主体；2) 若图中有文字，尽量原样摘录；3) 只描述看得见的内容，不要猜测；4) 用中文，260 字以内，不要 Markdown 标题或代码块。"

func chatVisionModel(cfg KernelConfig) string {
	if m := strings.TrimSpace(cfg.VisionModel); m != "" {
		return m
	}
	return strings.TrimSpace(cfg.Model)
}

func chatVisionFailureNote(err error) string {
	var me *modelError
	if errors.As(err, &me) {
		switch {
		case me.Code == genCodeTimeout || errors.Is(err, context.DeadlineExceeded):
			return "视觉模型超时，图片没有读取内容（原图已保存）。"
		case me.Code == genCodeNetwork:
			return "视觉模型网络失败，图片没有读取内容（原图已保存）。"
		case me.Status == 401 || me.Status == 403 || me.Code == genCodeInvalidKey:
			return "模型鉴权失败，图片没有读取内容（原图已保存）。"
		case me.Status == 400 && looksLikeVisionUnsupported(me.Snippet):
			return "当前模型不支持看图，图片没有读取内容（原图已保存）。"
		case me.Status == 400 || me.Status == 404:
			return fmt.Sprintf("视觉模型拒绝了看图请求（HTTP %d），图片没有读取内容（原图已保存）。", me.Status)
		}
		return "视觉模型调用失败，图片没有读取内容（原图已保存）。"
	}
	if errors.Is(err, context.DeadlineExceeded) || errors.Is(err, context.Canceled) {
		return "视觉模型超时，图片没有读取内容（原图已保存）。"
	}
	return "视觉模型调用失败，图片没有读取内容（原图已保存）。"
}

// chatDescribeImage 走既有的多模态 HTTP 管道，返回描述或明确降级原因。
func chatDescribeImage(ctx context.Context, cfg KernelConfig, abs, name string) (string, string) {
	if strings.TrimSpace(cfg.APIKey) == "" {
		return "", "还没有配置模型，图片没有读取内容（原图已保存）。"
	}
	model := chatVisionModel(cfg)
	if model == "" {
		return "", "没有可用的模型，图片没有读取内容（原图已保存）。"
	}
	raw, err := os.ReadFile(abs)
	if err != nil {
		return "", "读取图片失败，图片没有读取内容（原图已保存）。"
	}
	callCtx, cancel := context.WithTimeout(ctx, 45*time.Second)
	defer cancel()
	desc, err := callChatCompletionVision(callCtx, cfg, model, chatImageSystemPrompt,
		fmt.Sprintf("请描述用户随消息发送的图片（文件名：%s）。", name), [][]byte{raw})
	if err != nil {
		return "", chatVisionFailureNote(err)
	}
	desc = chatSanitizeText(desc)
	if desc == "" {
		return "", "视觉模型没有返回图片描述（原图已保存）。"
	}
	return desc, ""
}

// ---------------------------------------------------------------------------
// 清单组装
// ---------------------------------------------------------------------------

type chatPreparedAttachment struct {
	Name         string
	Kind         string
	Size         int64
	SavedRel     string
	Status       string
	Note         string
	Content      string // 已提取的正文 / 图片描述（未截断）
	ContentLabel string
	ContentCap   int
	Truncated    bool // 提取阶段就已经截断（读开头部分）
}

func chatClipRunes(s string, n int) (string, bool) {
	if n <= 0 {
		return "", s != ""
	}
	rs := []rune(s)
	if len(rs) <= n {
		return s, false
	}
	if n == 1 {
		return "…", true
	}
	return string(rs[:n-1]) + "…", true
}

func chatStatusLabel(status string) string {
	switch status {
	case chatAttachVision:
		return "已读图"
	case chatAttachText:
		return "已读正文"
	case chatAttachStored:
		return "仅保存（未读取内容）"
	}
	return "已保存"
}

func chatAttachmentTitle(index int, p chatPreparedAttachment) string {
	return fmt.Sprintf("[附件 %d] %s「%s」 %s｜%s｜已保存：%s",
		index+1, chatKindLabel(p.Kind), p.Name, chatSizeText(p.Size), chatStatusLabel(p.Status), p.SavedRel)
}

// chatAttachmentWarnings 把「没读到 / 被截断」翻译成用户能看懂的提示，前端
// 对历史消息也用同一套规则从 items 还原。
func chatAttachmentWarnings(items []ChatFileItem) []string {
	out := make([]string, 0, len(items))
	for _, it := range items {
		label := chatKindLabel(it.Kind)
		if it.Status == chatAttachStored {
			note := strings.TrimSpace(it.Note)
			if note == "" {
				note = "没有读取到内容，只保存了原文件。"
			}
			out = append(out, fmt.Sprintf("%s「%s」：%s", label, it.Name, note))
			continue
		}
		if it.Truncated {
			out = append(out, fmt.Sprintf("%s「%s」：内容较长，本轮只采用了开头部分，原文已保存。", label, it.Name))
		}
	}
	return out
}

// chatAssembleContent 把用户原文与附件清单合成一条 ≤8000 字的消息。
// 固定部分（清单 JSON、标题、小标题）优先，剩余字数按上限比例分给各篇摘录；
// 放不下时先扩预算失败就直接报「消息太长」，不偷偷丢附件。
func chatAssembleContent(userText string, list []chatPreparedAttachment) (string, []ChatFileItem, []string, error) {
	items := make([]ChatFileItem, len(list))
	for i, p := range list {
		items[i] = ChatFileItem{Name: p.Name, Kind: p.Kind, Size: p.Size, Status: p.Status, Note: p.Note}
		if p.Content != "" {
			items[i].Truncated = true // 预留最坏情况（截断标记）的长度
		}
	}
	build := func(items []ChatFileItem, excerpts []string) string {
		meta, _ := json.Marshal(struct {
			V     int            `json:"v"`
			Items []ChatFileItem `json:"items"`
		}{V: 1, Items: items})
		var b strings.Builder
		if userText != "" {
			b.WriteString(userText)
			b.WriteString("\n\n")
		}
		b.WriteString("<!--bab-attachments:")
		b.Write(meta)
		b.WriteString("-->")
		b.WriteString("\n")
		fmt.Fprintf(&b, "（本条消息附带了 %d 个本地文件；原件已保存，以下清单由客户端生成。请结合正文与附件内容回复；标注“仅保存”的附件没有读取到内容，只有文件名和大小，不要假装看过。）\n", len(list))
		for i, p := range list {
			b.WriteString(chatAttachmentTitle(i, p))
			b.WriteString("\n")
			if p.Content == "" {
				continue
			}
			b.WriteString("  ")
			b.WriteString(p.ContentLabel)
			b.WriteString("：\n")
			if excerpts[i] != "" {
				b.WriteString(excerpts[i])
				b.WriteString("\n")
			}
			if items[i].Truncated {
				b.WriteString("  （以上只采用了开头部分；原文较长，完整内容已保存。）\n")
			}
		}
		return b.String()
	}

	// 先用「所有有内容的项都可能截断」的最坏清单算固定开销。
	empty := make([]string, len(list))
	fixed := build(items, empty)
	budget := chatFileMessageRuneLimit - runeLen(fixed) - 32 // 32 字余量
	contentCount := 0
	for _, p := range list {
		if p.Content != "" {
			contentCount++
		}
	}
	if budget < contentCount*16 {
		return "", nil, nil, fmt.Errorf("消息太长：正文加附件说明会超过 %d 字上限，请缩短文字或减少附件", chatFileMessageRuneLimit)
	}

	// 每项可用的摘录上限；按比例分配剩余字数。
	caps := make([]int, len(list))
	totalCaps := 0
	for i, p := range list {
		if p.Content == "" {
			continue
		}
		n := runeLen(p.Content)
		if n > p.ContentCap {
			n = p.ContentCap
		}
		caps[i] = n
		totalCaps += n
	}
	alloc := make([]int, len(list))
	copy(alloc, caps)
	if totalCaps > budget {
		scaled := 0
		for i := range alloc {
			if alloc[i] == 0 {
				continue
			}
			n := int(int64(alloc[i]) * int64(budget) / int64(totalCaps))
			if n < 16 {
				n = 16
			}
			if n > caps[i] {
				n = caps[i]
			}
			alloc[i] = n
			scaled += n
		}
		for scaled > budget {
			idx := -1
			for i := range alloc {
				if alloc[i] > 16 && (idx < 0 || alloc[i] > alloc[idx]) {
					idx = i
				}
			}
			if idx < 0 {
				break
			}
			alloc[idx]--
			scaled--
		}
	}

	excerpts := make([]string, len(list))
	for i, p := range list {
		if p.Content == "" {
			continue
		}
		piece, cut := chatClipRunes(p.Content, alloc[i])
		excerpts[i] = piece
		items[i].Truncated = p.Truncated || cut
		if alloc[i] == 0 {
			items[i].Truncated = true
			excerpts[i] = ""
		}
	}
	// 最终清单用真实的 Truncated 标记（只可能比预留的短）。
	final := build(items, excerpts)
	if runeLen(final) > chatFileMessageRuneLimit {
		return "", nil, nil, fmt.Errorf("消息太长：正文加附件说明会超过 %d 字上限，请缩短文字或减少附件", chatFileMessageRuneLimit)
	}
	return final, items, chatAttachmentWarnings(items), nil
}

// ---------------------------------------------------------------------------
// 发送
// ---------------------------------------------------------------------------

func chatFileReplyFrom(reply ChatReply, items []ChatFileItem, warnings []string) ChatFileReply {
	return ChatFileReply{
		Text:        reply.Text,
		Mode:        reply.Mode,
		MessageID:   reply.MessageID,
		Segments:    reply.Segments,
		Attachments: items,
		Warnings:    warnings,
	}
}

// chatFilePreSendPrefix 标记「内核回合还没开始」的失败：聊天页据此把乐观
// 用户气泡收回、把附件放回托盘，用户改一改就能重试。内核已接手后的失败
// （网络 / 模型错误）不带这个前缀，按普通回合错误留在消息流里。
const chatFilePreSendPrefix = "附件未发送："

func chatFilePreSend(err error) error {
	return fmt.Errorf("%s%w", chatFilePreSendPrefix, err)
}

// SendChatWithFiles 是一轮带附件的聊天：先校验 / 落盘 / 提取内容并组装清单，
// 再复用 kernel.Chat 完成原有的信息统筹、提示词、模型调用与分段回复。
// 没有 refs 时退化为普通文本回合（不写附件清单）。
func (s *AppService) SendChatWithFiles(text string, refs []string) (ChatFileReply, error) {
	if s == nil || s.kernel == nil {
		return ChatFileReply{}, errors.New("内核还没启动")
	}
	text = strings.TrimSpace(text)
	refs = chatCleanRefs(refs)
	if len(refs) == 0 {
		if text == "" {
			return ChatFileReply{}, errors.New("消息为空")
		}
		ctx, cancel := context.WithTimeout(context.Background(), chatFileChatTimeout)
		defer cancel()
		reply, err := s.kernel.Chat(ctx, text)
		if err != nil {
			return ChatFileReply{}, err
		}
		return chatFileReplyFrom(reply, nil, nil), nil
	}
	if s.store == nil || strings.TrimSpace(s.slug) == "" {
		return ChatFileReply{}, chatFilePreSend(errors.New("没有当前智能体"))
	}
	if len(refs) > chatFileMaxCount {
		return ChatFileReply{}, chatFilePreSend(fmt.Errorf("一条消息最多 %d 个文件", chatFileMaxCount))
	}
	if runeLen(text) > chatFileMessageRuneLimit {
		return ChatFileReply{}, chatFilePreSend(errors.New("消息太长"))
	}

	picked, err := peekChatPicks(refs)
	if err != nil {
		return ChatFileReply{}, chatFilePreSend(err)
	}
	// 发送前再核一遍：文件可能已被移动 / 删除 / 改大。
	var total int64
	for i := range picked {
		p := &picked[i]
		info, serr := os.Stat(p.path)
		if serr != nil || info.IsDir() {
			return ChatFileReply{}, chatFilePreSend(fmt.Errorf("附件「%s」读不到了，请重新选择文件", p.name))
		}
		if kind := chatFileKind(p.ext); kind == "" || kind != p.kind {
			return ChatFileReply{}, chatFilePreSend(fmt.Errorf("附件「%s」的类型不受支持", p.name))
		}
		if limit := chatFileLimitForKind(p.kind); info.Size() > limit {
			return ChatFileReply{}, chatFilePreSend(fmt.Errorf("附件「%s」超过单个文件上限 %s", p.name, chatSizeText(limit)))
		}
		p.size = info.Size()
		total += info.Size()
	}
	if total > chatFileMaxTotal {
		return ChatFileReply{}, chatFilePreSend(fmt.Errorf("附件合计超过 %s 上限", chatSizeText(chatFileMaxTotal)))
	}

	now := time.Now()
	relDir, absDir, err := s.copyChatPickedToStore(picked, now)
	if err != nil {
		return ChatFileReply{}, chatFilePreSend(err)
	}
	cleanup := func() { _ = os.RemoveAll(absDir) }

	cfg := s.chatConfigSnapshot()
	visionCtx, visionCancel := context.WithTimeout(context.Background(), chatFileVisionLimit)
	defer visionCancel()

	prepared := make([]chatPreparedAttachment, 0, len(picked))
	visionUsed := 0
	visionFailure := ""
	for i, p := range picked {
		abs := filepath.Join(absDir, chatStoredName(i, p.name, p.ext))
		pa := chatPreparedAttachment{
			Name:     p.name,
			Kind:     p.kind,
			Size:     p.size,
			SavedRel: relDir + "/" + chatStoredName(i, p.name, p.ext),
		}
		switch p.kind {
		case chatKindImage:
			pa.ContentLabel = "图片内容描述（视觉模型读取）"
			pa.ContentCap = chatFileVisionRunes
			switch {
			case visionFailure != "":
				pa.Status, pa.Note = chatAttachStored, visionFailure
			case p.ext != "png" && p.ext != "jpg" && p.ext != "jpeg":
				pa.Status, pa.Note = chatAttachStored, "当前视觉通道只支持 PNG / JPEG，这张图片没有读取内容（原图已保存）。"
			case p.size > chatFileVisionMax:
				pa.Status, pa.Note = chatAttachStored, fmt.Sprintf("图片超过 %s，没有送入视觉模型（原图已保存）。", chatSizeText(chatFileVisionMax))
			case visionUsed >= chatFileMaxVision:
				pa.Status, pa.Note = chatAttachStored, fmt.Sprintf("一条消息最多读取 %d 张图片，这张没有读取内容（原图已保存）。", chatFileMaxVision)
			default:
				desc, note := chatDescribeImage(visionCtx, cfg, abs, p.name)
				visionUsed++
				if note != "" {
					visionFailure = note
					pa.Status, pa.Note = chatAttachStored, note
				} else {
					pa.Status, pa.Content = chatAttachVision, desc
				}
			}
		case chatKindVideo:
			pa.Status, pa.Note = chatAttachStored, "视频只保存原文件，模型看不到画面，只收到文件名和大小。"
		case chatKindDocument:
			ex := chatExtractDocument(abs, p.ext)
			if ex.Stored || strings.TrimSpace(ex.Text) == "" {
				note := ex.Note
				if note == "" {
					note = "没有提取到可读文字（原文件已保存）。"
				}
				pa.Status, pa.Note = chatAttachStored, note
			} else {
				pa.Status = chatAttachText
				pa.Content = ex.Text
				pa.ContentLabel = "正文摘录（原文已保存）"
				pa.ContentCap = chatFileDocRunes
				pa.Truncated = ex.Truncated
			}
		}
		prepared = append(prepared, pa)
	}

	body, items, warnings, aerr := chatAssembleContent(text, prepared)
	if aerr != nil {
		cleanup()
		return ChatFileReply{}, chatFilePreSend(aerr)
	}

	ctx, cancel := context.WithTimeout(context.Background(), chatFileChatTimeout)
	defer cancel()
	reply, err := s.kernel.Chat(ctx, body)
	if err != nil {
		// 内核失败时保留已落盘的文件：chat.jsonl 里可能已经写下了这一轮用户消息。
		return ChatFileReply{}, err
	}
	consumeChatPicks(refs)
	return chatFileReplyFrom(reply, items, warnings), nil
}
