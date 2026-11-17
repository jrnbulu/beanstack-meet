import { useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { LiveKitRoom, PreJoin, VideoConference, type LocalUserChoices } from '@livekit/components-react';
import { defaultLabels, type JoinResult, type LobbyState, type MeetingConnector, type MeetingLabels } from './types';

export interface SidePanel {
  /** Tab label on phones, e.g. "Code" or "Notes". */
  label: string;
  content: ReactNode;
}

export interface MeetingRoomProps {
  connector: MeetingConnector;
  /** Shown above the call when the join result has no title. */
  title?: string;
  /** Extra panel next to the video (live coding, notes, a document...). On phones it becomes a tab. */
  sidePanel?: SidePanel;
  /** Show the pre-join screen to pick camera/microphone and test them (default true). */
  preJoin?: boolean;
  /** 'dark' (default) or 'light'; colours can also be set with --bm-* CSS variables. */
  theme?: 'dark' | 'light';
  labels?: Partial<MeetingLabels>;
  /** Content above the call, e.g. your logo and a back link. */
  header?: ReactNode;
  onLeave?: () => void;
  className?: string;
}

type Phase =
  | { kind: 'loading' }
  | { kind: 'error'; message: string }
  | { kind: 'waiting'; join: JoinResult }
  | { kind: 'prejoin'; join: Extract<JoinResult, { status: 'ready' }> }
  | { kind: 'call'; join: Extract<JoinResult, { status: 'ready' }>; choices?: LocalUserChoices }
  | { kind: 'left'; join: Extract<JoinResult, { status: 'ready' }> };

/**
 * A complete meeting room: join -> (waiting room) -> pre-join device check -> call with video grid,
 * screen share, chat and an optional side panel. Hosts see waiting guests with Admit / Decline.
 */
export function MeetingRoom({ connector, title, sidePanel, preJoin = true, theme = 'dark', labels: custom, header, onLeave, className = '' }: MeetingRoomProps) {
  const L = useMemo(() => ({ ...defaultLabels, ...custom }), [custom]);
  const [phase, setPhase] = useState<Phase>({ kind: 'loading' });
  const [lobby, setLobby] = useState<LobbyState>({});
  const [pane, setPane] = useState<'video' | 'side'>('video');
  const joining = useRef(false);

  const join = useCallback(async () => {
    if (joining.current) return;
    joining.current = true;
    try {
      const r = await connector.join();
      if (r.status === 'waiting') setPhase({ kind: 'waiting', join: r });
      else setPhase(preJoin ? { kind: 'prejoin', join: r } : { kind: 'call', join: r });
    } catch (e) {
      setPhase({ kind: 'error', message: e instanceof Error ? e.message : String(e) });
    } finally {
      joining.current = false;
    }
  }, [connector, preJoin]);

  useEffect(() => { join(); }, [join]);

  // Waiting room: hosts follow who is waiting; a waiting guest follows their own decision.
  const following = phase.kind === 'waiting' || ((phase.kind === 'call' || phase.kind === 'prejoin') && phase.join.role === 'host');
  useEffect(() => {
    if (!following || !connector.subscribeLobby) return undefined;
    return connector.subscribeLobby(setLobby);
  }, [following, connector]);
  useEffect(() => { if (phase.kind === 'waiting' && lobby.admitted === true) join(); }, [phase.kind, lobby.admitted, join]);

  const shown = (phase.kind !== 'loading' && phase.kind !== 'error' && phase.join.title) || title || '';
  const shell = (body: ReactNode) => (
    <div className={`bm-room bm-${theme} ${className}`} data-lk-theme="default">
      {(header || shown) && <header className="bm-header">{header}{shown && <strong className="bm-title">{shown}</strong>}</header>}
      {body}
    </div>
  );

  if (phase.kind === 'loading') return shell(<div className="bm-card" role="status">{L.joining}</div>);
  if (phase.kind === 'error') return shell(<div className="bm-card" role="alert"><h2>{L.errorTitle}</h2><p className="bm-error">{phase.message}</p></div>);
  if (phase.kind === 'waiting') {
    const declined = lobby.admitted === false;
    return shell(
      <div className="bm-card" role="status" aria-live="polite">
        <h2>{declined ? L.declinedTitle : L.waitingTitle}</h2>
        {!declined && <div className="bm-spinner" aria-hidden="true" />}
        <p className="bm-muted">{L.waitingBody}</p>
      </div>,
    );
  }
  if (phase.kind === 'left') {
    return shell(<div className="bm-card"><h2>{L.leftTitle}</h2><button type="button" className="bm-button" onClick={() => setPhase({ kind: 'call', join: phase.join })}>{L.rejoin}</button></div>);
  }
  if (phase.kind === 'prejoin') {
    return shell(
      <div className="bm-prejoin">
        <p className="bm-muted">{phase.join.role === 'host' ? L.hostHint : L.guestHint} {L.deviceHint}</p>
        <PreJoin defaults={{ username: phase.join.name }} persistUserChoices joinLabel={L.joinAs(phase.join.name)}
          onSubmit={(choices) => setPhase({ kind: 'call', join: phase.join, choices })} />
      </div>,
    );
  }

  const { join: j, choices } = phase;
  const waiting = j.role === 'host' ? lobby.waiting || [] : [];
  const call = (
    <LiveKitRoom serverUrl={j.serverUrl} token={j.token} connect
      video={choices ? (choices.videoEnabled ? { deviceId: choices.videoDeviceId } : false) : true}
      audio={choices ? (choices.audioEnabled ? { deviceId: choices.audioDeviceId } : false) : true}
      onDisconnected={() => { setPhase({ kind: 'left', join: j }); onLeave?.(); }} className="bm-call">
      <VideoConference />
    </LiveKitRoom>
  );
  return shell(
    <>
      {waiting.length > 0 && (
        <div className="bm-lobby" role="alert">
          {waiting.map((w) => (
            <span key={w.id}><strong>{L.isWaiting(w.name)}</strong>
              <button type="button" className="bm-button" onClick={() => connector.admit?.(w.id, true)}>{L.admit}</button>
              <button type="button" className="bm-link" onClick={() => connector.admit?.(w.id, false)}>{L.decline}</button></span>
          ))}
        </div>
      )}
      {!sidePanel ? <div className="bm-stage">{call}</div> : (
        <div className={`bm-split bm-show-${pane}`}>
          <div className="bm-tabs" role="tablist">
            <button type="button" role="tab" aria-selected={pane === 'video'} className={pane === 'video' ? 'on' : ''} onClick={() => setPane('video')}>{L.video}</button>
            <button type="button" role="tab" aria-selected={pane === 'side'} className={pane === 'side' ? 'on' : ''} onClick={() => setPane('side')}>{sidePanel.label}</button>
          </div>
          <div className="bm-stage">{call}</div>
          <aside className="bm-side" aria-label={sidePanel.label}>{sidePanel.content}</aside>
        </div>
      )}
    </>,
  );
}
