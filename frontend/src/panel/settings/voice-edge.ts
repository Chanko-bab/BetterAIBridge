// #控制面板 · #设置
// 语音 · edge 引擎的字段渲染：音色与语速是固定枚举（edge 只认 zh-CN-* 音色与 ±百分比语速）。
// 其他引擎的字段是自由输入，音色名不固定，所以这里只负责「换成下拉」这一种形状。
import {esc} from "../shell/core";

const EDGE_VOICES: [string, string][] = [
    ["", "默认（晓晓）"],
    ["zh-CN-XiaoxiaoNeural", "晓晓 · 女 · 温和"],
    ["zh-CN-XiaoyiNeural", "晓伊 · 女 · 活泼"],
    ["zh-CN-YunxiNeural", "云希 · 男 · 少年"],
    ["zh-CN-YunjianNeural", "云健 · 男 · 沉稳"],
    ["zh-CN-XiaobeiNeural", "晓北 · 女 · 东北"],
    ["zh-CN-YunyangNeural", "云扬 · 男 · 播音"],
];
const EDGE_RATES = ["-20%", "-10%", "+0%", "+10%", "+20%"];

export const renderTTSFields = (engine: string, voice: string, rate: string): void => {
    const vWrap = document.getElementById("voice-tts-voice-wrap");
    const rWrap = document.getElementById("voice-tts-rate-wrap");
    if (!vWrap || !rWrap) return;
    if (engine === "edge") {
        const voices = [...EDGE_VOICES];
        if (voice && !voices.some(([v]) => v === voice)) voices.push([voice, voice]);
        const rates = [...EDGE_RATES];
        if (rate && !rates.includes(rate)) rates.push(rate);
        vWrap.innerHTML = `<label>音色<select id="voice-tts-voice" class="field-input">${voices.map(([v, label]) => `<option value="${v}" ${v === voice ? "selected" : ""}>${esc(label)}</option>`).join("")}</select></label>`;
        rWrap.innerHTML = `<label>语速<select id="voice-tts-rate" class="field-input">${rates.map((r) => `<option ${r === rate ? "selected" : ""}>${r}</option>`).join("")}</select></label>`;
    } else {
        vWrap.innerHTML = `<label>音色<input id="voice-tts-voice" class="field-input" value="${esc(voice)}" placeholder="留空 = 智能体默认 / alloy"/></label>`;
        rWrap.innerHTML = `<label>语速<input id="voice-tts-rate" class="field-input" value="${esc(rate)}" placeholder="+0%"/></label>`;
    }
};
