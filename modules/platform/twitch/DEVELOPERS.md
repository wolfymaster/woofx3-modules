# Twitch module notes

Triggers are Twitch EventSub subscription types published on the bus. Each
trigger's `event` is the bus subject; the shared constants live in
`shared/common/typescript/cloudevents/Twitch/events.ts` (`EventType`).
EventSub reference: https://dev.twitch.tv/docs/eventsub/eventsub-subscription-types/

Payload fields for each trigger are in `manifest.json` under `emits.fields`,
with sample payloads in `examplePayload`.

Notes:

- Events marked `chat.notification` arrive on Twitch's `channel.chat.notification`
  subscription and are split by notice type.
- The `*_shared_*` triggers fire for activity in another participant's channel
  during a Shared Chat session; `sourceBroadcasterId` names that channel.
- Gift subs are reported twice by design: each recipient on the subscribe
  trigger and the whole bundle on the gift trigger. Total one or the other.
- `channel_ad_break_upcoming` is published by the engine from the ad schedule at
  the configured lead time. `channel_ad_break_end` is timed by the engine from
  the start event, since Twitch sends no end event.
- Action inputs accept a login name or a numeric user id; a leading `@` and
  extra spaces are stripped. Template substitution from the trigger event is
  supported in text inputs.
- Shoutouts go through the dashboard shoutout queue (Twitch allows one per 2
  minutes). `skipIfRateLimited` only applies when a shoutout is sent
  immediately because no queue is available.

| Trigger id | Event | Source |
|---|---|---|
| `channel_follow` | `follow.received` | Twitch EventSub: channel.follow |
| `user_message` | `chat.message.posted` | Twitch EventSub: channel.chat.message |
| `channel_subscribe` | `subscription.started` | Twitch EventSub: channel.subscribe |
| `channel_shared_subscribe` | `shared.subscription.started` | Twitch EventSub: channel.chat.notification (shared_chat_sub, shared_chat_sub_gift) — fires when the sub happens in another participant's channel during a shared chat session. sourceBroadcasterId names that channel. |
| `channel_subscription_gift` | `subscription.gifted` | Twitch EventSub: channel.subscription.gift |
| `channel_shared_subscription_gift` | `shared.subscription.gifted` | Twitch EventSub: channel.chat.notification (shared_chat_community_sub_gift) — fires when the gift happens in another participant's channel during a shared chat session. sourceBroadcasterId names that channel. |
| `channel_cheer` | `bits.cheered` | Twitch EventSub: channel.cheer |
| `channel_hypetrain` | `hype_train.started` | Twitch EventSub: channel.hype_train.begin |
| `stream_online` | `stream.started` | Twitch EventSub: stream.online |
| `channelpoints_redeem` | `reward.redeemed` | Twitch EventSub: channel.channel_points_custom_reward_redemption.add |
| `stream_offline` | `stream.ended` | Twitch EventSub: stream.offline |
| `channel_raid` | `raid.received` | Twitch EventSub: channel.raid |
| `channel_shared_raid` | `shared.raid.received` | Twitch EventSub: channel.chat.notification (shared_chat_raid) — fires when the raid happens in another participant's channel during a shared chat session. sourceBroadcasterId names that channel. |
| `channel_resub` | `subscription.renewed` | Twitch EventSub: channel.chat.notification (resub) |
| `channel_shared_resub` | `shared.subscription.renewed` | Twitch EventSub: channel.chat.notification (shared_chat_resub) — fires when the resub is announced in another broadcaster's chat during a shared chat session. |
| `channel_gift_paid_upgrade` | `subscription.gift_upgraded` | Twitch EventSub: channel.chat.notification (gift_paid_upgrade) — a user upgraded their gifted sub to a paid one. |
| `channel_shared_gift_paid_upgrade` | `shared.subscription.gift_upgraded` | Twitch EventSub: channel.chat.notification (shared_chat_gift_paid_upgrade) |
| `channel_prime_paid_upgrade` | `subscription.prime_upgraded` | Twitch EventSub: channel.chat.notification (prime_paid_upgrade) — a user upgraded their Prime sub to a paid one. |
| `channel_shared_prime_paid_upgrade` | `shared.subscription.prime_upgraded` | Twitch EventSub: channel.chat.notification (shared_chat_prime_paid_upgrade) |
| `channel_unraid` | `raid.cancelled` | Twitch EventSub: channel.chat.notification (unraid) — the broadcaster cancelled an outgoing raid. |
| `channel_pay_it_forward` | `subscription.gift_forwarded` | Twitch EventSub: channel.chat.notification (pay_it_forward) — a recipient of a gifted sub paid it forward by gifting another sub. |
| `channel_shared_pay_it_forward` | `shared.subscription.gift_forwarded` | Twitch EventSub: channel.chat.notification (shared_chat_pay_it_forward) |
| `channel_announcement` | `chat.announcement.posted` | Twitch EventSub: channel.chat.notification (announcement) |
| `channel_shared_announcement` | `shared.chat.announcement.posted` | Twitch EventSub: channel.chat.notification (shared_chat_announcement) |
| `channel_charity_donation` | `charity.donation.received` | Twitch EventSub: channel.chat.notification (charity_donation) |
| `channel_bits_badge_tier` | `bits.badge_tier.reached` | Twitch EventSub: channel.chat.notification (bits_badge_tier) |
| `channel_watch_streak` | `watch_streak.shared` | Twitch EventSub: channel.chat.notification (watch_streak) |
| `channel_ad_break_upcoming` | `ad_break.scheduled` | An ad break is scheduled soon. Published by the engine from the ad schedule, at the configured lead times. |
| `channel_ad_break_begin` | `ad_break.started` | Twitch EventSub: channel.ad_break.begin |
| `channel_ad_break_end` | `ad_break.ended` | Published when an ad break is due to end. Twitch sends no end event; the engine times it from the start event. |
