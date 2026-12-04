# AI Chat: developer notes

- Actions: `ai.ask` (returns `reply`), `ai.answer_chat_question` and `ai.answer_mention` (return `ok`, `reply`).
- The `answer-mentions` workflow runs `ai.answer_mention` on `chat.message.posted`; the `!ask` prefix command runs `ai.answer_chat_question`.
- `provider` accepts `anthropic` or `openai`. An empty `model` falls back to `claude-sonnet-5-5` (Anthropic) or `gpt-4.1-mini` (OpenAI).
- `ai.ask` fails with the reason when the provider is unreachable or the key is rejected. Replies are cut to `maxReplyChars`; `cooldownSeconds` is per viewer.
- The `ai.ask` prompt can interpolate trigger data, e.g. `${trigger.data.fromBroadcasterUserName}`.
- The two answering functions never post to chat. They emit `ai_chat.answered` (its `message` is the tagged reply) and the `post-answers` workflow, which that trigger starts, sends it with `chat.reply`. A cooldown or a message that is not a mention emits nothing, so nothing is posted. The reply goes to every linked platform, because the event carries no platform of its own.
