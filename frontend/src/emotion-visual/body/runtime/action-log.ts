// #身体 · #运行时
/**
 * 职责：[身体] 日志里“形”的措辞——把一次真正开始的前景形翻译成具体、自然的中文行为短句。
 * 为什么独立成表：动作模板（tether/form-library.json）只有名称/分类/说明，没有可直接当日志的短句；
 * 这里按模板 id 建立最小措辞表，并在当前情绪神/风格神有更贴切说法时覆盖（如 joy + small_nod → 高兴地点了点头。）。
 * 边界：只描述实际发生的形；神/风格/表情/姿态/档位/上线等状态变化不在此产生事件。
 * 扩展：新动作优先用 registerActionLogPhrases 补齐；未登记时用数据里的 label/summary 生成具体兜底句。
 */

/** BodyRuntime 在形真正启动时记录的原始事实（不含任何状态推断）。 */
export interface ShapeStart {
    kind: "action" | "form";
    /** 动作模板 id（kind=action）或 legacy 形 id（kind=form）。 */
    id: string;
    /** 数据中的模板/形名称，仅用于兜底措辞，不直接当日志文案。 */
    label: string;
    category?: string;
    summary?: string;
    /** 启动瞬间的视觉情绪神（动作模板的 visualSpirit 覆盖，如 laugh_big → joy）。 */
    visualSpirit?: string | null;
    /** 启动瞬间的逻辑情绪神。 */
    emotionId?: string | null;
    /** 启动瞬间的风格/情绪神 id。 */
    styleId?: string | null;
}

export interface ShapeLogEvent {
    id: string;
    label: string;
}

export interface ActionLogPhrase {
    /** 无特定情绪语境时的自然短句（以“。”结尾，尽量不超过 24 个字符）。 */
    text: string;
    /** 当前前景情绪神/风格神对应的更贴切说法；key 为 spirit id。 */
    tones?: Readonly<Record<string, string>>;
}

/**
 * 动作模板 id → 行为短句。文案取自模板 label/summary 的实际语义（头、身、手、眼、捕线、复合动作），
 * 用具体动作代替“做出……的动作”这类抽象说法；tones 只做语气贴合，不改变动作事实。
 */
export const ACTION_LOG_PHRASES: Readonly<Record<string, ActionLogPhrase>> = {
    // ── 头部 ────────────────────────────────────────────────────────────────
    small_nod: {
        text: "轻轻点了点头。",
        tones: { joy: "高兴地点了点头。", sadness: "闷闷地点了点头。", love: "温柔地点了点头。" },
    },
    chin_raise: {
        text: "仰起下巴，自信地睨了一眼。",
        tones: { pride: "得意地扬起下巴，睨了一眼。", confident: "自信地扬起下巴，睨了一眼。" },
    },
    nod_deep: {
        text: "郑重地深深点了点头。",
        tones: { shame: "歉疚地深深点了点头。", sadness: "沉重地深深点了点头。" },
    },
    nod_double: {
        text: "热情地连连点了两下头。",
        tones: { joy: "高兴地连连点了两下头。", love: "温柔地连连点了两下头。" },
    },
    shake_head_light: {
        text: "轻轻摇了摇头。",
        tones: { sadness: "无奈地轻轻摇了摇头。", confusion: "困惑地轻轻摇了摇头。" },
    },
    shake_head_firm: {
        text: "坚决地摇了摇头。",
        tones: { anger: "生气地摇了摇头，明确拒绝。", disgust: "嫌弃地摇了摇头，一口回绝。" },
    },
    tilt_head_left: {
        text: "好奇地歪头向左看了看。",
        tones: { joy: "俏皮地歪头向左笑了笑。", confusion: "困惑地歪头向左想了想。" },
    },
    tilt_head_right: {
        text: "好奇地歪头向右看了看。",
        tones: { joy: "俏皮地歪头向右笑了笑。", confusion: "困惑地歪头向右想了想。" },
    },
    turn_head_left: {
        text: "转头向左边看去。",
        tones: { alert: "警觉地转头向左边看去。", shy: "害羞地转头看向左边。" },
    },
    turn_head_right: {
        text: "转头向右边看去。",
        tones: { alert: "警觉地转头向右边看去。" },
    },
    look_up: {
        text: "抬起头向上望去。",
        tones: {
            joy: "期待地抬起头向上望。",
            surprise: "惊讶地抬头向上看去。",
            confusion: "疑惑地抬头向上看了看。",
        },
    },
    look_down: {
        text: "低下头向下看去。",
        tones: { sadness: "失落地垂下了头。", shame: "害羞地低下头看地面。", calm: "安静地低下头。" },
    },
    head_back: {
        text: "仰起头，向后靠了靠。",
        tones: { joy: "感慨地仰头向后靠去。", calm: "舒展地仰起头向后靠。", pride: "自豪地仰起头向后靠。" },
    },
    // ── 身体 ────────────────────────────────────────────────────────────────
    stand_tall: {
        text: "挺直身子站好了。",
        tones: { confident: "自信地挺直了身子。", pride: "自豪地挺直了身子。", alert: "打起精神站直了。" },
    },
    bow: {
        text: "郑重地鞠了一躬。",
        tones: { shame: "歉疚地鞠了一躬。", love: "诚恳地鞠了一躬。" },
    },
    flinch: {
        text: "受惊似地缩了一下。",
        tones: { fear: "害怕地缩了一下，往后躲。", surprise: "被吓了一跳，猛地缩了一下。" },
    },
    stretch: {
        text: "仰起头伸了个懒腰。",
        tones: { tired: "困倦地伸了个懒腰。", calm: "舒展地伸了个懒腰。", lazy: "慵懒地伸了个懒腰。" },
    },
    bounce: {
        text: "轻快地弹跳了两下。",
        tones: { joy: "高兴地弹跳了两下。", playful: "俏皮地弹跳了两下。" },
    },
    yawn: {
        text: "困倦地打了个哈欠。",
        tones: { tired: "困得打了个大哈欠。", lazy: "懒懒地打了个哈欠。" },
    },
    doze: {
        text: "脑袋一点一点地打起了盹。",
        tones: { tired: "困得脑袋一点一点打起了盹。", lazy: "懒洋洋地打起了盹。" },
    },
    lean_forward: {
        text: "身体前倾，凑近了些。",
        tones: { joy: "兴致勃勃地凑近了些。", focused: "专注地凑近了些。", love: "亲昵地凑近了些。" },
    },
    lean_back: {
        text: "放松地向后靠了靠。",
        tones: { calm: "惬意地向后靠了靠。", defensive: "警惕地向后靠了靠。", tired: "疲惫地向后靠了靠。" },
    },
    lean_side_left: {
        text: "向左侧倾身，探头看了看。",
        tones: { joy: "好奇地向左侧倾身探头。", confusion: "困惑地向左侧歪身探头。" },
    },
    lean_side_right: {
        text: "向右侧倾身，探头看了看。",
        tones: { joy: "好奇地向右侧倾身探头。", confusion: "困惑地向右侧歪身探头。" },
    },
    sway_body: {
        text: "身子左右轻轻晃了晃。",
        tones: { joy: "开心地左右晃了晃身子。", calm: "悠闲地左右晃了晃身子。", playful: "俏皮地左右晃了晃身子。" },
    },
    twist_torso_own_left: {
        text: "侧过身，向左边回眸。",
        tones: { shy: "害羞地侧过身，向左边回眸。" },
    },
    twist_torso_own_right: {
        text: "侧过身，向右边回眸。",
        tones: { shy: "害羞地侧过身，向右边回眸。" },
    },
    breathe_deep: {
        text: "缓缓深吸了一口气。",
        tones: {
            calm: "安静地深吸了一口气。",
            anxiety: "深吸一口气，稳了稳心神。",
            anger: "深吸一口气，努力平复下来。",
        },
    },
    sigh: {
        text: "轻轻叹了口气。",
        tones: {
            sadness: "失落地叹了口气。",
            calm: "长长舒了一口气，放松下来。",
            anxiety: "不安地叹了口气。",
            tired: "疲惫地叹了口气。",
        },
    },
    hop_joy: {
        text: "开心地蹦跳了两下。",
        tones: { joy: "高兴地蹦跳了两下。", playful: "俏皮地蹦跳了两下。" },
    },
    shrug: {
        text: "无奈地耸了耸肩。",
        tones: { confusion: "困惑地耸了耸肩。", calm: "无所谓地耸了耸肩。" },
    },
    // ── 手臂 ────────────────────────────────────────────────────────────────
    raise_hands: {
        text: "举起双手，欢呼起来。",
        tones: { joy: "高兴地举起双手欢呼。", pride: "自豪地举起双手示意。" },
    },
    wave_hand_left: {
        text: "抬起左手挥了挥。",
        tones: { joy: "高兴地抬起左手挥了挥。", love: "温柔地抬起左手挥了挥。" },
    },
    wave_hand_right: {
        text: "抬起右手挥了挥。",
        tones: { joy: "高兴地抬起右手挥了挥。", love: "温柔地抬起右手挥了挥。" },
    },
    hands_to_chest: {
        text: "双手护在胸前。",
        tones: { love: "感动地把双手护在胸前。", anxiety: "不安地把双手护在胸前。", joy: "开心地把双手护在胸前。" },
    },
    hand_on_hip: {
        text: "单手叉腰，神气地抬起了下巴。",
        tones: {
            pride: "得意地单手叉腰，扬起了下巴。",
            confident: "自信地单手叉腰，抬起了下巴。",
            playful: "俏皮地单手叉腰，扬起了下巴。",
        },
    },
    arms_spread: {
        text: "张开双臂，像是在欢迎。",
        tones: { joy: "高兴地张开双臂。", love: "温柔地张开双臂，像是要拥抱。", pride: "自豪地张开双臂展示。" },
    },
    shoulders_retract: {
        text: "沉下肩、挺起胸来。",
        tones: { confident: "坚定地挺起了胸膛。", pride: "自豪地挺起了胸膛。", calm: "稳住呼吸，沉肩挺胸。" },
    },
    arms_cross: {
        text: "双臂抱在胸前。",
        tones: { anger: "不悦地双臂抱胸。", defensive: "防备地双臂抱在胸前。", disgust: "嫌弃地双臂抱在胸前。" },
    },
    fist_pump: {
        text: "握拳振臂，为自己鼓劲。",
        tones: { joy: "兴奋地握拳振臂。", pride: "得意地握拳振臂。", anger: "激动地握拳振臂。" },
    },
    open_palms: {
        text: "摊开双手，一脸无辜。",
        tones: { confusion: "困惑地摊开双手。", anxiety: "无措地摊开了双手。" },
    },
    // ── 眼睛 ────────────────────────────────────────────────────────────────
    smile_eyes: {
        text: "笑得眼睛弯成了月牙。",
        tones: { joy: "高兴得眼睛弯成了月牙。", love: "温柔地笑弯了眼。", calm: "安然地笑弯了眼。" },
    },
    blink_soft: {
        text: "慢慢眨了眨眼。",
        tones: { calm: "安稳地慢慢眨了眨眼。", love: "温柔地慢慢眨了眨眼睛。" },
    },
    blink_fast: {
        text: "快速眨了眨眼。",
        tones: { playful: "俏皮地快速眨了眨眼。", surprise: "惊讶地眨了眨眼。" },
    },
    wink_left: {
        text: "俏皮地眨了眨左眼。",
        tones: { joy: "高兴地眨了眨左眼。", playful: "调皮地眨了眨左眼。" },
    },
    wink_right: {
        text: "俏皮地眨了眨右眼。",
        tones: { joy: "高兴地眨了眨右眼。", playful: "调皮地眨了眨右眼。" },
    },
    glance_left: {
        text: "向左边瞥了一眼。",
        tones: { alert: "警觉地向左边瞥了一眼。", playful: "偷偷向左边瞟了一眼。" },
    },
    glance_right: {
        text: "向右边瞥了一眼。",
        tones: { alert: "警觉地向右边瞥了一眼。", playful: "偷偷向右边瞟了一眼。" },
    },
    glance_around: {
        text: "来回扫视了一圈。",
        tones: { alert: "警觉地来回扫视了一圈。", anxiety: "不安地来回扫视着。" },
    },
    eyes_roll_up: {
        text: "无奈地向上翻了翻眼。",
        tones: { anger: "烦躁地翻了翻眼。", confusion: "困惑地翻了翻眼。", playful: "古灵精怪地向上翻了翻眼。" },
    },
    wide_eyes: {
        text: "惊讶地睁大了眼睛。",
        tones: { surprise: "吃惊地睁大了眼睛。", fear: "惊恐地睁大了眼睛。", joy: "惊喜地睁大了眼睛。" },
    },
    narrow_eyes: {
        text: "眯起眼睛，狐疑地打量着。",
        tones: {
            anger: "不悦地眯起眼睛，盯着对方。",
            disgust: "嫌弃地眯起眼睛打量。",
            alert: "警觉地眯起眼睛审视。",
        },
    },
    gaze_follow: {
        text: "目光一路追随着。",
        tones: { alert: "警觉地追随着目标。", calm: "目光安静地追随着。", love: "目光温柔地追随着。" },
    },
    peek_up: {
        text: "低着头，悄悄抬眼看人。",
        tones: { shame: "害羞地低着头，抬眼看人。", sadness: "委屈地低着头，抬眼偷看。" },
    },
    sad_eyes: {
        text: "垂下眼帘，有些伤感。",
        tones: { sadness: "失落地垂下了眼。", shame: "羞怯地垂下了眼。", tired: "疲惫地垂下了眼。" },
    },
    // ── 捕线 ────────────────────────────────────────────────────────────────
    float_up: {
        text: "整个人轻盈地向上飘起。",
        tones: { joy: "高兴得整个人都要飘起来了。", love: "整个人轻飘飘地浮了起来。" },
    },
    float_down: {
        text: "整个人往下沉了沉。",
        tones: { sadness: "失落地垂头。", tired: "倦得整个人往下沉。" },
    },
    float_sway: {
        text: "轻轻飘着，左右晃荡。",
        tones: { joy: "开心地飘着，左右晃荡。", calm: "悠闲地飘着，左右晃荡。" },
    },
    bounce_capture: {
        text: "轻快地弹起又落下。",
        tones: { joy: "高兴地弹起又落下。", playful: "俏皮地弹起又落下。" },
    },
    push_in: {
        text: "凑近了些，认真地看着。",
        tones: { focused: "认真凑近，仔细看着。", joy: "兴致勃勃地凑近了些。", anger: "气势汹汹地凑近了些。" },
    },
    lean_away: {
        text: "往后缩了缩，避开了一点。",
        tones: {
            fear: "害怕地往后缩了缩。",
            disgust: "嫌弃地往后缩了缩。",
            shame: "害羞地往后缩了缩。",
            anxiety: "不安地往后缩了缩。",
        },
    },
    tug_left: {
        text: "被轻轻拉向了左边。",
        tones: { surprise: "被拉得往左边一歪。" },
    },
    tug_right: {
        text: "被轻轻拉向了右边。",
        tones: { surprise: "被拉得往右边一歪。" },
    },
    // ── 复合 ────────────────────────────────────────────────────────────────
    nod_and_smile: {
        text: "笑着点了点头。",
        tones: {
            joy: "高兴地笑着点了点头。",
            love: "温柔地笑着点了点头。",
            pride: "得意地笑着点了点头。",
            calm: "温和地笑着点了点头。",
        },
    },
    warm_smile: {
        text: "温柔地笑了笑。",
        tones: { joy: "开心地笑了起来。", calm: "温和地笑了笑。", shame: "腼腆地笑了笑。" },
    },
    smirk_smug: {
        text: "得意地坏笑了一下。",
        tones: { pride: "得意地挑了挑眉，坏笑起来。", playful: "促狭地坏笑了一下。" },
    },
    pout_sulk: {
        text: "撅起嘴，扭头生起了闷气。",
        tones: { anger: "生气地撅起嘴，扭头不理人。", sadness: "委屈地撅起嘴，扭头不说话了。" },
    },
    bashful_duck: {
        text: "害羞地缩了缩脖子，低下头。",
        tones: { shame: "羞答答地缩起脖子，低下了头。", joy: "不好意思地低下头，藏起了笑。" },
    },
    surprised_back: {
        text: "又惊又喜地向后仰了仰。",
        tones: { surprise: "吃惊地向后仰了仰。", joy: "惊喜地向后仰了仰。", fear: "被吓得向后仰了仰。" },
    },
    shake_head_and_shrug: {
        text: "无奈地摇了摇头，耸了耸肩。",
        tones: { confusion: "困惑地摇了摇头，耸了耸肩。", anger: "烦躁地摇了摇头，耸了耸肩。" },
    },
    shy_blush: {
        text: "脸红了，害羞地低下了头。",
        tones: { shame: "羞得满脸通红，低下了头。", joy: "被夸得脸红了，低头偷着乐。" },
    },
    laugh_big: {
        text: "仰起头开怀大笑起来。",
        tones: { joy: "高兴地仰头大笑起来。", pride: "得意地仰头大笑起来。" },
    },
    giggle_soft: {
        text: "抿着嘴，轻轻地笑出了声。",
        tones: { joy: "高兴地抿嘴轻笑起来。", playful: "俏皮地抿嘴偷笑起来。" },
    },
    ponder_thought: {
        text: "若有所思地抬眼想了想。",
        tones: { confusion: "困惑地偏头思考起来。", focused: "专注地思考了起来。", anxiety: "有些不安地琢磨起来。" },
    },
    scoff_side: {
        text: "侧过头，不屑地嗤笑了一声。",
        tones: { anger: "恼火地侧过头嗤笑了一声。", disgust: "嫌弃地侧过头嗤笑了一声。" },
    },
    nuzzle_soft: {
        text: "亲昵地蹭了蹭，软软地笑了。",
        tones: { love: "亲昵地蹭了蹭，甜甜地笑了。", joy: "开心地蹭了蹭，咯咯笑了。", shame: "不好意思地蹭了蹭，软软地笑了。" },
    },
    plead_up: {
        text: "仰起脸，眼巴巴地望着对方。",
        tones: {
            sadness: "委屈地仰起脸，眼巴巴地望着。",
            anxiety: "不安地仰起脸，眼巴巴地望着。",
            love: "撒娇似地仰起脸望着对方。",
            shame: "怯生生地仰起脸望着对方。",
        },
    },
    tilt_and_wink: {
        text: "歪着头，俏皮地单眼眨了眨。",
        tones: { playful: "歪着头，俏皮地眨了眨右眼。", joy: "高兴地歪着头，俏皮地眨了眨眼。" },
    },
    // ── 新增三档动作形（第一批）────────────────────────────────────────────
    double_take: {
        text: "愣了一下，又回头看了一眼。",
        tones: { surprise: "吃了一惊，又回头多看了一眼。", confusion: "怔了怔，回头又看了一眼。" },
    },
    restrain_response: {
        text: "张了张嘴，把话咽了回去。",
        tones: { shame: "欲言又止，最后还是低下了头。", anger: "咬着牙，把话咽了回去。" },
    },
    suppress_laugh: {
        text: "憋着笑，嘴角还是轻轻动了一下。",
        tones: { joy: "憋着笑，还是没忍住漏出一点笑意。" },
    },
    listen_digest: {
        text: "安静听完，轻轻点了一下头。",
        tones: { calm: "安静地听完，缓缓点了一下头。", sadness: "沉默地听完，轻轻垂了垂眼。" },
    },
    bitter_smile: {
        text: "苦笑了一下，又把嘴角放平。",
        tones: { sadness: "苦涩地笑了一下，又垂下了眼。" },
    },
    yawn_suppress: {
        text: "刚张开嘴，又把哈欠憋了回去。",
        tones: { calm: "困意上来了，还是把哈欠憋了回去。" },
    },
    sneeze_stifle: {
        text: "猛地仰头，把喷嚏硬压了回去。",
    },
    seat_offload: {
        text: "悄悄把重心挪到另一侧。",
    },
    praise_delayed_glee: {
        text: "愣了半拍，才忍不住笑开了。",
        tones: { joy: "被夸得愣了一下，才忍不住笑开了。", pride: "先是端着，随后还是忍不住笑了。" },
    },
    tears_turn_to_smile: {
        text: "红着眼眶，慢慢破涕为笑。",
        tones: { sadness: "原本还挂着泪，被安慰得破涕为笑。", love: "委屈散去，红着眼眶笑了起来。" },
    },
    victory_freeze: {
        text: "蓄力一弹，神气地定格在胜利一刻。",
        tones: { joy: "高兴地一弹，神气地定格在胜利一刻。", pride: "得意地一弹，定格在胜利一刻。" },
    },
    read_chat: {
        text: "侧过头，认真读起侧边的弹幕。",
        tones: { calm: "安静地侧过头，读起弹幕。", confusion: "偏过头，认真读起那条弹幕。" },
    },
    on_air_brighten: {
        text: "轻眨一下眼，亮起精神看向观众。",
        tones: { joy: "轻眨一下眼，笑着亮起精神看向观众。", pride: "轻眨一下眼，神气地看向观众。" },
    },
    callout_brow_ping: {
        text: "眉毛一挑，朝那条弹幕点了点头。",
        tones: { joy: "眉毛一挑，朝那条弹幕笑着点了点头。" },
    },
};

const actionPhrases = new Map<string, ActionLogPhrase>(Object.entries(ACTION_LOG_PHRASES));

/** 追加/覆盖动作日志短句，供后续新模板扩展；不改动动作本身的行为与数据文件。 */
export function registerActionLogPhrases(extra: Readonly<Record<string, ActionLogPhrase>>): void {
    for (const [id, phrase] of Object.entries(extra)) {
        if (id && phrase && typeof phrase.text === "string") actionPhrases.set(id, phrase);
    }
}

function stripParentheticals(text: string): string {
    return String(text || "").replace(/[（(][^）)]*[）)]/g, "").replace(/\s+/g, " ").trim();
}

function endSentence(text: string): string {
    const body = String(text || "").replace(/[。.!！?？]+$/g, "").trim();
    return body ? `${body}。` : "动了动身子。";
}

/** 未登记模板的兜底：优先用数据里的说明首句（更具体），其次用去掉括号注释的名称，不生成抽象句。 */
function fallbackPhrase(label: string, summary?: string): string {
    const firstClause = stripParentheticals(String(summary || "").split(/[，。；,;]/)[0] ?? "");
    if (firstClause) return endSentence(firstClause);
    const fromLabel = stripParentheticals(label);
    if (fromLabel) return endSentence(fromLabel);
    return "动了动身子。";
}

/** 把形启动事实转成自然行为短句；情绪/风格只用于选择贴合语气，不改变动作事实。 */
export function shapePhrase(start: ShapeStart): string {
    const phrase = start.kind === "action" ? actionPhrases.get(start.id) : undefined;
    if (!phrase) return fallbackPhrase(start.label, start.summary);
    const tone = [start.visualSpirit, start.emotionId, start.styleId]
        .find((value): value is string => typeof value === "string" && value.trim() !== "");
    return (tone && phrase.tones?.[tone]) || phrase.text;
}

/** 形日志事件：id 仅用 action:/form: 前缀，供内核侧再次确认“只为形记日志”。 */
export function shapeEvent(start: ShapeStart): ShapeLogEvent {
    const prefix = start.kind === "form" ? "form" : "action";
    return { id: `${prefix}:${start.id}`, label: shapePhrase(start) };
}
