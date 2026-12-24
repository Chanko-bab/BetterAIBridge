// #控制面板 · #模组
// PBAB 绑定/换选的确认文案：所有会改变“谁使用这个模组”的操作都必须先确认。
// 尤其是解绑/换下当前正在使用它的智能体，必须指名当前智能体。
export type CurrentAgent = { slug: string; name: string };

export const bindConfirmText = (moduleName: string, agent: CurrentAgent): string =>
    `确认将「${moduleName}」绑定给当前智能体${agent.name}？`;

export const unbindConfirmText = (agent: CurrentAgent): string =>
    `当前智能体${agent.name}正在使用该模组，确认要解绑？`;

// wasUsing / stillUsing 都针对“当前智能体”。换下当前使用者时用最明确的提醒。
export const selectionConfirmText = (
    moduleName: string,
    agent: CurrentAgent,
    wasUsing: boolean,
    stillUsing: boolean,
    gate = false,
): string => {
    if (wasUsing && !stillUsing) return `当前智能体${agent.name}正在使用该模组，确认要换下？`;
    if (!wasUsing && stillUsing) return `确认将「${moduleName}」选中给当前智能体${agent.name}${gate ? "（谁走新门）" : ""}？`;
    return `确认保存「${moduleName}」的${gate ? "换选" : "使用者选择"}？`;
};
