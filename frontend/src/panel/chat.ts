// 兼容入口：聊天页的实现都在 ./chat/ 下，这里只做再导出。
export {renderChatPage, disposeChatPage} from "./chat/page";
export {stopProactiveLoop} from "./chat/proactive";