/**
 * A connector is how the meeting room talks to *your* backend. The room never assumes a server:
 * use `createHttpConnector` with the Beanstack Meet service, or write your own (about 20 lines) for any backend.
 */
export type Role = 'host' | 'guest';

export type JoinResult =
  | { status: 'ready'; serverUrl: string; token: string; role: Role; name: string; title?: string; startsAt?: number | null }
  | { status: 'waiting'; role: Role; name: string; title?: string; startsAt?: number | null };

export interface WaitingPerson { id: string; name: string }

/** Waiting-room state as seen by one participant. Hosts get `waiting`; a waiting guest gets `admitted`. */
export interface LobbyState {
  waiting?: WaitingPerson[];
  /** For a waiting guest: true once admitted, false if declined, null/undefined while waiting. */
  admitted?: boolean | null;
}

export interface MeetingConnector {
  /** Called on open and again when a waiting guest is admitted. Returns a LiveKit pass or 'waiting'. */
  join(): Promise<JoinResult>;
  /** Follow the waiting room. Return an unsubscribe function. Optional when your meetings have no waiting room. */
  subscribeLobby?(onChange: (state: LobbyState) => void): () => void;
  /** Hosts: admit (true) or decline (false) someone waiting. */
  admit?(participantId: string, allow: boolean): Promise<void>;
}

/** Every visible text, so products can translate or reword the room. */
export interface MeetingLabels {
  joining: string;
  waitingTitle: string;
  waitingBody: string;
  declinedTitle: string;
  joinAs: (name: string) => string;
  hostHint: string;
  guestHint: string;
  deviceHint: string;
  isWaiting: (name: string) => string;
  admit: string;
  decline: string;
  video: string;
  leftTitle: string;
  rejoin: string;
  errorTitle: string;
}

export const defaultLabels: MeetingLabels = {
  joining: 'Preparing the meeting room…',
  waitingTitle: 'Waiting for the host to let you in',
  waitingBody: 'Keep this page open. While you wait, check that your browser can use your camera and microphone.',
  declinedTitle: 'The host could not admit you',
  joinAs: (name) => `Join as ${name}`,
  hostHint: 'You are a host: when someone is waiting, an Admit button appears at the top.',
  guestHint: 'The host may need to let you in.',
  deviceHint: 'Allow your camera and microphone when the browser asks. Use the toolbar for screen sharing and chat.',
  isWaiting: (name) => `${name} is waiting`,
  admit: 'Admit',
  decline: 'Decline',
  video: 'Video',
  leftTitle: 'You left the meeting',
  rejoin: 'Rejoin',
  errorTitle: "You can't join yet",
};
