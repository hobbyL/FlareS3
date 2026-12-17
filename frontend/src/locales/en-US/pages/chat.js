export default {
  chat: {
    title: 'Chat',
    connected: 'Connected',
    connecting: 'Connecting',
    reconnecting: 'Connection lost, reconnecting',
    disconnected: 'Disconnected',
    loading: 'Loading messages…',
    loadFailed: 'Could not load chat messages',
    loadOlder: 'Load earlier messages',
    empty: 'No messages yet. Start the conversation.',
    placeholder: 'Write a message…',
    send: 'Send',
    errors: {
      chat_session_invalid: 'Your login session has expired. Please sign in again.',
      chat_invalid_message: 'The message format is invalid.',
      chat_empty_message: 'A message cannot be empty.',
      chat_message_too_long: 'Messages cannot exceed 2,000 characters.',
      chat_rate_limited: 'You are sending messages too quickly. Try again shortly.',
      chat_message_failed: 'Message could not be sent. Please try again.',
      default: 'The chat could not process this message.',
    },
  },
}
