# Beanstack Meet

Reusable video meetings for any product: a **React call kit** and a **meeting service**, on **LiveKit Cloud**.

- Pre-join device check (camera, microphone, preview), waiting room with **Admit / Decline**, HD video grid,
  screen share, chat, device switching, a **side panel** slot (live coding, notes, documents) that becomes a tab on phones.
- Works in the browser and installed web apps; no plugins. Themeable with CSS variables; every text can be replaced.
- Your product keeps full control of **who** may join; Beanstack Meet handles **how**.

```
packages/meet-react      @beanstack/meet-react   <MeetingRoom> + connectors (npm package)
services/meet-service    @beanstack/meet-service REST API: meetings, join tickets, LiveKit passes, waiting room (Docker)
docs/                    API reference and integration notes
```

## Two ways to integrate

### A. With the Meet service (any backend, any language)

```
Your backend ──(API key)──► Meet service: create meeting, issue a join ticket per user
Your frontend ──(ticket)──► <MeetingRoom connector={createHttpConnector(...)}> ──► Meet service ──► LiveKit
```

1. **Create a meeting** (once, e.g. when an interview is scheduled):
   ```bash
   curl -X POST https://meet-api.example.com/v1/meetings \
     -H "Authorization: Bearer $MEET_API_KEY" -H "Content-Type: application/json" \
     -d '{"title":"Technical round · Senior Java Developer","startsAt":1795000000000,"durationMinutes":60,"waitingRoom":true}'
   # -> { "id": "Mk3...", ... }
   ```
2. **Issue a join ticket** when *your* signed-in user opens the meeting (you decide who is host or guest):
   ```bash
   curl -X POST https://meet-api.example.com/v1/meetings/Mk3.../tickets \
     -H "Authorization: Bearer $MEET_API_KEY" -H "Content-Type: application/json" \
     -d '{"participant":{"id":"user-123","name":"Asha Rao","role":"guest"}}'
   # -> { "ticket": "eyJ...", "expiresIn": 900 }
   ```
3. **Show the room** with the ticket:
   ```jsx
   import { MeetingRoom, createHttpConnector } from '@beanstack/meet-react';
   import '@livekit/components-styles';
   import '@beanstack/meet-react/styles.css';

   const connector = useMemo(() => createHttpConnector({
     baseUrl: 'https://meet-api.example.com',
     ticket: () => fetch(`/api/meetings/${id}/ticket`).then((r) => r.json()).then((r) => r.ticket),
   }), [id]);

   return <MeetingRoom connector={connector} />;
   ```

### B. With your own backend (custom connector)

If your product already decides access and stores state (Firebase, Supabase, your own API), implement the
`MeetingConnector` interface instead and sign LiveKit passes yourself:

```ts
const connector: MeetingConnector = {
  join: async () => myApi.joinInterview(id),          // -> { status: 'ready', serverUrl, token, role, name } | { status: 'waiting', ... }
  subscribeLobby: (onChange) => myApi.watchLobby(id, onChange), // hosts: { waiting: [{id, name}] }; guest: { admitted }
  admit: (pid, allow) => myApi.admit(id, pid, allow),
};
<MeetingRoom connector={connector} sidePanel={{ label: 'Code', content: <LiveCode /> }} />
```

Careerfolio uses option B (Firebase Functions sign the passes; Firestore holds the waiting room).

## MeetingRoom props

| Prop | Type | Default | |
|---|---|---|---|
| `connector` | `MeetingConnector` | required | How the room talks to your backend |
| `sidePanel` | `{ label, content }` | none | Panel next to the video; a tab on phones |
| `preJoin` | boolean | `true` | Device check before joining |
| `theme` | `'dark' \| 'light'` | `'dark'` | Plus `--bm-*` CSS variables |
| `labels` | `Partial<MeetingLabels>` | English | Replace any text |
| `header` | ReactNode | none | Your logo, back link... |
| `title` | string | from join | Shown in the header |
| `onLeave` | `() => void` | none | Called when the user leaves |

Peer dependencies: `react >= 18`, `@livekit/components-react ^2.9`, `@livekit/components-styles ^1.1`, `livekit-client ^2.20`.

## Running the Meet service

```bash
cp services/meet-service/.env.example services/meet-service/.env   # fill in LiveKit + keys
npm install && npm run build
node --env-file=services/meet-service/.env services/meet-service/dist/server.js
# or: docker build -f services/meet-service/Dockerfile -t beanstack-meet-service .
```

Runs anywhere Node/Docker runs (Cloud Run, Render, Fly, a VM). Set `REDIS_URL` to run more than one instance.

## Development

```bash
npm install
npm test        # service API tests + call kit connector tests
npm run build   # dist/ for both
```

## Roadmap
- Background blur and noise filter, hand raise and reactions, host mute/remove, reconnect banner.
- Recording (LiveKit Egress to object storage) and live captions; webhooks (meeting started/ended, recording ready).
- Standalone Meet app (scheduling, invite links, calendar invites, history).
