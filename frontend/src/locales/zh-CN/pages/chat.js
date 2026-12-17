export default {
  chat: {
    title: '聊天',
    connected: '已连接',
    connecting: '正在连接',
    reconnecting: '连接中断，正在重连',
    disconnected: '未连接',
    loading: '正在加载消息…',
    loadFailed: '加载聊天室消息失败',
    loadOlder: '加载更早的消息',
    empty: '这里还没有消息，发送第一条消息吧。',
    placeholder: '输入一条消息…',
    send: '发送',
    errors: {
      chat_session_invalid: '登录状态已失效，请重新登录。',
      chat_invalid_message: '消息格式无效。',
      chat_empty_message: '消息不能为空。',
      chat_message_too_long: '消息不能超过 2000 个字符。',
      chat_rate_limited: '发送太频繁，请稍后再试。',
      chat_message_failed: '发送失败，请稍后重试。',
      default: '聊天室暂时无法处理这条消息。',
    },
  },
}
